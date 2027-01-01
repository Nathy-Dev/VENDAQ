import { ConvexError, v } from "convex/values";
import { query, mutation, internalQuery, internalMutation } from "./_generated/server";
import { internal } from "./_generated/api";
import { requireBusiness, requireIdentity } from "./lib/authorization";
import { eraseContactAliases, queueCustomerErasure, suppressIdentity } from "./lib/contactPrivacy";
import { identityDigest } from "./lib/crypto";
import { canChooseConnectionProvider, DISCLOSURE_VERSION, foundationPolicy } from "./lib/policy";
import { activeMessageAiEpoch, canProcessInboxMessage, isAiAssistantEnabled } from "./lib/inboxAi";
import { cancelConversationPendingAutomation } from "./lib/conversationAi";
import { connectionState, metaSyncState, pairingMethod, sessionDocument } from "./lib/validators";
import type { Doc } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { newTrial } from "./lib/billingSettings";
import { activateTrialIfPending, workspaceIsReadOnly } from "./lib/billingAccess";
import { recordBusinessActivity, recordConnectionTransition } from "./productAnalytics";

// Signed Meta deliveries that matched no binding, or a binding that was not
// live, are counted instead of only logged. The workspace surfaces them so a
// seller reporting "messages on my phone but not in the inbox" gets a cause.
async function metaDeliveryDrops(ctx: QueryCtx, session: Doc<"whatsappSessions"> | null): Promise<{ dropped: number; inactive: boolean; lastSeenAt: number } | undefined> {
  if (session?.provider !== "meta" || !session.meta || !session.providerInstanceId) return undefined;
  const { wabaId } = session.meta;
  const phoneId = session.providerInstanceId;
  const current = async (kind: "unbound" | "inactive") => {
    const incident = await ctx.db.query("metaWebhookIncidents").withIndex("by_waba_phone_kind", (builder) => builder.eq("wabaId", wabaId).eq("phoneId", phoneId).eq("kind", kind)).unique();
    return incident && incident.expiresAt > Date.now() ? incident : null;
  };
  const unbound = await current("unbound");
  const inactive = await current("inactive");
  if (!unbound && !inactive) return undefined;
  return { dropped: (unbound?.count ?? 0) + (inactive?.count ?? 0), inactive: !!inactive, lastSeenAt: Math.max(unbound?.lastSeenAt ?? 0, inactive?.lastSeenAt ?? 0) };
}

export const workspace = query({
  args: {},
  returns: v.union(v.null(), v.object({ businessId: v.id("businesses"), name: v.string(), timezone: v.string(), retentionDays: v.number(), responseWindowMinutes: v.number(), state: connectionState, lastError: v.union(v.string(), v.null()), lastHealthAt: v.union(v.number(), v.null()), aiEnabled: v.boolean(), customerAutoReplyEnabled: v.boolean(), groupAutoReplyEnabled: v.boolean(), hasBusinessSystemPrompt: v.boolean(), launchReady: v.boolean(), readOnly: v.boolean(), canChooseConnectionProvider: v.boolean(), connectionProvider: v.optional(v.union(v.literal("meta"), v.literal("evolution"))), metaDrops: v.optional(v.object({ dropped: v.number(), inactive: v.boolean(), lastSeenAt: v.number() })), meta: v.optional(v.object({ displayPhone: v.string(), contactsState: metaSyncState, historyState: metaSyncState, historyProgress: v.optional(v.number()) })) })),
  handler: async (ctx) => {
    const identity = await requireIdentity(ctx);
    const business = await ctx.db.query("businesses").withIndex("by_owner", (builder) => builder.eq("ownerId", identity.subject)).unique();
    if (!business || business.foundationVersion !== 1) return null;
    const session = await ctx.db.query("whatsappSessions").withIndex("by_business", (builder) => builder.eq("businessId", business._id)).unique();
    const hasBusinessSystemPrompt = (business.businessSystemPrompt?.trim().length ?? 0) >= 120;
    const aiEnabled = isAiAssistantEnabled(business);
    const customerAutoReplyEnabled = business.customerAutoReplyEnabled ?? false;
    const groupAutoReplyEnabled = business.groupAutoReplyEnabled ?? false;
    const meta = session?.meta;
    const connectionProvider = session ? session.provider ?? ("evolution" as const) : undefined;
    // Sell-side truth check: was a signed Meta delivery dropped recently?
    // Surfaced so "messages on my phone but not in the inbox" has a visible
    // cause instead of only a server log line.
    const metaDrops = await metaDeliveryDrops(ctx, session);
    const readOnly = await workspaceIsReadOnly(ctx, business._id);
    return { businessId: business._id, name: business.name, timezone: business.timezone ?? "Africa/Lagos", retentionDays: business.messageRetentionDays ?? foundationPolicy().messageRetentionDays, responseWindowMinutes: business.responseWindowMinutes ?? foundationPolicy().responseWindowMinutes, state: session?.state ?? "disconnected", lastError: session?.lastError ?? null, lastHealthAt: session?.lastHealthAt ?? null, aiEnabled, customerAutoReplyEnabled, groupAutoReplyEnabled, hasBusinessSystemPrompt, launchReady: !readOnly && session?.state === "connected" && aiEnabled && business.killSwitch === false && hasBusinessSystemPrompt && (customerAutoReplyEnabled || (session.provider !== "meta" && groupAutoReplyEnabled)), readOnly, canChooseConnectionProvider: canChooseConnectionProvider(session, Date.now()), ...(connectionProvider ? { connectionProvider } : {}), ...(metaDrops ? { metaDrops } : {}), ...(meta ? { meta: { displayPhone: meta.displayPhone, contactsState: meta.contactsState, historyState: meta.historyState, historyProgress: meta.historyProgress } } : {}) };
  },
});

export const createBusiness = mutation({
  args: { name: v.string() }, returns: v.id("businesses"),
  handler: async (ctx, args) => {
    const identity = await requireIdentity(ctx);
    const name = args.name.trim();
    if (name.length < 2 || name.length > 100) throw new ConvexError({ code: "INVALID_BUSINESS_NAME" });
    const existing = await ctx.db.query("businesses").withIndex("by_owner", (builder) => builder.eq("ownerId", identity.subject)).unique();
    if (existing) {
      if (existing.foundationVersion !== 1) throw new ConvexError({ code: "OWNER_MIGRATION_REQUIRED" });
      return existing._id;
    }
    const businessId = await ctx.db.insert("businesses", { name, ownerId: identity.subject, whatsappStatus: "disconnected", whatsappMode: "unofficial", onboardingStep: 1, foundationVersion: 1, timezone: "Africa/Lagos", messageRetentionDays: foundationPolicy().messageRetentionDays, killSwitch: true, aiEnabled: false, customerAutoReplyEnabled: false, groupAutoReplyEnabled: false, statusViewerListEnabled: false });
    const now = Date.now();
    const legalAcceptances = await ctx.db.query("legalAcceptances").withIndex("by_subject", (builder) => builder.eq("subject", identity.subject)).take(20);
    for (const acceptance of legalAcceptances) if (!acceptance.businessId) await ctx.db.patch(acceptance._id, { businessId });
    await ctx.db.insert("businessProductMetrics", { businessId, businessCreatedAt: now, createdAt: now, updatedAt: now });
    await recordBusinessActivity(ctx, businessId, now);
    await ctx.db.insert("businessSubscriptions", { businessId, ...await newTrial(ctx, now) });
    return businessId;
  },
});

const workspaceContact = v.object({ customerId: v.id("customers"), name: v.string(), identity: v.string(), isGroup: v.boolean(), lastActivityAt: v.number(), firstInboundAt: v.union(v.number(), v.null()), conversationId: v.union(v.id("conversations"), v.null()), lastMessageText: v.union(v.string(), v.null()), lastMessageRole: v.union(v.literal("customer"), v.literal("owner"), v.literal("system"), v.null()), lastMessageType: v.union(v.string(), v.null()), aiPaused: v.optional(v.boolean()), aiPausedSource: v.optional(v.union(v.literal("manual"), v.literal("auto_non_business"))), aiPausedReason: v.optional(v.string()), aiManualOverride: v.optional(v.boolean()) });

type ContactPreview = { lastMessageText: string | null; lastMessageRole: "customer" | "owner" | "system" | null; lastMessageType: string | null };

const emptyPreview: ContactPreview = { lastMessageText: null, lastMessageRole: null, lastMessageType: null };

// A short, safe preview of the latest retained message. Media gets a label
// instead of an empty snippet; voice notes prefer their transcript.
function messagePreview(message: Doc<"interactions"> | null): ContactPreview {
  if (!message) return emptyPreview;
  const text = message.content.trim();
  const type = message.messageType ?? "text";
  const sender = message.isGroup && message.role === "customer" && message.participantName ? `${message.participantName}: ` : "";
  const fallback = type === "audio"
    ? (message.transcript?.trim() || "Voice note")
    : type === "image" ? "Photo" : type === "video" ? "Video" : type === "document" ? (message.fileName || "Document") : type === "location" ? "Location" : "Message";
  const preview = text || fallback;
  return { lastMessageText: `${sender}${preview.length > 180 ? `${preview.slice(0, 180)}…` : preview}`, lastMessageRole: message.role, lastMessageType: type };
}

async function contactAlias(ctx: QueryCtx, customer: Doc<"customers">) {
  return customer.isGroup ? null : await ctx.db.query("contactAliases").withIndex("by_business_jid", (index) => index.eq("businessId", customer.businessId).eq("jid", customer.phone)).unique();
}

function contactSummary(
  customer: Doc<"customers">,
  alias: Doc<"contactAliases"> | null,
  lastActivityAt: number,
  preview: ContactPreview,
  conversation: Doc<"conversations"> | null,
) {
  const identity = alias?.canonicalJid ?? customer.phone;
  const aiPaused = conversation?.aiPaused === true;
  return {
    customerId: customer._id,
    name: alias?.name || customer.name || (customer.isGroup ? "WhatsApp group" : identity.split("@")[0]),
    identity,
    isGroup: customer.isGroup ?? false,
    lastActivityAt,
    firstInboundAt: customer.firstInboundAt ?? null,
    conversationId: conversation?._id ?? null,
    ...preview,
    aiPaused,
    ...(aiPaused && conversation?.aiPausedSource ? { aiPausedSource: conversation.aiPausedSource } : {}),
    ...(aiPaused && conversation?.aiPausedReason ? { aiPausedReason: conversation.aiPausedReason } : {}),
    ...(conversation?.aiManualOverride ? { aiManualOverride: true } : {}),
  };
}

async function latestPreview(ctx: QueryCtx, customerId: Doc<"customers">["_id"]) {
  return messagePreview(await ctx.db.query("interactions").withIndex("by_customer_timestamp", (builder) => builder.eq("customerId", customerId)).order("desc").first());
}

export const customers = query({
  args: { businessId: v.id("businesses") },
  returns: v.array(workspaceContact),
  handler: async (ctx, args) => {
    await requireBusiness(ctx, args.businessId);
    const conversations = await ctx.db.query("conversations").withIndex("by_business_activity", (builder) => builder.eq("businessId", args.businessId)).order("desc").take(50);
    const output = new Map<string, ReturnType<typeof contactSummary>>();
    for (const conversation of conversations) {
      const customer = await ctx.db.get(conversation.customerId);
      if (!customer || customer.businessId !== args.businessId || customer.deletedAt !== undefined) continue;
      const alias = await contactAlias(ctx, customer);
      const summary = contactSummary(customer, alias, conversation.lastEventAt, await latestPreview(ctx, customer._id), conversation);
      const key = alias?.canonicalJid ?? customer.identityKey ?? customer.phone;
      const current = output.get(key);
      const customerId = current && current.identity === summary.identity ? current.customerId : customer._id;
      // Only merge a preview from a conversation that actually advanced the
      // thread; otherwise an older row's stale snippet would win.
      const advanced = !current || summary.lastActivityAt >= current.lastActivityAt;
      output.set(key, {
        ...summary,
        customerId,
        name: alias?.name || current?.name || summary.name,
        lastActivityAt: Math.max(current?.lastActivityAt ?? 0, conversation.lastEventAt),
        firstInboundAt: current?.firstInboundAt === null || current?.firstInboundAt === undefined || customer.firstInboundAt === undefined ? current?.firstInboundAt ?? customer.firstInboundAt ?? null : Math.min(current.firstInboundAt, customer.firstInboundAt),
        ...(advanced ? {
          lastMessageText: summary.lastMessageText,
          lastMessageRole: summary.lastMessageRole,
          lastMessageType: summary.lastMessageType,
          conversationId: summary.conversationId,
          aiPaused: summary.aiPaused,
          aiPausedSource: summary.aiPausedSource,
          aiPausedReason: summary.aiPausedReason,
          aiManualOverride: summary.aiManualOverride,
        } : {
          aiPaused: current.aiPaused,
          aiPausedSource: current.aiPausedSource,
          aiPausedReason: current.aiPausedReason,
          aiManualOverride: current.aiManualOverride,
        }),
      });
    }
    return [...output.values()].sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  },
});

export const contact = query({
  args: { businessId: v.id("businesses"), selection: v.string() },
  returns: v.union(v.null(), workspaceContact),
  handler: async (ctx, args) => {
    await requireBusiness(ctx, args.businessId);
    const customerId = args.selection.length <= 100 ? ctx.db.normalizeId("customers", args.selection) : null;
    const customer = customerId ? await ctx.db.get(customerId) : null;
    if (!customer || customer.businessId !== args.businessId || customer.deletedAt !== undefined) return null;
    const conversation = await ctx.db.query("conversations").withIndex("by_customer", (builder) => builder.eq("customerId", customer._id)).order("desc").first();
    return contactSummary(customer, await contactAlias(ctx, customer), customer.lastInteraction, await latestPreview(ctx, customer._id), conversation);
  },
});

export const messages = query({
  args: { businessId: v.id("businesses"), customerId: v.id("customers") },
  returns: v.array(v.object({ messageId: v.id("interactions"), role: v.union(v.literal("customer"), v.literal("owner"), v.literal("system")), text: v.string(), timestamp: v.number(), manualReview: v.boolean(), type: v.string(), mediaUrl: v.union(v.string(), v.null()), transcript: v.union(v.string(), v.null()), transcriptionState: v.union(v.literal("pending"), v.literal("completed"), v.literal("failed"), v.null()), imageAnalysisState: v.union(v.literal("pending"), v.literal("completed"), v.literal("failed"), v.null()), assistantGenerated: v.boolean(), replyFeedback: v.union(v.literal("correct"), v.literal("wrong"), v.literal("unsupported"), v.null()), senderName: v.union(v.string(), v.null()), fileName: v.union(v.string(), v.null()) })),
  handler: async (ctx, args) => {
    const business = await requireBusiness(ctx, args.businessId);
    const customer = await ctx.db.get(args.customerId);
    if (!customer || customer.businessId !== args.businessId || customer.deletedAt !== undefined) throw new ConvexError({ code: "NOT_FOUND" });
    const alias = await contactAlias(ctx, customer);
    const linkedCustomers = [customer];
    if (alias) {
      const aliases = await ctx.db.query("contactAliases").withIndex("by_business_canonical", (builder) => builder.eq("businessId", args.businessId).eq("canonicalJid", alias.canonicalJid)).take(20);
      for (const entry of aliases) {
        const linked = await ctx.db.query("customers").withIndex("by_business_phone", (builder) => builder.eq("businessId", args.businessId).eq("phone", entry.jid)).unique();
        if (linked && linked.deletedAt === undefined && !linkedCustomers.some((current) => current._id === linked._id)) linkedCustomers.push(linked);
      }
    }
    const batches = await Promise.all(linkedCustomers.map((linked) => ctx.db.query("interactions").withIndex("by_customer_timestamp", (builder) => builder.eq("customerId", linked._id)).order("desc").take(100)));
    const messages = batches.flat().filter((message) => message.businessId === args.businessId).sort((a, b) => b.timestamp - a.timestamp).slice(0, 100);
    return await Promise.all(messages.map(async (message) => {
      const dispatch = message.assistantDispatchId ? await ctx.db.get(message.assistantDispatchId) : null;
      const assistantGenerated = !!dispatch && (dispatch.kind ?? "assistant_reply") === "assistant_reply";
      const feedback = assistantGenerated ? await ctx.db.query("assistantReplyFeedback").withIndex("by_interaction", (builder) => builder.eq("interactionId", message._id)).unique() : null;
      const conversation = message.conversationId ? await ctx.db.get(message.conversationId) : null;
      const canStillProcess = canProcessInboxMessage(business, message, conversation);
      return { messageId: message._id, role: message.role, text: message.content, timestamp: message.timestamp, manualReview: message.manualReviewRequired ?? false, type: message.messageType ?? "unsupported", mediaUrl: message.mediaUrl ?? null, transcript: message.transcript ?? null, transcriptionState: message.transcriptionState === "pending" && !canStillProcess ? null : message.transcriptionState ?? null, imageAnalysisState: message.imageAnalysisState === "pending" && !canStillProcess ? null : message.imageAnalysisState ?? null, assistantGenerated, replyFeedback: feedback?.rating ?? null, senderName: message.isGroup && message.role === "customer" ? message.participantName ?? null : null, fileName: message.fileName ?? null };
    }));
  },
});

export const failures = query({
  args: { businessId: v.id("businesses") },
  returns: v.array(v.object({ eventId: v.id("inboundEvents"), correlationId: v.string(), attempts: v.number(), code: v.string(), receivedAt: v.number(), retryable: v.boolean() })),
  handler: async (ctx, args) => {
    await requireBusiness(ctx, args.businessId);
    const failures = await ctx.db.query("inboundEvents").withIndex("by_business_state", (builder) => builder.eq("businessId", args.businessId).eq("state", "dead_letter")).order("desc").take(20);
    return failures.map((event) => ({ eventId: event._id, correlationId: event.correlationId, attempts: event.attempts, code: event.errorCode ?? "PROCESSING_FAILED", receivedAt: event.receivedAt, retryable: event.payload !== undefined }));
  },
});

export const retryEvent = mutation({
  args: { businessId: v.id("businesses"), eventId: v.id("inboundEvents") }, returns: v.null(),
  handler: async (ctx, args) => {
    await requireBusiness(ctx, args.businessId);
    const event = await ctx.db.get(args.eventId);
    if (!event || event.businessId !== args.businessId) throw new ConvexError({ code: "NOT_FOUND" });
    if (event.state !== "dead_letter") return null;
    if (!event.payload || event.expiresAt <= Date.now()) throw new ConvexError({ code: "EVENT_EXPIRED" });
    const scheduledId = await ctx.scheduler.runAfter(0, internal.ingestion.runEvent, { eventId: event._id });
    // Keep attempt numbers monotonic across manual retries so an old in-flight
    // completion cannot match a newly issued claim after retry exhaustion.
    await ctx.db.patch(event._id, { state: "pending", retryLimit: event.attempts + foundationPolicy().retryAttempts, dueAt: Date.now(), errorCode: undefined, scheduledId });
    await ctx.db.insert("foundationAudit", { businessId: args.businessId, kind: "event_replayed", correlationId: event.correlationId, at: Date.now(), expiresAt: Date.now() + foundationPolicy().eventRetentionDays * 86400000 });
    return null;
  },
});

export const deleteCustomer = mutation({
  args: { businessId: v.id("businesses"), customerId: v.id("customers") }, returns: v.id("deletionJobs"),
  handler: async (ctx, args) => {
    await requireBusiness(ctx, args.businessId, { allowReadOnly: true });
    const customer = await ctx.db.get(args.customerId);
    if (!customer || customer.businessId !== args.businessId || !customer.identityKey) throw new ConvexError({ code: "NOT_FOUND" });
    if (customer.deletedAt !== undefined || customer.isGroup) return await queueCustomerErasure(ctx, customer);
    const alias = await ctx.db.query("contactAliases").withIndex("by_business_jid", (index) => index.eq("businessId", args.businessId).eq("jid", customer.phone)).unique();
    const canonicalJid = alias?.canonicalJid ?? customer.phone;
    for (const jid of new Set([customer.phone, canonicalJid])) await suppressIdentity(ctx, args.businessId, await identityDigest(args.businessId, jid));
    if (alias?.canonicalIdentityKey) await suppressIdentity(ctx, args.businessId, alias.canonicalIdentityKey);
    const more = await eraseContactAliases(ctx, args.businessId, canonicalJid, true, customer._id);
    return await queueCustomerErasure(ctx, customer, more ? canonicalJid : undefined);
  },
});

export const ownedSession = internalQuery({
  args: { businessId: v.id("businesses") }, returns: v.union(v.null(), sessionDocument),
  handler: async (ctx, args) => {
    await requireBusiness(ctx, args.businessId, { allowReadOnly: false });
    return await ctx.db.query("whatsappSessions").withIndex("by_business", (builder) => builder.eq("businessId", args.businessId)).unique();
  },
});

export const ownedBusiness = internalQuery({
  args: { businessId: v.id("businesses") },
  returns: v.object({ _id: v.id("businesses"), name: v.string() }),
  handler: async (ctx, args) => {
    const business = await requireBusiness(ctx, args.businessId, { allowReadOnly: false });
    return { _id: business._id, name: business.name };
  },
});

export const sessionById = internalQuery({
  args: { sessionId: v.id("whatsappSessions") }, returns: v.union(v.null(), sessionDocument),
  handler: async (ctx, args) => ctx.db.get(args.sessionId),
});

export const sessionByBusiness = internalQuery({
  args: { businessId: v.id("businesses") }, returns: v.union(v.null(), sessionDocument),
  handler: async (ctx, args) => ctx.db.query("whatsappSessions").withIndex("by_business", (builder) => builder.eq("businessId", args.businessId)).unique(),
});

export const sessionByProvider = internalQuery({
  args: { providerInstanceId: v.string(), receivedAt: v.number() },
  returns: v.union(v.null(), v.object({ session: sessionDocument, aiProcessingEpoch: v.union(v.number(), v.null()) })),
  handler: async (ctx, args) => {
    const session = await ctx.db.query("whatsappSessions").withIndex("by_provider", (builder) => builder.eq("providerInstanceId", args.providerInstanceId)).unique();
    if (!session) return null;
    const business = await ctx.db.get(session.businessId);
    return { session, aiProcessingEpoch: activeMessageAiEpoch(business, args.receivedAt) };
  },
});

export const prepareSession = internalMutation({
  args: { businessId: v.id("businesses"), tokenCiphertext: v.string(), tokenHash: v.string(), disclosureVersion: v.string(), pairingMethod },
  returns: v.object({ sessionId: v.id("whatsappSessions"), claimed: v.boolean() }),
  handler: async (ctx, args) => {
    await requireBusiness(ctx, args.businessId);
    if (args.disclosureVersion !== DISCLOSURE_VERSION) throw new ConvexError({ code: "DISCLOSURE_REQUIRED" });
    const existing = await ctx.db.query("whatsappSessions").withIndex("by_business", (builder) => builder.eq("businessId", args.businessId)).unique();
    const now = Date.now();
    const operationLeaseUntil = now + foundationPolicy().providerTimeoutMs * 5 + 5000;
    const switchingFromMeta = existing?.provider === "meta";
    if (switchingFromMeta && !canChooseConnectionProvider(existing, now)) throw new ConvexError({ code: "META_CONNECTION_EXISTS" });
    if (existing && !switchingFromMeta) {
      if (existing.state === "connected") return { sessionId: existing._id, claimed: false };
      if (existing.state === "revoked") throw new ConvexError({ code: "SESSION_REVOKED_REQUIRES_OPERATOR_RESET" });
      if ((existing.operationLeaseUntil ?? 0) > now) return { sessionId: existing._id, claimed: false };
      // Fence connection attempts without invalidating accepted message jobs.
      await ctx.db.patch(existing._id, { operationLeaseUntil, operationVersion: (existing.operationVersion ?? 0) + 1, disclosureVersion: args.disclosureVersion, updatedAt: now, pairingMethod: args.pairingMethod, qrCiphertext: undefined, qrExpiresAt: undefined, pairingCodeCiphertext: undefined, pairingCodeExpiresAt: undefined });
      return { sessionId: existing._id, claimed: true };
    }
    const fields = { businessId: args.businessId, instanceName: `pipelixr-${args.businessId}`, generation: (existing?.generation ?? 0) + 1, state: "provisioning" as const, tokenCiphertext: args.tokenCiphertext, tokenHash: args.tokenHash, disclosureVersion: args.disclosureVersion, consentAt: now, updatedAt: now, pairingMethod: args.pairingMethod, nextHealthAt: now + foundationPolicy().healthIntervalMs, operationLeaseUntil };
    const sessionId = existing?._id ?? await ctx.db.insert("whatsappSessions", { ...fields, createdAt: now });
    if (existing) await ctx.db.patch(sessionId, { ...fields, provider: undefined, metaAttemptClaimed: undefined, lastError: undefined, lastHealthAt: undefined });
    await ctx.db.patch(args.businessId, { disclosureVersion: args.disclosureVersion, onboardingStep: 2, whatsappMode: "unofficial", ...(switchingFromMeta ? { killSwitch: true, customerAutoReplyEnabled: false, groupAutoReplyEnabled: false } : {}) });
    return { sessionId, claimed: true };
  },
});

export const updateSession = internalMutation({
  args: { sessionId: v.id("whatsappSessions"), generation: v.number(), operationVersion: v.optional(v.number()), state: connectionState, providerInstanceId: v.optional(v.string()), code: v.optional(v.string()), health: v.optional(v.boolean()), qrCiphertext: v.optional(v.string()), pairingCodeCiphertext: v.optional(v.string()), completeOperation: v.optional(v.boolean()) }, returns: v.null(),
  handler: async (ctx, args) => {
    const session = await ctx.db.get(args.sessionId);
    if (!session || session.generation !== args.generation || (args.operationVersion !== undefined && args.operationVersion !== (session.operationVersion ?? 0))) return null;
    if (args.providerInstanceId) {
      const linked = await ctx.db.query("whatsappSessions").withIndex("by_provider", (builder) => builder.eq("providerInstanceId", args.providerInstanceId)).unique();
      if (linked && linked._id !== session._id) throw new ConvexError({ code: "INSTANCE_ALREADY_BOUND" });
    }
    // A create response can arrive after revocation. Retain its binding for the
    // delayed disconnect, but never reactivate local ingestion.
    if (session.state === "revoked") {
      if (args.providerInstanceId) await ctx.db.patch(session._id, { providerInstanceId: args.providerInstanceId });
      return null;
    }
    if (session.state === "connected" && args.operationVersion !== undefined && !args.health && args.state !== "connected") {
      if (args.completeOperation) await ctx.db.patch(session._id, { operationLeaseUntil: undefined });
      return null;
    }
    const now = Date.now();
    await ctx.db.patch(session._id, {
      state: args.state, updatedAt: now, lastError: args.code,
      ...(args.completeOperation ? { operationLeaseUntil: undefined } : {}),
      ...(args.providerInstanceId ? { providerInstanceId: args.providerInstanceId } : {}),
      ...(args.health ? { lastHealthAt: now, nextHealthAt: now + foundationPolicy().healthIntervalMs } : {}),
      ...(args.qrCiphertext && session.pairingMethod !== "phone" ? { qrCiphertext: args.qrCiphertext, qrExpiresAt: now + foundationPolicy().qrLifetimeMs } : {}),
      ...(args.pairingCodeCiphertext && session.pairingMethod === "phone" ? { pairingCodeCiphertext: args.pairingCodeCiphertext, pairingCodeExpiresAt: now + foundationPolicy().qrLifetimeMs } : {}),
      ...(args.state !== "pending" ? { qrCiphertext: undefined, qrExpiresAt: undefined, pairingCodeCiphertext: undefined, pairingCodeExpiresAt: undefined } : {}),
    });
    await ctx.db.patch(session.businessId, { whatsappStatus: args.state === "connected" ? "connected" : args.state === "error" ? "error" : args.state === "pending" ? "pending" : "disconnected" });
    if (args.state === "connected") await activateTrialIfPending(ctx, session.businessId, now);
    if (session.state !== args.state || args.code) await recordConnectionTransition(ctx, { businessId: session.businessId, sessionId: session._id, previousState: session.state, currentState: args.state, code: args.code, at: now });
    return null;
  },
});

export const repairSessionCredential = internalMutation({
  args: {
    sessionId: v.id("whatsappSessions"),
    generation: v.number(),
    providerInstanceId: v.string(),
    expectedTokenHash: v.string(),
    tokenCiphertext: v.string(),
    tokenHash: v.string(),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const session = await ctx.db.get(args.sessionId);
    if (
      !session ||
      session.state === "revoked" ||
      session.generation !== args.generation ||
      session.providerInstanceId !== args.providerInstanceId ||
      session.tokenHash !== args.expectedTokenHash
    ) return false;
    await ctx.db.patch(session._id, {
      tokenCiphertext: args.tokenCiphertext,
      tokenHash: args.tokenHash,
      updatedAt: Date.now(),
      lastError: undefined,
    });
    return true;
  },
});

export const revokeSession = mutation({
  args: { businessId: v.id("businesses") }, returns: v.null(),
  handler: async (ctx, args) => {
    await requireBusiness(ctx, args.businessId, { allowReadOnly: true });
    const session = await ctx.db.query("whatsappSessions").withIndex("by_business", (builder) => builder.eq("businessId", args.businessId)).unique();
    if (!session || session.state === "revoked") return null;
    if (session.provider === "meta") throw new ConvexError({ code: "USE_META_DISCONNECT" });
    await ctx.db.patch(session._id, { state: "revoked", updatedAt: Date.now(), qrCiphertext: undefined, qrExpiresAt: undefined, pairingCodeCiphertext: undefined, pairingCodeExpiresAt: undefined, disconnectAttempts: 0, disconnectDueAt: Math.max(Date.now(), session.operationLeaseUntil ?? 0) + foundationPolicy().providerTimeoutMs });
    await ctx.db.patch(args.businessId, { whatsappStatus: "disconnected", killSwitch: true });
    await ctx.scheduler.runAfter(Math.max(0, (session.operationLeaseUntil ?? 0) - Date.now()) + foundationPolicy().providerTimeoutMs, internal.connections.disconnectRevoked, { sessionId: session._id, generation: session.generation });
    return null;
  },
});

export const markCreateAttempt = internalMutation({
  args: { sessionId: v.id("whatsappSessions"), generation: v.number() }, returns: v.boolean(),
  handler: async (ctx, args) => {
    const session = await ctx.db.get(args.sessionId);
    if (!session || session.generation !== args.generation || session.state === "revoked" || session.createAttemptedAt !== undefined) return false;
    await ctx.db.patch(session._id, { createAttemptedAt: Date.now() });
    return true;
  },
});

export const recordDisconnectFailure = internalMutation({
  args: { sessionId: v.id("whatsappSessions"), generation: v.number(), code: v.string() }, returns: v.null(),
  handler: async (ctx, args) => {
    const session = await ctx.db.get(args.sessionId);
    if (!session || session.generation !== args.generation || session.state !== "revoked") return null;
    const attempts = session.disconnectAttempts ?? 0;
    const exhausted = attempts >= foundationPolicy().retryAttempts;
    if (exhausted) {
      await ctx.db.patch(session._id, { lastError: "PROVIDER_DISCONNECT_DEAD_LETTER", disconnectDueAt: undefined, updatedAt: Date.now() });
      const existing = await ctx.db.query("foundationAudit").withIndex("by_business_time", (builder) => builder.eq("businessId", session.businessId)).order("desc").take(20);
      if (!existing.some((entry) => entry.kind === "disconnect_dead_letter" && entry.correlationId === session._id)) {
        await ctx.db.insert("foundationAudit", { businessId: session.businessId, kind: "disconnect_dead_letter", correlationId: session._id, code: args.code, at: Date.now(), expiresAt: Date.now() + foundationPolicy().eventRetentionDays * 86400000 });
      }
      return null;
    }
    const delay = foundationPolicy().retryBaseMs * 2 ** Math.max(0, attempts - 1);
    const disconnectDueAt = Date.now() + delay;
    const scheduledId = await ctx.scheduler.runAfter(delay, internal.connections.disconnectRevoked, { sessionId: session._id, generation: session.generation });
    await ctx.db.patch(session._id, { lastError: args.code, disconnectDueAt, updatedAt: Date.now() });
    void scheduledId;
    return null;
  },
});

// Persist attempts before the provider call. Maintenance can recover an action
// that terminates after claiming, without relying on action-level auto-retries.
export const claimDisconnect = internalMutation({
  args: { sessionId: v.id("whatsappSessions"), generation: v.number() },
  returns: v.union(v.null(), sessionDocument),
  handler: async (ctx, args) => {
    const session = await ctx.db.get(args.sessionId);
    if (!session || session.generation !== args.generation || session.state !== "revoked" || session.disconnectedAt || (session.disconnectDueAt ?? 0) > Date.now()) return null;
    const attempts = session.disconnectAttempts ?? 0;
    if (attempts >= foundationPolicy().retryAttempts) {
      if (session.lastError !== "PROVIDER_DISCONNECT_DEAD_LETTER") {
        await ctx.db.patch(session._id, { lastError: "PROVIDER_DISCONNECT_DEAD_LETTER" });
        await ctx.db.insert("foundationAudit", { businessId: session.businessId, kind: "disconnect_dead_letter", correlationId: session._id, code: "PROVIDER_DISCONNECT_DEAD_LETTER", at: Date.now(), expiresAt: Date.now() + foundationPolicy().eventRetentionDays * 86400000 });
      }
      return null;
    }
    // The due timestamp is a lease for crash recovery. A retry is scheduled only
    // after a definite failure, never before the provider outcome is known.
    await ctx.db.patch(session._id, { disconnectAttempts: attempts + 1, disconnectDueAt: Date.now() + foundationPolicy().leaseMs });
    return await ctx.db.get(session._id);
  },
});

export const completeDisconnect = internalMutation({
  args: { sessionId: v.id("whatsappSessions"), generation: v.number() }, returns: v.null(),
  handler: async (ctx, args) => {
    const session = await ctx.db.get(args.sessionId);
    if (session?.state === "revoked" && session.generation === args.generation) {
      // Revoked sessions cannot reconnect; remove their credential after cleanup.
      await ctx.db.patch(session._id, { disconnectedAt: Date.now(), disconnectDueAt: undefined, tokenCiphertext: "", tokenHash: "", lastError: undefined, operationLeaseUntil: undefined });
    }
    return null;
  },
});

export const resetRevokedSession = internalMutation({
  args: {
    sessionId: v.id("whatsappSessions"),
    generation: v.number(),
    operationVersion: v.number(),
    tokenCiphertext: v.string(),
    tokenHash: v.string(),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const session = await ctx.db.get(args.sessionId);
    if (!session || session.state !== "revoked" || session.generation !== args.generation || (session.operationVersion ?? 0) !== args.operationVersion) return false;
    const now = Date.now();
    await ctx.db.patch(session._id, {
      providerInstanceId: undefined,
      generation: session.generation + 1,
      state: "disconnected",
      tokenCiphertext: args.tokenCiphertext,
      tokenHash: args.tokenHash,
      updatedAt: now,
      lastHealthAt: undefined,
      nextHealthAt: now + foundationPolicy().healthIntervalMs,
      operationLeaseUntil: undefined,
      operationVersion: (session.operationVersion ?? 0) + 1,
      createAttemptedAt: undefined,
      lastError: undefined,
      qrCiphertext: undefined,
      qrExpiresAt: undefined,
      pairingMethod: undefined,
      pairingCodeCiphertext: undefined,
      pairingCodeExpiresAt: undefined,
      disconnectAttempts: undefined,
      disconnectDueAt: undefined,
      disconnectedAt: undefined,
    });
    await ctx.db.patch(session.businessId, { whatsappStatus: "disconnected", killSwitch: true });
    await ctx.db.insert("foundationAudit", { businessId: session.businessId, kind: "session_reset", correlationId: session._id, code: "REMOTE_INSTANCE_ABSENT", at: now, expiresAt: now + foundationPolicy().eventRetentionDays * 86400000 });
    return true;
  },
});

export const privacyJobs = query({
  args: { businessId: v.id("businesses") },
  returns: v.array(v.object({ jobId: v.id("deletionJobs"), state: v.union(v.literal("pending"), v.literal("done"), v.literal("dead_letter")), requestedAt: v.number(), code: v.union(v.string(), v.null()) })),
  handler: async (ctx, args) => {
    await requireBusiness(ctx, args.businessId);
    const jobs = await ctx.db.query("deletionJobs").withIndex("by_business", (builder) => builder.eq("businessId", args.businessId)).order("desc").take(20);
    return jobs.map((job) => ({ jobId: job._id, state: job.state, requestedAt: job.requestedAt, code: job.errorCode ?? null }));
  },
});

export const setConversationAi = mutation({
  args: {
    businessId: v.id("businesses"),
    conversationId: v.id("conversations"),
    enabled: v.boolean(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireBusiness(ctx, args.businessId, { allowReadOnly: true });
    if (args.enabled && await workspaceIsReadOnly(ctx, args.businessId)) {
      throw new ConvexError({ code: "BILLING_UPGRADE_REQUIRED" });
    }
    const conversation = await ctx.db.get(args.conversationId);
    if (!conversation || conversation.businessId !== args.businessId) {
      throw new ConvexError({ code: "NOT_FOUND" });
    }
    const now = Date.now();
    if (args.enabled) {
      await ctx.db.patch(conversation._id, {
        aiPaused: false,
        aiPausedSource: undefined,
        aiPausedReason: undefined,
        aiPausedAt: undefined,
        aiManualOverride: true,
      });
    } else {
      await ctx.db.patch(conversation._id, {
        aiPaused: true,
        aiPausedSource: "manual",
        aiPausedReason: undefined,
        aiPausedAt: now,
        aiManualOverride: true,
      });
      await cancelConversationPendingAutomation(ctx, conversation, "CONVERSATION_AI_PAUSED", now);
    }
    await recordBusinessActivity(ctx, args.businessId, now);
    return null;
  },
});

export const autoPauseNonBusinessConversation = internalMutation({
  args: {
    conversationId: v.id("conversations"),
    interactionId: v.id("interactions"),
    reason: v.string(),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const conversation = await ctx.db.get(args.conversationId);
    const interaction = await ctx.db.get(args.interactionId);
    if (!conversation || !interaction || interaction.businessId !== conversation.businessId) return false;
    // Respect manual owner choice and avoid redundant writes.
    if (conversation.aiPaused || conversation.aiManualOverride) return false;
    // Never auto-pause an established buyer with an order or appointment.
    const [existingOrder, existingAppointment] = await Promise.all([
      ctx.db.query("orders").withIndex("by_customer", (builder) => builder.eq("customerId", conversation.customerId)).first(),
      ctx.db.query("appointments").withIndex("by_customer_start", (builder) => builder.eq("customerId", conversation.customerId)).first(),
    ]);
    if (existingOrder || existingAppointment) return false;
    const now = Date.now();
    const reason = args.reason.replaceAll("\u0000", "").replace(/\s+/g, " ").trim().slice(0, 140) || "Personal conversation unrelated to your business";
    await ctx.db.patch(conversation._id, {
      aiPaused: true,
      aiPausedSource: "auto_non_business",
      aiPausedReason: reason,
      aiPausedAt: now,
    });
    await cancelConversationPendingAutomation(ctx, conversation, "NON_BUSINESS_CONVERSATION", now);
    return true;
  },
});

export const retryDeletion = mutation({
  args: { businessId: v.id("businesses"), jobId: v.id("deletionJobs") }, returns: v.null(),
  handler: async (ctx, args) => {
    await requireBusiness(ctx, args.businessId, { allowReadOnly: true });
    const job = await ctx.db.get(args.jobId);
    if (!job || job.businessId !== args.businessId) throw new ConvexError({ code: "NOT_FOUND" });
    if (job.state !== "dead_letter") return null;
    const scheduledId = await ctx.scheduler.runAfter(0, internal.maintenance.deleteCustomerBatch, { jobId: job._id });
    await ctx.db.patch(job._id, { state: "pending", attempts: 1, dueAt: Date.now(), scheduledId, errorCode: undefined });
    return null;
  },
});
