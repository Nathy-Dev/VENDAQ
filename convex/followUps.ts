import { ConvexError, v } from "convex/values";
import { internalAction, internalMutation, mutation, query } from "./_generated/server";
import { internal } from "./_generated/api";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { requireBusiness } from "./lib/authorization";
import { sha256 } from "./lib/crypto";
import { foundationPolicy } from "./lib/policy";
import {
  containsCommercialClaim,
  defaultFollowUpTemplate,
  deriveBusinessContext,
  isSuggestionTimeAllowed,
  SUGGESTION_VERSION,
  DEFAULT_FOLLOW_UP_TEMPLATE,
  localDayBounds,
  nextAllowedSuggestionAt,
  renderSafeSuggestion,
  validateSuggestion,
  type SuggestionPolicy,
} from "./lib/suggestions";
import { reserveAssistedConversation, billingAccess } from "./lib/billingAccess";
import { recordMilestone } from "./productAnalytics";
import { recordBusinessActivity } from "./productAnalytics";
import { canProcessInboxMessage, isAiAssistantEnabled } from "./lib/inboxAi";
import { canSendServiceMessage } from "./lib/compliance";
import { normalizeAssistantReply, WHATSAPP_CHANNEL_RULES } from "./lib/assistantStyle";
import { GROQ_CHAT_URL, groqChatOptions } from "./lib/groq";
import { metaRecipient, META_SERVICE_WINDOW_MS } from "./lib/meta";

const journeyStage = v.union(v.literal("viewer"), v.literal("engaged"), v.literal("intent"), v.literal("order_created"), v.literal("awaiting_payment"), v.literal("paid"), v.literal("lost"));
type QueueRow = {
  taskId: Id<"followUpTasks">;
  customerId: Id<"customers">;
  customerName: string;
  identity: string;
  triggerMessage: string;
  triggerAt: number;
  availableAt: number;
  journeyStage: "viewer" | "engaged" | "intent" | "order_created" | "awaiting_payment" | "paid" | "lost";
  draftText: string;
  draftSource: "template" | "ai";
  aiState: "disabled" | "pending" | "applied" | "fallback";
  guardrailCode: string | null;
  routablePhone: string | null;
  autoState: "none" | "scheduled" | "drafted" | "dispatching" | "sent" | "suppressed";
};

// The automatic engine is on by default so a new workspace needs no prompt,
// template, or rule setup. A deployment can pause it globally, and an owner can
// pause it per workspace. Tests pin the flag to preserve suggest-first
// assertions in suites that predate the engine.
export function automaticFollowUpsEnabled(): boolean {
  return process.env.FOLLOW_UPS_AUTOMATIC_ENABLED !== "false";
}

export function businessWantsAutomaticFollowUps(business: Doc<"businesses">): boolean {
  return business.followUpsAutomaticEnabled !== false;
}

// `killSwitch` is overloaded: it is the emergency stop, and it is also set when
// the owner has not authorized one-to-one auto-replies. Automatic follow-ups
// must respect the former but not the latter — an owner who switched the
// assistant on without enabling auto-reply is exactly the zero-configuration
// workspace this engine exists for. Authorization to send still comes from the
// assistant being on, a connected session, standing consent, and the fact that
// the customer started the conversation.
export function automaticFollowUpsPaused(business: Doc<"businesses"> | null): boolean {
  return !automaticFollowUpsEnabled() || !business || !businessWantsAutomaticFollowUps(business) || !isAiAssistantEnabled(business);
}

type DeliveryCheck =
  | { ok: true; business: Doc<"businesses">; session: Doc<"whatsappSessions">; customer: Doc<"customers">; conversation: Doc<"conversations">; interaction: Doc<"interactions"> }
  | { ok: false; reason: string; retryAt?: number };

// One authorization decision used by the scheduled dispatch and re-checked by
// the dispatch ledger. Every outbound message must still prove consent, an
// active assistant, a connected session, paid automation entitlement, the
// conversation being unchanged, and the provider's messaging window.
export async function automaticDeliveryCheck(ctx: QueryCtx | MutationCtx, task: Doc<"followUpTasks">, now = Date.now()): Promise<DeliveryCheck> {
  if (task.status !== "pending" || !task.conversationId || !task.triggerInteractionId || !task.triggerAt) return { ok: false, reason: "TASK_NOT_PENDING" };
  const [business, customer, conversation, interaction] = await Promise.all([
    ctx.db.get(task.businessId),
    ctx.db.get(task.customerId),
    ctx.db.get(task.conversationId),
    ctx.db.get(task.triggerInteractionId),
  ]);
  if (!business || !customer || !conversation || !interaction) return { ok: false, reason: "RECORD_MISSING" };
  if (customer.businessId !== business._id || customer.deletedAt !== undefined || conversation.businessId !== business._id || conversation.customerId !== customer._id) return { ok: false, reason: "RECORD_MISMATCH" };
  if (automaticFollowUpsPaused(business)) return { ok: false, reason: "AUTOMATION_PAUSED" };
  if (!canProcessInboxMessage(business, interaction)) return { ok: false, reason: "AI_PAUSED" };
  // A newer message from either party makes this exact follow-up stale.
  if (conversation.revision !== (task.conversationRevision ?? conversation.revision) || conversation.lastEventAt > task.triggerAt) return { ok: false, reason: "CONVERSATION_UPDATED" };
  if (!(await canSendServiceMessage(ctx, customer))) return { ok: false, reason: "CONSENT_MISSING" };
  const session = interaction.sessionId ? await ctx.db.get(interaction.sessionId) : await ctx.db.query("whatsappSessions").withIndex("by_business", (builder) => builder.eq("businessId", business._id)).unique();
  if (!session || session.businessId !== business._id || session.state !== "connected" || !session.providerInstanceId) return { ok: false, reason: "NOT_CONNECTED" };
  const access = await billingAccess(ctx, business);
  if (!access.canUsePaidFeatures || !access.automation) return { ok: false, reason: "BILLING_PAUSED" };
  if (!access.aiAvailable) return { ok: false, reason: "AI_ALLOWANCE_EXHAUSTED" };
  // The live policy, not the snapshot taken at scheduling time: quiet-hour and
  // working-hour changes must take effect for pending follow-ups too, which is
  // what the settings screen promises. The snapshot stays on the task for audit.
  const policy = policyForBusiness(business);
  if (!isSuggestionTimeAllowed(now, policy.timezone, policy)) return { ok: false, reason: "OUTSIDE_HOURS", retryAt: nextAllowedSuggestionAt(now, policy.timezone, policy) };
  const recent = await ctx.db.query("assistantDispatches").withIndex("by_business_time", (builder) => builder.eq("businessId", business._id).gte("createdAt", now - 86_400_000)).take(foundationPolicy().assistantDailySendCap);
  if (recent.length >= foundationPolicy().assistantDailySendCap) return { ok: false, reason: "SEND_CAP_REACHED", retryAt: nextAllowedSuggestionAt(now + 86_400_000, policy.timezone, policy) };
  if (session.provider === "meta") {
    const windowOpen = metaRecipient(customer.phone) !== null && conversation.metaInboundGeneration === session.generation && (conversation.metaInboundAt ?? 0) > now - META_SERVICE_WINDOW_MS;
    if (!windowOpen) return { ok: false, reason: "SERVICE_WINDOW_CLOSED" };
  }
  return { ok: true, business, session, customer, conversation, interaction };
}


export function policyForBusiness(business: {
  timezone?: string;
  followUpCooldownMinutes?: number;
  dailySuggestionCap?: number;
  followUpWorkHoursEnabled?: boolean;
  followUpWorkHoursStart?: number;
  followUpWorkHoursEnd?: number;
  followUpQuietHoursEnabled?: boolean;
  followUpQuietHoursStart?: number;
  followUpQuietHoursEnd?: number;
}): SuggestionPolicy & { timezone: string } {
  const defaults = foundationPolicy();
  return {
    timezone: business.timezone ?? "Africa/Lagos",
    cooldownMinutes: business.followUpCooldownMinutes ?? defaults.followUpCooldownMinutes,
    dailyCap: business.dailySuggestionCap ?? defaults.dailySuggestionCap,
    workHoursEnabled: business.followUpWorkHoursEnabled ?? true,
    workHoursStart: business.followUpWorkHoursStart ?? defaults.workHoursStart,
    workHoursEnd: business.followUpWorkHoursEnd ?? defaults.workHoursEnd,
    quietHoursEnabled: business.followUpQuietHoursEnabled ?? true,
    quietHoursStart: business.followUpQuietHoursStart ?? defaults.quietHoursStart,
    quietHoursEnd: business.followUpQuietHoursEnd ?? defaults.quietHoursEnd,
  };
}

export async function cappedAvailableAt(ctx: MutationCtx, businessId: Id<"businesses">, requestedAt: number, policy: SuggestionPolicy & { timezone: string }): Promise<number> {
  let availableAt = nextAllowedSuggestionAt(requestedAt, policy.timezone, policy);
  // A capped day is deferred rather than discarded so the seller sees a stable,
  // auditable queue without exceeding the configured attention budget.
  for (let day = 0; day < 8; day += 1) {
    const bounds = localDayBounds(availableAt, policy.timezone);
    const tasks = await ctx.db.query("followUpTasks").withIndex("by_business_available", (builder) => builder.eq("businessId", businessId).gte("availableAt", bounds.start).lt("availableAt", bounds.end)).take(policy.dailyCap);
    if (tasks.length < policy.dailyCap) return availableAt;
    availableAt = nextAllowedSuggestionAt(bounds.end, policy.timezone, policy);
  }
  throw new Error("SUGGESTION_CAP_WINDOW_EXHAUSTED");
}

export async function createForMissedOpportunity(ctx: MutationCtx, opportunityId: Id<"missedRevenueOpportunities">): Promise<Id<"followUpTasks"> | null> {
  const existing = await ctx.db.query("followUpTasks").withIndex("by_opportunity", (builder) => builder.eq("opportunityId", opportunityId)).unique();
  if (existing) return existing._id;
  const opportunity = await ctx.db.get(opportunityId);
  if (!opportunity || opportunity.state !== "missed") return null;
  const [business, customer, conversation, interaction] = await Promise.all([
    ctx.db.get(opportunity.businessId),
    ctx.db.get(opportunity.customerId),
    ctx.db.get(opportunity.conversationId),
    ctx.db.get(opportunity.interactionId),
  ]);
  if (!interaction || !canProcessInboxMessage(business, interaction) || !customer || customer.deletedAt !== undefined || !conversation) return null;
  if (customer.businessId !== business._id || conversation.businessId !== business._id || interaction.businessId !== business._id || interaction.role !== "customer") return null;
  // Any later customer or seller message makes this exact suggestion stale. The
  // newer message may create its own independently evidenced opportunity.
  if (conversation.revision !== (opportunity.conversationRevision ?? conversation.revision) || conversation.lastEventAt > opportunity.triggerAt) return null;
  const policy = policyForBusiness(business);
  const recent = await ctx.db.query("followUpTasks").withIndex("by_customer_reason", (builder) => builder.eq("customerId", customer._id).eq("reason", "buying_signal")).order("desc").take(20);
  if (recent.some((task) => task.opportunityId !== undefined && task.createdAt > opportunity.triggerAt - policy.cooldownMinutes * 60000)) return null;
  const availableAt = await cappedAvailableAt(ctx, business._id, Math.max(Date.now(), opportunity.dueAt), policy);
  const draft = renderSafeSuggestion(business.followUpTemplate || defaultFollowUpTemplate("buying_signal"), customer.name, business.name);
  const automatic = !automaticFollowUpsPaused(business);
  // The legacy suggest-first AI path stays behind its deployment flag; the
  // automatic engine has its own drafter and needs no configuration. A missing
  // provider is handled by the drafter itself, which leaves the safe template.
  const legacyAi = business.followUpAiEnabled === true && process.env.PHASE3_AI_SUGGESTIONS_ENABLED === "true";
  const taskId = await ctx.db.insert("followUpTasks", {
    businessId: business._id,
    customerId: customer._id,
    reason: "buying_signal",
    dueAt: availableAt,
    status: "pending",
    createdAt: Date.now(),
    opportunityId: opportunity._id,
    conversationId: conversation._id,
    triggerInteractionId: interaction._id,
    triggerAt: opportunity.triggerAt,
    conversationRevision: conversation.revision,
    journeyStage: customer.funnelStage ?? "engaged",
    draftText: draft.text,
    draftSource: "template",
    draftVersion: SUGGESTION_VERSION,
    draftHash: await sha256(draft.text),
    aiState: automatic ? "pending" : legacyAi ? "pending" : "disabled",
    ...(draft.validationCode ? { guardrailCode: draft.validationCode } : {}),
    availableAt,
    expiresAt: interaction.expiresAt,
    policySnapshot: policy,
    autoState: automatic ? "scheduled" : "none",
    ...(automatic ? { autoScheduledAt: availableAt } : {}),
  });
  await recordMilestone(ctx, business._id, "firstSuggestedActionAt", Date.now());
  if (legacyAi) await ctx.scheduler.runAfter(0, internal.followUps.generateAiSuggestion, { taskId });
  if (automatic) {
    // The automatic drafter runs ahead of the slot so the scheduled dispatch
    // only has to authorize and send.
    await ctx.scheduler.runAfter(0, internal.followUps.generateAutomaticDraft, { taskId });
    const autoScheduledId = await ctx.scheduler.runAt(availableAt, internal.followUps.dispatchAutomatic, { taskId });
    await ctx.db.patch(taskId, { autoScheduledId });
  }
  return taskId;
}

// Called by seller-action helpers (stalled inquiries, awaiting payment) so
// those reasons also reach the automatic pipeline instead of staying manual.
export async function enqueueAutomaticFollowUp(ctx: MutationCtx, taskId: Id<"followUpTasks">, availableAt: number): Promise<void> {
  const task = await ctx.db.get(taskId);
  if (!task) return;
  const business = await ctx.db.get(task.businessId);
  if (!business) return;
  const automatic = !automaticFollowUpsPaused(business);
  if (!automatic) {
    await ctx.db.patch(taskId, { autoState: "none" });
    return;
  }
  await ctx.db.patch(taskId, { autoState: "scheduled", autoScheduledAt: availableAt, aiState: "pending" });
  const autoScheduledId = await ctx.scheduler.runAt(availableAt, internal.followUps.dispatchAutomatic, { taskId });
  await ctx.db.patch(taskId, { autoScheduledId });
  await ctx.scheduler.runAfter(0, internal.followUps.generateAutomaticDraft, { taskId });
}

export const createTask = internalMutation({
  args: { opportunityId: v.id("missedRevenueOpportunities") },
  returns: v.union(v.id("followUpTasks"), v.null()),
  handler: async (ctx, args) => createForMissedOpportunity(ctx, args.opportunityId),
});

export const queue = query({
  args: { businessId: v.id("businesses") },
  returns: v.array(v.object({
    taskId: v.id("followUpTasks"), customerId: v.id("customers"), customerName: v.string(), identity: v.string(), triggerMessage: v.string(), triggerAt: v.number(), availableAt: v.number(), journeyStage, draftText: v.string(), draftSource: v.union(v.literal("template"), v.literal("ai")), aiState: v.union(v.literal("disabled"), v.literal("pending"), v.literal("applied"), v.literal("fallback")), guardrailCode: v.union(v.string(), v.null()), routablePhone: v.union(v.string(), v.null()), autoState: v.union(v.literal("none"), v.literal("scheduled"), v.literal("drafted"), v.literal("dispatching"), v.literal("sent"), v.literal("suppressed")),
  })),
  handler: async (ctx, args) => {
    await requireBusiness(ctx, args.businessId);
    const tasks = await ctx.db.query("followUpTasks").withIndex("by_business_status_available", (builder) => builder.eq("businessId", args.businessId).eq("status", "pending")).take(100);
    const output: QueueRow[] = [];
    for (const task of tasks) {
      if (!task.opportunityId || !task.triggerInteractionId || !task.triggerAt || !task.availableAt || !task.draftText || !task.draftSource || !task.aiState) continue;
      const [customer, interaction] = await Promise.all([ctx.db.get(task.customerId), ctx.db.get(task.triggerInteractionId)]);
      if (!customer || customer.businessId !== args.businessId || customer.deletedAt !== undefined || !interaction || interaction.businessId !== args.businessId || interaction.appointmentDerived) continue;
      const routablePhone = /^(\d+)@s\.whatsapp\.net$/.exec(customer.phone)?.[1] ?? null;
      output.push({ taskId: task._id, customerId: customer._id, customerName: customer.name ?? "Unnamed customer", identity: customer.phone, triggerMessage: interaction.content, triggerAt: task.triggerAt, availableAt: task.availableAt, journeyStage: task.journeyStage ?? customer.funnelStage ?? "engaged", draftText: task.draftText, draftSource: task.draftSource, aiState: task.aiState, guardrailCode: task.guardrailCode ?? null, routablePhone, autoState: task.autoState ?? "none" });
    }
    return output;
  },
});

export const settings = query({
  args: { businessId: v.id("businesses") },
  returns: v.object({ template: v.string(), cooldownMinutes: v.number(), dailyCap: v.number(), workHoursEnabled: v.boolean(), workHoursStart: v.number(), workHoursEnd: v.number(), quietHoursEnabled: v.boolean(), quietHoursStart: v.number(), quietHoursEnd: v.number(), aiEnabled: v.boolean(), aiAvailable: v.boolean(), automaticEnabled: v.boolean(), automaticAvailable: v.boolean() }),
  handler: async (ctx, args) => {
    const business = await requireBusiness(ctx, args.businessId);
    const policy = policyForBusiness(business);
    return {
      template: business.followUpTemplate ?? DEFAULT_FOLLOW_UP_TEMPLATE,
      cooldownMinutes: policy.cooldownMinutes,
      dailyCap: policy.dailyCap,
      workHoursEnabled: policy.workHoursEnabled,
      workHoursStart: policy.workHoursStart,
      workHoursEnd: policy.workHoursEnd,
      quietHoursEnabled: policy.quietHoursEnabled,
      quietHoursStart: policy.quietHoursStart,
      quietHoursEnd: policy.quietHoursEnd,
      aiEnabled: business.followUpAiEnabled ?? false,
      aiAvailable: isAiAssistantEnabled(business) && process.env.PHASE3_AI_SUGGESTIONS_ENABLED === "true",
      automaticEnabled: businessWantsAutomaticFollowUps(business),
      automaticAvailable: automaticFollowUpsEnabled(),
    };
  },
});

export const updateSettings = mutation({
  args: { businessId: v.id("businesses"), template: v.string(), cooldownMinutes: v.number(), dailyCap: v.number(), workHoursEnabled: v.boolean(), workHoursStart: v.number(), workHoursEnd: v.number(), quietHoursEnabled: v.boolean(), quietHoursStart: v.number(), quietHoursEnd: v.number(), aiEnabled: v.boolean(), automaticEnabled: v.optional(v.boolean()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireBusiness(ctx, args.businessId);
    const values = [args.workHoursStart, args.workHoursEnd, args.quietHoursStart, args.quietHoursEnd];
    if (!values.every((value) => Number.isSafeInteger(value) && value >= 0 && value <= 1439)) throw new ConvexError({ code: "INVALID_HOURS" });
    if (!Number.isSafeInteger(args.cooldownMinutes) || args.cooldownMinutes < 15 || args.cooldownMinutes > 43200) throw new ConvexError({ code: "INVALID_COOLDOWN" });
    if (!Number.isSafeInteger(args.dailyCap) || args.dailyCap < 1 || args.dailyCap > 100) throw new ConvexError({ code: "INVALID_DAILY_CAP" });
    const rendered = renderSafeSuggestion(args.template, "Customer");
    if (rendered.fallback) throw new ConvexError({ code: "UNSAFE_TEMPLATE", reason: rendered.validationCode });
    if (args.aiEnabled && process.env.PHASE3_AI_SUGGESTIONS_ENABLED !== "true") throw new ConvexError({ code: "AI_NOT_AVAILABLE" });
    await ctx.db.patch(args.businessId, { followUpTemplate: args.template.trim(), followUpCooldownMinutes: args.cooldownMinutes, dailySuggestionCap: args.dailyCap, followUpWorkHoursEnabled: args.workHoursEnabled, followUpWorkHoursStart: args.workHoursStart, followUpWorkHoursEnd: args.workHoursEnd, followUpQuietHoursEnabled: args.quietHoursEnabled, followUpQuietHoursStart: args.quietHoursStart, followUpQuietHoursEnd: args.quietHoursEnd, followUpAiEnabled: args.aiEnabled, ...(args.automaticEnabled !== undefined ? { followUpsAutomaticEnabled: args.automaticEnabled } : {}) });
    return null;
  },
});

async function closeTask(ctx: MutationCtx, businessId: Id<"businesses">, taskId: Id<"followUpTasks">, status: "done" | "skipped") {
  await requireBusiness(ctx, businessId);
  const task = await ctx.db.get(taskId);
  if (!task || task.businessId !== businessId || !task.opportunityId) throw new ConvexError({ code: "NOT_FOUND" });
  if (task.status === "pending") {
    const at = Date.now();
    await ctx.db.patch(task._id, { status, completedAt: at });
    if (status === "done") await recordMilestone(ctx, businessId, "firstSuggestedActionCompletedAt", at);
    await recordBusinessActivity(ctx, businessId, at);
  }
}

export const markHandled = mutation({ args: { businessId: v.id("businesses"), taskId: v.id("followUpTasks") }, returns: v.null(), handler: async (ctx, args) => { await closeTask(ctx, args.businessId, args.taskId, "done"); return null; } });
export const skip = mutation({ args: { businessId: v.id("businesses"), taskId: v.id("followUpTasks") }, returns: v.null(), handler: async (ctx, args) => { await closeTask(ctx, args.businessId, args.taskId, "skipped"); return null; } });

export const reserveAiContext = internalMutation({
  args: { taskId: v.id("followUpTasks") },
  returns: v.union(v.null(), v.object({ interactionId: v.id("interactions"), businessContext: v.string(), tone: v.string(), language: v.string() })),
  handler: async (ctx, args) => {
    const task = await ctx.db.get(args.taskId);
    if (!task || task.status !== "pending" || task.aiState !== "pending" || !task.opportunityId || !task.conversationId) return null;
    const business = await ctx.db.get(task.businessId);
    const interaction = task.triggerInteractionId ? await ctx.db.get(task.triggerInteractionId) : null;
    if (!interaction || interaction.businessId !== task.businessId || !canProcessInboxMessage(business, interaction) || business.followUpAiEnabled !== true || process.env.PHASE3_AI_SUGGESTIONS_ENABLED !== "true") {
      await ctx.db.patch(task._id, { aiState: "fallback", guardrailCode: "AI_NOT_AUTHORIZED" });
      return null;
    }
    if (!(await reserveAssistedConversation(ctx, { business, conversationId: task.conversationId }))) {
      await ctx.db.patch(task._id, { aiState: "fallback", guardrailCode: "BILLING_LIMIT_REACHED" });
      return null;
    }
    return { interactionId: interaction._id, businessContext: deriveBusinessContext(business), tone: business.aiTone ?? "friendly", language: business.aiLanguageStyle ?? "english" };
  },
});

// Context for the automatic drafter: no deployment flag and no hand-written
// business prompt are required. The AI receives recent conversation turns and
// verified business knowledge so the follow-up is specific rather than generic.
export const reserveAutomaticContext = internalMutation({
  args: { taskId: v.id("followUpTasks") },
  returns: v.union(v.null(), v.object({
    taskId: v.id("followUpTasks"),
    interactionId: v.id("interactions"),
    customerName: v.string(),
    reason: v.string(),
    businessName: v.string(),
    businessContext: v.string(),
    tone: v.string(),
    language: v.string(),
    history: v.array(v.object({ role: v.union(v.literal("customer"), v.literal("owner")), content: v.string() })),
    knowledge: v.array(v.string()),
  })),
  handler: async (ctx, args) => {
    const task = await ctx.db.get(args.taskId);
    if (!task || task.status !== "pending" || !task.conversationId || !task.customerId) return null;
    const [business, customer, conversation, interaction] = await Promise.all([
      ctx.db.get(task.businessId),
      ctx.db.get(task.customerId),
      ctx.db.get(task.conversationId),
      task.triggerInteractionId ? ctx.db.get(task.triggerInteractionId) : null,
    ]);
    if (!business || !customer || !conversation || customer.deletedAt !== undefined || customer.isGroup) return null;
    if (automaticFollowUpsPaused(business)) return null;
    if (interaction && !canProcessInboxMessage(business, interaction)) return null;
    if (task.conversationRevision !== undefined && conversation.revision !== task.conversationRevision) return null;
    const messages = await ctx.db.query("interactions").withIndex("by_customer", (builder) => builder.eq("customerId", customer._id)).order("desc").take(12);
    const history = messages
      .filter((message) => message.role !== "system" && !message.appointmentDerived && message.messageType === "text" && message.content.trim() && !containsCommercialClaim(message.content))
      .slice(0, 8)
      .reverse()
      .map((message) => ({ role: message.role as "customer" | "owner", content: message.content.slice(0, 600) }));
    const knowledge = (await ctx.db.query("businessKnowledge").withIndex("by_business_status_updated", (builder) => builder.eq("businessId", business._id).eq("status", "active")).take(20))
      .filter((entry) => entry.verifiedAt !== undefined && !["price", "payment"].includes(entry.kind) && !containsCommercialClaim(`${entry.title} ${entry.content}`))
      .slice(0, 6)
      .map((entry) => `${entry.title}: ${entry.content}`.slice(0, 240));
    return {
      taskId: task._id,
      interactionId: interaction?._id ?? (messages.find((message) => message.role === "customer")?._id as Id<"interactions">),
      customerName: customer.name ?? "there",
      reason: task.reason,
      businessName: business.name,
      businessContext: deriveBusinessContext(business),
      tone: business.aiTone ?? "friendly",
      language: business.aiLanguageStyle ?? "english",
      history,
      knowledge,
    };
  },
});

// Persists the validated automatic draft. Unsafe or failed output keeps the
// deterministic template so the scheduled dispatch still has safe copy.
export const applyAutomaticDraft = internalMutation({
  args: { taskId: v.id("followUpTasks"), text: v.optional(v.string()), failureCode: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const task = await ctx.db.get(args.taskId);
    if (!task || task.status !== "pending") return null;
    const interaction = task.triggerInteractionId ? await ctx.db.get(task.triggerInteractionId) : null;
    if (interaction && !canProcessInboxMessage(await ctx.db.get(task.businessId), interaction)) {
      await ctx.db.patch(task._id, { aiState: "fallback", guardrailCode: "AI_NOT_AUTHORIZED" });
      return null;
    }
    const normalized = args.text ? normalizeAssistantReply(args.text) : "";
    const validation = normalized ? validateSuggestion(normalized) : { safe: false, code: args.failureCode ?? "AI_FAILED" };
    if (!normalized || !validation.safe) {
      await ctx.db.patch(task._id, { aiState: "fallback", guardrailCode: validation.code ?? args.failureCode ?? "AI_FAILED", ...(task.autoState === "scheduled" || task.autoState === "drafted" ? { autoState: "drafted" as const } : {}) });
      return null;
    }
    const text = normalized.trim();
    await ctx.db.patch(task._id, {
      draftText: text,
      draftSource: "ai",
      draftVersion: SUGGESTION_VERSION,
      draftHash: await sha256(text),
      aiState: "applied",
      guardrailCode: undefined,
      ...(task.autoState === "scheduled" || task.autoState === "drafted" ? { autoState: "drafted" as const } : {}),
    });
    return null;
  },
});

export const applyAiSuggestion = internalMutation({
  args: { taskId: v.id("followUpTasks"), text: v.optional(v.string()), failureCode: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const task = await ctx.db.get(args.taskId);
    if (!task || task.status !== "pending" || task.aiState !== "pending") return null;
    const business = await ctx.db.get(task.businessId);
    const interaction = task.triggerInteractionId ? await ctx.db.get(task.triggerInteractionId) : null;
    if (!interaction || interaction.businessId !== task.businessId || !canProcessInboxMessage(business, interaction) || business.followUpAiEnabled !== true) {
      await ctx.db.patch(task._id, { aiState: "fallback", guardrailCode: "AI_NOT_AUTHORIZED" });
      return null;
    }
    const validation = args.text ? validateSuggestion(args.text) : { safe: false, code: args.failureCode ?? "AI_FAILED" };
    if (!args.text || !validation.safe) {
      await ctx.db.patch(task._id, { aiState: "fallback", guardrailCode: validation.code ?? args.failureCode ?? "AI_FAILED" });
      return null;
    }
    const text = args.text.trim();
    await ctx.db.patch(task._id, { draftText: text, draftSource: "ai", draftVersion: SUGGESTION_VERSION, draftHash: await sha256(text), aiState: "applied", guardrailCode: undefined });
    return null;
  },
});

export const generateAiSuggestion = internalAction({
  args: { taskId: v.id("followUpTasks") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const context = await ctx.runMutation(internal.followUps.reserveAiContext, args);
    if (!context) return null;
    const key = process.env.GROQ_API_KEY?.trim();
    const model = process.env.GROQ_LLM_MODEL?.trim();
    if (!key || !model) {
      await ctx.runMutation(internal.followUps.applyAiSuggestion, { taskId: args.taskId, failureCode: "AI_NOT_CONFIGURED" });
      return null;
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), foundationPolicy().aiSuggestionTimeoutMs);
    try {
      if (!(await ctx.runQuery(internal.businessProfile.canProcessMessage, { interactionId: context.interactionId }))) throw new Error("AI_ASSISTANT_PAUSED");
      const response = await fetch(GROQ_CHAT_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify({ model, temperature: 0.2, ...groqChatOptions(model, 512, "low"), messages: [
          { role: "system", content: "Write one short WhatsApp follow-up. Never mention or invent price, stock, availability, discounts, links, account numbers, payment details, delivery promises, or facts not supplied. Do not use placeholders." },
          { role: "user", content: `Business context: ${context.businessContext}\nTone: ${context.tone}\nLanguage style: ${context.language}\nAsk whether the customer still needs help. Return only the message.` },
        ] }),
        signal: controller.signal,
      });
      if (!response.ok) throw new Error("AI_PROVIDER_FAILED");
      const body = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
      await ctx.runMutation(internal.followUps.applyAiSuggestion, { taskId: args.taskId, text: body.choices?.[0]?.message?.content?.trim() });
    } catch {
      await ctx.runMutation(internal.followUps.applyAiSuggestion, { taskId: args.taskId, failureCode: "AI_FAILED" });
    } finally {
      clearTimeout(timeout);
    }
    return null;
  },
});

const REASON_GOAL: Record<string, string> = {
  buying_signal: "The customer showed buying interest and has not received an answer yet. Reopen the conversation and ask what they need to decide.",
  asked_no_order: "The conversation went quiet after the customer asked a question. Gently check whether they still need help deciding.",
  awaiting_payment: "The seller recorded an order awaiting payment. Check whether the customer needs help completing it, without asking for or quoting any payment detail.",
};

// Writes the automatic draft. It runs ahead of the availability slot so the
// scheduled dispatch only has to authorize and send.
export const generateAutomaticDraft = internalAction({
  args: { taskId: v.id("followUpTasks") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const context = await ctx.runMutation(internal.followUps.reserveAutomaticContext, args);
    if (!context) return null;
    const key = process.env.GROQ_API_KEY?.trim();
    const model = process.env.GROQ_LLM_MODEL?.trim();
    if (!key || !model) return null; // the validated template already exists
    const history = context.history.map((message) => `${message.role === "owner" ? "Business" : "Customer"}: ${message.content}`).join("\n") || "No earlier text turns.";
    const knowledge = context.knowledge.length ? context.knowledge.join("\n") : "No separately verified facts.";
    const system = `You write one short WhatsApp follow-up for ${context.businessName}. ${context.businessContext ? `About the business: ${context.businessContext}. ` : ""}Tone: ${context.tone}. Write in ${context.language}.
${REASON_GOAL[context.reason] ?? REASON_GOAL.buying_signal}
Never mention or invent a price, stock level, availability, discount, link, account or payment detail, delivery promise, or any fact not listed below. Address the customer as ${context.customerName}. No placeholders, no quotation marks, no markdown.
${WHATSAPP_CHANNEL_RULES}
Verified facts you may use:
${knowledge}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), foundationPolicy().aiSuggestionTimeoutMs);
    try {
      const response = await fetch(GROQ_CHAT_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify({ model, temperature: 0.4, ...groqChatOptions(model, 320, "low"), messages: [
          { role: "system", content: system },
          { role: "user", content: `Recent conversation:\n${history}\n\nWrite the follow-up message only.` },
        ] }),
        signal: controller.signal,
      });
      if (!response.ok) throw new Error("AI_PROVIDER_FAILED");
      const body = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
      await ctx.runMutation(internal.followUps.applyAutomaticDraft, { taskId: args.taskId, text: body.choices?.[0]?.message?.content?.trim() });
    } catch {
      await ctx.runMutation(internal.followUps.applyAutomaticDraft, { taskId: args.taskId, failureCode: "AI_FAILED" });
    } finally {
      clearTimeout(timeout);
    }
    return null;
  },
});

// Scheduled entry point. It authorizes once, reserves a dispatch through the
// assistant ledger, and hands delivery to the existing submit path so consent,
// billing, and provider-window checks are re-applied at send time.
export const dispatchAutomatic = internalAction({
  args: { taskId: v.id("followUpTasks") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const prepared = await ctx.runMutation(internal.followUps.prepareAutomaticDispatch, args);
    if (!prepared?.dispatchId) return null;
    await ctx.runAction(internal.assistantReply.submit, { dispatchId: prepared.dispatchId });
    return null;
  },
});

// Runs the full gate stack and either reserves a follow-up dispatch or defers
// the task. Defers reschedule rather than dropping so a quiet-hours task is
// still delivered later, and cancellations close the task for audit.
export const prepareAutomaticDispatch = internalMutation({
  args: { taskId: v.id("followUpTasks") },
  returns: v.union(v.null(), v.object({ dispatchId: v.union(v.id("assistantDispatches"), v.null()), deferred: v.boolean() })),
  handler: async (ctx, args) => {
    const task = await ctx.db.get(args.taskId);
    if (!task || task.status !== "pending" || !task.availableAt) return null;
    const now = Date.now();
    if (task.availableAt > now) {
      await ctx.scheduler.runAt(task.availableAt, internal.followUps.dispatchAutomatic, { taskId: task._id });
      return { dispatchId: null, deferred: false };
    }
    // A second dispatch for the same task is never allowed: the ledger is the
    // at-most-once boundary.
    if (task.autoState === "dispatching" || task.autoState === "sent") return null;
    const check = await automaticDeliveryCheck(ctx, task, now);
    if (!check.ok) {
      if (["CONVERSATION_UPDATED", "TASK_NOT_PENDING"].includes(check.reason)) {
        await ctx.db.patch(task._id, { status: "cancelled", cancelledAt: now, cancellationReason: check.reason, autoState: "suppressed", autoSkippedReason: check.reason });
        return { dispatchId: null, deferred: false };
      }
      const retryAt = check.retryAt;
      if (check.reason === "OUTSIDE_HOURS" && retryAt) {
        await ctx.db.patch(task._id, { availableAt: retryAt, dueAt: retryAt, autoState: "scheduled", autoScheduledAt: retryAt });
        await ctx.scheduler.runAt(retryAt, internal.followUps.dispatchAutomatic, { taskId: task._id });
        return { dispatchId: null, deferred: true };
      }
      // Consent, billing, connection, or channel problems are permanent for
      // this task; a new inbound message creates a fresh one.
      await ctx.db.patch(task._id, { status: "cancelled", cancelledAt: now, cancellationReason: check.reason, autoState: "suppressed", autoSkippedReason: check.reason });
      return { dispatchId: null, deferred: false };
    }
    const render = renderSafeSuggestion(task.draftText, check.customer.name, check.business.name);
    let candidate = render.text;
    let guardrail = render.validationCode;
    if (containsCommercialClaim(candidate)) {
      // The reply pipeline's fuller commercial guard is stricter than the
      // suggestion validator; fall back to the neutral default rather than
      // sending copy that mentions money, payment, links, or figures.
      candidate = renderSafeSuggestion(undefined, check.customer.name, check.business.name).text;
      guardrail ??= "COMMERCIAL_CLAIM";
    }
    const validation = validateSuggestion(candidate);
    if (!validation.safe || containsCommercialClaim(candidate)) {
      await ctx.db.patch(task._id, { status: "cancelled", cancelledAt: now, cancellationReason: validation.code ?? "UNSAFE_DRAFT", autoState: "suppressed", autoSkippedReason: validation.code ?? "UNSAFE_DRAFT" });
      return { dispatchId: null, deferred: false };
    }
    const content = candidate.trim();
    // The dispatch ledger boundary re-reads the draft, so the stored text must be
    // exactly what is being sent.
    await ctx.db.patch(task._id, { draftText: content, draftHash: await sha256(content), ...(guardrail ? { aiState: "fallback" as const, guardrailCode: guardrail, draftSource: "template" as const } : {}) });
    if (!(await reserveAssistedConversation(ctx, { business: check.business, conversationId: check.conversation._id }))) {
      await ctx.db.patch(task._id, { status: "cancelled", cancelledAt: now, cancellationReason: "BILLING_LIMIT_REACHED", autoState: "suppressed", autoSkippedReason: "BILLING_LIMIT_REACHED" });
      return { dispatchId: null, deferred: false };
    }
    const dispatchId = await ctx.db.insert("assistantDispatches", {
      businessId: task.businessId,
      interactionId: check.interaction._id,
      customerId: task.customerId,
      sessionId: check.session._id,
      target: check.customer.phone,
      isGroup: false,
      content,
      kind: "follow_up",
      followUpTaskId: task._id,
      state: "reserved",
      attempts: 0,
      createdAt: now,
      updatedAt: now,
      ...(check.session.provider === "meta" ? { metaGeneration: check.session.generation, metaCheckAt: now + 60_000 } : {}),
    });
    await ctx.db.patch(task._id, { autoState: "dispatching", autoDispatchId: dispatchId });
    return { dispatchId, deferred: false };
  },
});

// Called when a dispatch reaches a terminal state so the task stops being
// offered to the seller after an automatic send.
export async function closeAutomaticDispatch(ctx: MutationCtx, args: { taskId: Id<"followUpTasks">; dispatchId: Id<"assistantDispatches">; sent: boolean; reason?: string }): Promise<void> {
  const task = await ctx.db.get(args.taskId);
  if (!task) return;
  const now = Date.now();
  if (args.sent) {
    await ctx.db.patch(task._id, { status: "done", completedAt: now, autoState: "sent", autoSentAt: now, autoDispatchId: args.dispatchId });
    await recordBusinessActivity(ctx, task.businessId, now);
    await recordMilestone(ctx, task.businessId, "firstSuggestedActionCompletedAt", now);
    return;
  }
  await ctx.db.patch(task._id, {
    status: "cancelled",
    cancelledAt: now,
    cancellationReason: args.reason ?? "AUTO_SEND_FAILED",
    autoState: "suppressed",
    autoSkippedReason: args.reason ?? "AUTO_SEND_FAILED",
  });
}

export const finishAutomaticDispatch = internalMutation({
  args: { taskId: v.id("followUpTasks"), dispatchId: v.id("assistantDispatches"), sent: v.boolean(), reason: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    await closeAutomaticDispatch(ctx, args);
    return null;
  },
});
