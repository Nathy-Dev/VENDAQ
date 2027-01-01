import { ConvexError, v } from "convex/values";
import { internalAction, internalMutation, internalQuery, mutation, query, type QueryCtx, type MutationCtx } from "./_generated/server";
import { components, internal } from "./_generated/api";
import { Agent } from "@convex-dev/agent";
import { convexGateway } from "@convex-dev/ai-sdk-provider";
import { wrapLanguageModel } from "ai";
import { decryptSecret } from "./lib/crypto";
import { assistantReplyDelayMs, BUSINESS_SYSTEM_PROMPT_MIN_LENGTH } from "./lib/launch";
import { foundationPolicy } from "./lib/policy";
import { canSendServiceMessage } from "./lib/compliance";
import { providerSendResult, sendAuthorizedAssistantMedia, sendAuthorizedAssistantText, showAuthorizedAssistantTyping } from "./lib/evolution";
import { groupMayAutoReply } from "./lib/groupGovernance";
import { CUSTOMER_SPEECH_STYLE_RULES, CONVERSATION_STEERING_RULES, normalizeAssistantReply, WHATSAPP_CHANNEL_RULES } from "./lib/assistantStyle";
import { isAcknowledgementTurn, looksLikeHandoffReply, safeAcknowledgementReply, COMMERCIAL_SAFE_REWRITE_RULES } from "./lib/conversation";
import { containsCommercialClaim } from "./lib/suggestions";
import { formatNaira } from "./lib/catalog";
import { runChatCompletion } from "./aiRouter";
import { AiRouterError, backoffWithJitterMs, isTransientRetryableKind } from "./lib/aiRouter";
import { reserveAssistedConversation } from "./lib/billingAccess";
import { billingAccess } from "./lib/billingAccess";
import { recordDuplicateDispatch, recordResponseTime } from "./productAnalytics";
import { canProcessInboxMessage, isConversationAiPaused } from "./lib/inboxAi";
import { buildRelevanceClassificationMessages, evaluateConversationRelevanceHeuristics, parseRelevanceClassification } from "./lib/conversationRelevance";
import { resolveChatChain } from "./lib/aiRouter";
import type { ActionCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import type { Doc } from "./_generated/dataModel";
import { metaRecipient, MetaError, sendMetaMedia, sendMetaText, META_SERVICE_WINDOW_MS } from "./lib/meta";
import { requireBusiness } from "./lib/authorization";
import { automaticDeliveryCheck, closeAutomaticDispatch } from "./followUps";

const sellerReplyArgs = { businessId: v.id("businesses"), customerId: v.id("customers") };
const sellerReplyState = v.union(v.literal("queued"), v.literal("accepted"), v.literal("sent"), v.literal("delivered"), v.literal("read"), v.literal("failed"), v.literal("unknown"), v.literal("cancelled"));
const metaDispatchDeadline = 60_000;

async function sellerReplyTarget(ctx: QueryCtx | MutationCtx, business: Doc<"businesses">, customer: Doc<"customers">, session?: Doc<"whatsappSessions"> | null) {
  if (process.env.META_WHATSAPP_SEND_ENABLED !== "true" || customer.businessId !== business._id || customer.isGroup || !metaRecipient(customer.phone)) return null;
  const binding = session ?? await ctx.db.query("whatsappSessions").withIndex("by_business", (builder) => builder.eq("businessId", business._id)).unique();
  if (!binding || binding.businessId !== business._id || binding.provider !== "meta" || binding.state !== "connected" || !binding.providerInstanceId) return null;
  const conversation = await ctx.db.query("conversations").withIndex("by_customer", (builder) => builder.eq("customerId", customer._id)).first();
  const inboundAt = conversation?.metaInboundAt;
  if (!conversation || conversation.businessId !== business._id || conversation.metaInboundGeneration !== binding.generation || !inboundAt || inboundAt <= Date.now() - META_SERVICE_WINDOW_MS || !await canSendServiceMessage(ctx, customer)) return null;
  const access = await billingAccess(ctx, business);
  if (!access.canUsePaidFeatures) return null;
  return { binding, conversation, expiresAt: inboundAt + META_SERVICE_WINDOW_MS };
}

export const sellerReplyInfo = query({
  args: sellerReplyArgs,
  returns: v.object({ expiresAt: v.union(v.number(), v.null()), latest: v.union(sellerReplyState, v.null()) }),
  handler: async (ctx, args) => {
    const business = await requireBusiness(ctx, args.businessId);
    const customer = await ctx.db.get(args.customerId);
    if (!customer || customer.businessId !== business._id || customer.deletedAt !== undefined) throw new ConvexError({ code: "NOT_FOUND" });
    const target = await sellerReplyTarget(ctx, business, customer);
    const latest = await ctx.db.query("assistantDispatches").withIndex("by_customer_kind", (builder) => builder.eq("customerId", customer._id).eq("kind", "seller_reply")).order("desc").first();
    return { expiresAt: target?.expiresAt ?? null, latest: latest?.metaDeliveryState ?? (latest?.state === "reserved" || latest?.state === "submitting" ? "queued" as const : latest?.state ?? null) };
  },
});

export const queueSellerReply = mutation({
  args: { ...sellerReplyArgs, requestId: v.string(), content: v.string() }, returns: v.id("assistantDispatches"),
  handler: async (ctx, args) => {
    const business = await requireBusiness(ctx, args.businessId);
    const customer = await ctx.db.get(args.customerId);
    if (!customer || customer.businessId !== business._id || customer.deletedAt !== undefined) throw new ConvexError({ code: "NOT_FOUND" });
    const content = args.content.trim();
    if (!/^[a-f0-9-]{36}$/.test(args.requestId) || !content || content.length > 4096) throw new ConvexError({ code: "META_INVALID_REPLY" });
    const previous = await ctx.db.query("assistantDispatches").withIndex("by_business_meta_request", (builder) => builder.eq("businessId", business._id).eq("metaRequestKey", args.requestId)).unique();
    if (previous) {
      if (previous.customerId !== customer._id || previous.content !== content) throw new ConvexError({ code: "META_REQUEST_CONFLICT" });
      return previous._id;
    }
    const target = await sellerReplyTarget(ctx, business, customer);
    if (!target) throw new ConvexError({ code: "META_SERVICE_REPLY_UNAVAILABLE" });
    const now = Date.now();
    const burst = await ctx.db.query("assistantDispatches").withIndex("by_business_time", (builder) => builder.eq("businessId", business._id).gte("createdAt", now - 10_000)).take(20);
    const preceding = await ctx.db.query("assistantDispatches").withIndex("by_customer_kind", (builder) => builder.eq("customerId", customer._id).eq("kind", "seller_reply")).order("desc").first();
    if (burst.length === 20 || (preceding && (preceding.createdAt > now - 2000 || ["reserved", "submitting", "unknown"].includes(preceding.state)))) throw new ConvexError({ code: "META_REPLY_RATE_LIMIT" });
    const inbound = target.conversation.metaInboundId ? await ctx.db.get(target.conversation.metaInboundId) : null;
    if (!inbound || inbound.customerId !== customer._id || inbound.role !== "customer" || inbound.sessionId !== target.binding._id) throw new ConvexError({ code: "META_SERVICE_REPLY_UNAVAILABLE" });
    const dispatchId = await ctx.db.insert("assistantDispatches", { businessId: business._id, customerId: customer._id, interactionId: inbound._id, sessionId: target.binding._id, target: customer.phone, content, metaGeneration: target.binding.generation, metaRequestKey: args.requestId, metaCheckAt: now + metaDispatchDeadline, isGroup: false, kind: "seller_reply", state: "reserved", attempts: 0, createdAt: now, updatedAt: now });
    await ctx.scheduler.runAfter(0, internal.assistantReply.submit, { dispatchId });
    return dispatchId;
  },
});

function metaCanReply(session: Doc<"whatsappSessions">, interaction: Doc<"interactions">, conversation: Doc<"conversations"> | null, target: string, kind = "assistant_reply") {
  if (session.provider !== "meta") return true;
  return process.env.META_WHATSAPP_SEND_ENABLED === "true" && metaRecipient(target) !== null && !!conversation &&
    conversation.metaInboundGeneration === session.generation && (conversation.metaInboundAt ?? 0) > Date.now() - META_SERVICE_WINDOW_MS &&
    interaction.timestamp >= Math.floor(session.consentAt / 1000) * 1000 && (kind !== "assistant_reply" || (conversation.lastOwnerAt ?? 0) < interaction.timestamp);
}

const candidate = v.object({
  businessId: v.id("businesses"),
  interactionId: v.id("interactions"),
  customerId: v.id("customers"),
  conversationId: v.union(v.id("conversations"), v.null()),
  agentThreadId: v.union(v.string(), v.null()),
  sessionId: v.id("whatsappSessions"),
  target: v.string(),
  customerName: v.string(),
  inboundContent: v.string(),
  inboundIsVoiceNote: v.boolean(),
  systemPrompt: v.string(),
  businessName: v.string(),
  businessIndustry: v.union(v.string(), v.null()),
  aiManualOverride: v.boolean(),
  hasCustomerHistory: v.boolean(),
  isGroup: v.boolean(),
  tokenCiphertext: v.string(),
  providerInstanceId: v.string(),
});

export const candidateForInteraction = internalQuery({
  args: { interactionId: v.id("interactions") },
  returns: v.union(v.null(), candidate),
  handler: async (ctx, args) => {
    const interaction = await ctx.db.get(args.interactionId);
    if (!interaction || interaction.role !== "customer" || interaction.manualReviewRequired || !["text", "audio", "image"].includes(interaction.messageType ?? "")) return null;
    if (interaction.messageType === "image" && (interaction.imageAnalysisState !== "completed" || !interaction.imageAnalysis?.trim())) return null;
    const existing = await ctx.db.query("assistantDispatches").withIndex("by_interaction", (builder) => builder.eq("interactionId", interaction._id)).take(20);
    if (existing.some((dispatch) => (dispatch.kind ?? "assistant_reply") === "assistant_reply")) return null;
    const [business, customer, session] = await Promise.all([
      ctx.db.get(interaction.businessId),
      ctx.db.get(interaction.customerId),
      interaction.sessionId ? ctx.db.get(interaction.sessionId) : null,
    ]);
    const conversation = interaction.conversationId ? await ctx.db.get(interaction.conversationId) : null;
    if (!canProcessInboxMessage(business, interaction, conversation) || !customer || customer.deletedAt !== undefined || customer.businessId !== business._id || !session || session.businessId !== business._id || session.state !== "connected" || !session.providerInstanceId) return null;
    const access = await billingAccess(ctx, business);
    if (!access.aiAvailable || !access.automation) return null;
    if (conversation && (conversation.businessId !== business._id || conversation.customerId !== customer._id)) return null;
    if (!metaCanReply(session, interaction, conversation, customer.phone)) return null;
    let systemPrompt = business.businessSystemPrompt?.trim() ?? "";
    if (systemPrompt.length < BUSINESS_SYSTEM_PROMPT_MIN_LENGTH || (business.killSwitch ?? true)) return null;
    const isGroup = interaction.isGroup ?? customer.isGroup ?? false;
    if (isGroup) {
      if (!(business.groupAutoReplyEnabled ?? false)) return null;
      const group = await ctx.db.query("managedGroups").withIndex("by_business_group", (builder) => builder.eq("businessId", business._id).eq("groupJid", customer.phone)).unique();
      if (!group || !groupMayAutoReply(group, interaction)) return null;
      if (group.customInstructions?.trim()) systemPrompt += `\n\nRules for this WhatsApp group:\n${group.customInstructions.trim()}`;
      systemPrompt += "\n\nGroup privacy rule: Never message a participant privately, request private details, or claim a private handoff has happened unless the participant explicitly agrees in the group and the business owner completes that handoff.";
    } else if (!(business.customerAutoReplyEnabled ?? false)) {
      return null;
    }
    const aiManualOverride = conversation?.aiManualOverride === true;
    const hasCustomerHistory = !isGroup && !aiManualOverride
      ? Boolean(
          await ctx.db.query("orders").withIndex("by_customer", (builder) => builder.eq("customerId", customer._id)).first()
          || await ctx.db.query("appointments").withIndex("by_customer_start", (builder) => builder.eq("customerId", customer._id)).first(),
        )
      : false;
    return {
      businessId: business._id,
      interactionId: interaction._id,
      customerId: customer._id,
      conversationId: conversation?._id ?? null,
      agentThreadId: conversation?.agentThreadId ?? null,
      sessionId: session._id,
      target: customer.phone,
      customerName: customer.name ?? (isGroup ? "the group" : "customer"),
      inboundContent: interaction.content,
      inboundIsVoiceNote: interaction.messageType === "audio",
      systemPrompt,
      businessName: business.name,
      businessIndustry: business.industry ?? null,
      aiManualOverride,
      hasCustomerHistory,
      isGroup,
      tokenCiphertext: session.tokenCiphertext,
      providerInstanceId: session.providerInstanceId,
    };
  },
});

export const attachAgentThread = internalMutation({
  args: { conversationId: v.id("conversations"), interactionId: v.id("interactions"), threadId: v.string() },
  returns: v.object({ threadId: v.string(), attached: v.boolean() }),
  handler: async (ctx, args) => {
    const conversation = await ctx.db.get(args.conversationId);
    const interaction = await ctx.db.get(args.interactionId);
    if (!conversation || !interaction || interaction.conversationId !== conversation._id || interaction.businessId !== conversation.businessId || !canProcessInboxMessage(await ctx.db.get(conversation.businessId), interaction, conversation)) return { threadId: args.threadId, attached: false };
    if (conversation.agentThreadId) return { threadId: conversation.agentThreadId, attached: conversation.agentThreadId === args.threadId };
    await ctx.db.patch(conversation._id, { agentThreadId: args.threadId.slice(0, 200) });
    return { threadId: args.threadId, attached: true };
  },
});

const HISTORY_MESSAGE_LIMIT = 12;

function sanitizeHistoryText(value: string): string {
  return value
    .normalize("NFKC")
    .replace(/[​-‍﻿]/g, "")
    .replace(/(?:https?:\/\/|www\.)\S+/gi, "[link]")
    .replace(/[₦$€£¥]\s?[\d,]+(?:\.\d+)?/g, "[amount]")
    .replace(/\b(?:ngn|usd|gbp|eur|naira)\s*[\d,]+(?:\.\d+)?\b/gi, "[amount]")
    .replace(/\b\d[\d,.]*\s*(?:k|m|thousand|million)\b/gi, "[amount]")
    .replace(/\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b/g, "[amount]")
    .replace(/\b\d{8,}\b/g, "[number]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 2_000);
}

function maskApprovedCatalogueAmount(content: string): string {
  return content
    .replace(/[₦$€£¥]\s?[\d,]+(?:\.\d+)?/g, "[amount already shared]")
    .replace(/\b(?:ngn|naira)\s*[\d,]+(?:\.\d+)?\b/gi, "[amount already shared]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 2_000);
}

function mediaHistoryNote(messageType: string | undefined, itemName?: string): string {
  const label = messageType === "video" ? "video" : messageType === "image" ? "photo" : "attachment";
  return itemName ? `[Sent a ${label} of ${itemName}]` : `[Sent a ${label}]`;
}

export const recentConversation = internalQuery({
  args: { interactionId: v.id("interactions") },
  returns: v.array(v.object({ role: v.union(v.literal("customer"), v.literal("owner"), v.literal("system")), content: v.string() })),
  handler: async (ctx, args) => {
    const current = await ctx.db.get(args.interactionId);
    if (!current) return [];
    const business = await ctx.db.get(current.businessId);
    if (!canProcessInboxMessage(business, current)) return [];
    // Keep the thread scoped to this conversation so two conversations with the
    // same contact never bleed into each other, while falling back to the old
    // customer-wide lookup for legacy rows that predate conversation IDs.
    const messages = current.conversationId
      ? await ctx.db.query("interactions").withIndex("by_conversation", (builder) => builder.eq("conversationId", current.conversationId!)).order("desc").take(48)
      : await ctx.db.query("interactions").withIndex("by_customer", (builder) => builder.eq("customerId", current.customerId)).order("desc").take(48);
    const history: Array<{ role: "customer" | "owner" | "system"; content: string }> = [];
    for (const message of messages) {
      if (history.length >= HISTORY_MESSAGE_LIMIT) break;
      if (message._id === current._id || message.businessId !== business._id || message.customerId !== current.customerId || message.role === "system") continue;
      if (message.metaHistorical || message.manualReviewRequired || !canProcessInboxMessage(business, message)) continue;
      // Appointment notices, reminders, and deterministic booking replies can
      // be derived from Google Calendar data. They never enter AI context.
      if (message.appointmentDerived) continue;
      if (!["text", "image", "video", "audio"].includes(message.messageType ?? "")) continue;
      if (message.role === "customer") {
        const text = sanitizeHistoryText(message.content);
        if (!text) continue;
        const prefix = message.messageType === "audio" ? "[Voice note] " : message.messageType === "image" ? "[Image] " : "";
        history.push({ role: "customer", content: `${prefix}${text}`.slice(0, 2_000) });
        continue;
      }
      // Owner rows written by the assistant carry the dispatch ledger ID.
      // Only accepted dispatches from this business/customer may enter the
      // model context. Unapproved commercial claims are still kept out; an
      // authorized catalogue quote enters with its amount masked so the model
      // remembers the quote without being nudged to repeat a naira figure.
      if (message.assistantDispatchId) {
        const dispatch = await ctx.db.get(message.assistantDispatchId);
        if (!dispatch || dispatch.businessId !== business._id || dispatch.customerId !== current.customerId || dispatch.state !== "accepted") continue;
        if (dispatch.appointmentDerived) continue;
        if ((dispatch.kind ?? "assistant_reply") === "seller_reply") continue;
        if (message.messageType === "image" || message.messageType === "video") {
          const item = dispatch.catalogMediaItemId ? await ctx.db.get(dispatch.catalogMediaItemId) : null;
          const itemName = item && item.businessId === business._id ? sanitizeHistoryText(item.name).slice(0, 80) || undefined : undefined;
          history.push({ role: "owner", content: mediaHistoryNote(message.messageType, itemName) });
          continue;
        }
        if (message.messageType !== "text") continue;
        // Holding replies ("I'll pass this to the team") are only a bridge while
        // the owner answers. Keeping them in model history primes the model to
        // repeat handoff phrasing, so they never enter context. Catalogue
        // replies are deterministic and carry `catalogContextItemId`, so their
        // legitimate "the team will confirm" wording stays available.
        if (!dispatch.catalogContextItemId && looksLikeHandoffReply(dispatch.content)) continue;
        if (await catalogQuoteApproved(ctx, business, dispatch.catalogItemId, dispatch.content)) {
          history.push({ role: "owner", content: maskApprovedCatalogueAmount(dispatch.content) });
          continue;
        }
        if (requiresCommercialReview(dispatch.content)) continue;
        const text = sanitizeHistoryText(dispatch.content);
        if (text) history.push({ role: "owner", content: text });
        continue;
      }
      if (message.messageType !== "text" || requiresCommercialReview(message.content)) continue;
      const text = sanitizeHistoryText(message.content);
      if (text) history.push({ role: "owner", content: text });
    }
    return history.reverse();
  },
});

/**
 * The catalogue may quote exactly one saved price without owner review. Every
 * other commercial-looking phrase in the reply still has to pass the normal
 * gate, so this cannot be used as a general bypass.
 */
async function catalogQuoteApproved(
  ctx: MutationCtx | QueryCtx,
  business: Doc<"businesses"> | null,
  itemId: Id<"catalogItems"> | undefined,
  content: string,
): Promise<boolean> {
  if (!itemId || !business || business.aiNeverQuotePrice === true) return false;
  const item = await ctx.db.get(itemId);
  if (!item || item.businessId !== business._id || !item.isActive || item.quoteMode !== "auto") return false;
  if (item.priceKobo === undefined || item.availability === "out_of_stock") return false;
  const amount = formatNaira(item.priceKobo);
  if (!content.includes(amount)) return false;
  return !requiresCommercialReview(content.replaceAll(amount, ""));
}

export type DispatchMedia = { publicId: string; url: string; resourceType: "image" | "video" };
const dispatchMediaValidator = v.array(v.object({ publicId: v.string(), url: v.string(), resourceType: v.union(v.literal("image"), v.literal("video")) }));

async function catalogMediaForSend(
  ctx: MutationCtx | QueryCtx,
  business: Doc<"businesses"> | null,
  itemId: Id<"catalogItems"> | undefined,
): Promise<DispatchMedia[]> {
  if (!itemId || !business) return [];
  const item = await ctx.db.get(itemId);
  if (!item || item.businessId !== business._id || !item.isActive || item.availability === "out_of_stock") return [];
  const prefix = `businesses/${business._id}/`;
  const media = item.media
    .filter((asset) => asset.publicId.startsWith(prefix) && /^https:\/\/res\.cloudinary\.com\//.test(asset.url) && (asset.resourceType === "image" || asset.resourceType === "video"))
    .map((asset) => ({ publicId: asset.publicId, url: asset.url, resourceType: asset.resourceType }));
  return media;
}

export const reserve = internalMutation({
  args: {
    interactionId: v.id("interactions"),
    content: v.string(),
    qualificationQuestionField: v.optional(v.union(v.literal("need"), v.literal("budget"), v.literal("location"), v.literal("timeline"), v.literal("readiness"))),
    catalogItemId: v.optional(v.id("catalogItems")),
    catalogMediaItemId: v.optional(v.id("catalogItems")),
    catalogContextItemId: v.optional(v.id("catalogItems")),
    appointmentDerived: v.optional(v.boolean()),
    appointmentId: v.optional(v.id("appointments")),
    aiProvider: v.optional(v.string()),
    aiModel: v.optional(v.string()),
    aiFallbackUsed: v.optional(v.boolean()),
    aiLatencyMs: v.optional(v.number()),
  },
  returns: v.union(v.null(), v.id("assistantDispatches")),
  handler: async (ctx, args) => {
    const content = normalizeAssistantReply(args.content);
    if (content.length < 2 || content.length > 1_000) return null;
    const interaction = await ctx.db.get(args.interactionId);
    if (!interaction) return null;
    const business = await ctx.db.get(interaction.businessId);
    const catalogApproved = await catalogQuoteApproved(ctx, business, args.catalogItemId, content);
    if (!catalogApproved && requiresCommercialReview(content)) return null;
    const catalogMedia = args.catalogMediaItemId ? await catalogMediaForSend(ctx, business, args.catalogMediaItemId) : [];
    if (args.catalogMediaItemId && catalogMedia.length === 0) return null;
    let catalogContextItemId: Id<"catalogItems"> | undefined;
    if (args.catalogContextItemId) {
      const contextItem = await ctx.db.get(args.catalogContextItemId);
      if (contextItem && contextItem.businessId === interaction.businessId && contextItem.isActive) catalogContextItemId = contextItem._id;
    }
    if (interaction.role !== "customer" || interaction.manualReviewRequired || !["text", "audio", "image"].includes(interaction.messageType ?? "") || !interaction.sessionId) return null;
    if (interaction.messageType === "image" && (interaction.imageAnalysisState !== "completed" || !interaction.imageAnalysis?.trim())) return null;
    const existing = await ctx.db.query("assistantDispatches").withIndex("by_interaction", (builder) => builder.eq("interactionId", interaction._id)).take(20);
    if (existing.some((dispatch) => (dispatch.kind ?? "assistant_reply") === "assistant_reply")) return null;
    const customer = await ctx.db.get(interaction.customerId);
    const session = await ctx.db.get(interaction.sessionId);
    const existingConversation = interaction.conversationId ? await ctx.db.get(interaction.conversationId) : null;
    if (!canProcessInboxMessage(business, interaction, existingConversation) || !customer || customer.businessId !== interaction.businessId || !session || session.businessId !== business._id || session.state !== "connected" || !session.providerInstanceId || (business.killSwitch ?? true)) return null;
    if ((business.businessSystemPrompt?.trim().length ?? 0) < BUSINESS_SYSTEM_PROMPT_MIN_LENGTH) return null;
    const isGroup = interaction.isGroup ?? customer.isGroup ?? false;
    if (isGroup) {
      if (!(business.groupAutoReplyEnabled ?? false)) return null;
      const group = await ctx.db.query("managedGroups").withIndex("by_business_group", (builder) => builder.eq("businessId", business._id).eq("groupJid", customer.phone)).unique();
      if (!group || !groupMayAutoReply(group, interaction)) return null;
    } else if (!(business.customerAutoReplyEnabled ?? false)) {
      return null;
    }
    let conversationId = interaction.conversationId ?? (await ctx.db.query("conversations").withIndex("by_customer", (builder) => builder.eq("customerId", interaction.customerId)).order("desc").first())?._id;
    if (!conversationId) {
      const identityKey = customer.identityKey ?? customer.phone;
      const linked = await ctx.db.query("conversations").withIndex("by_business_identity", (builder) => builder.eq("businessId", business._id).eq("identityKey", identityKey)).unique();
      conversationId = linked?._id ?? await ctx.db.insert("conversations", { businessId: business._id, customerId: customer._id, identityKey, revision: 1, lastEventAt: interaction.timestamp, lastInboundAt: interaction.timestamp, messageCount: 1 });
      await ctx.db.patch(interaction._id, { conversationId });
    }
    if (!conversationId || (session.provider === "meta" && !metaCanReply(session, interaction, await ctx.db.get(conversationId), customer.phone)) || !(await reserveAssistedConversation(ctx, { business, conversationId }))) return null;
    const now = Date.now();
    const since = now - 86_400_000;
    const daily = await ctx.db.query("assistantDispatches").withIndex("by_business_time", (builder) => builder.eq("businessId", business._id).gte("createdAt", since)).take(foundationPolicy().assistantDailySendCap);
    if (daily.length >= foundationPolicy().assistantDailySendCap) return null;
    // Every eligible inbound message gets an answer. A blanket per-target
    // cooldown used to drop any reply within 30 seconds of the previous one,
    // which silently discarded real follow-ups (for example a customer sending
    // the email address a few seconds after confirming a booking). Duplicate
    // deliveries cannot reach here twice: the provider event key deduplicates
    // ingestion, and the per-interaction check above allows one reply per
    // message.
    let appointmentId: Id<"appointments"> | undefined;
    if (args.appointmentDerived && args.appointmentId) {
      const appointment = await ctx.db.get(args.appointmentId);
      if (appointment?.businessId === business._id) appointmentId = appointment._id;
    }
    return await ctx.db.insert("assistantDispatches", {
      businessId: business._id,
      interactionId: interaction._id,
      customerId: customer._id,
      sessionId: session._id,
      target: customer.phone,
      isGroup,
      content,
      ...(session.provider === "meta" ? { metaGeneration: session.generation, metaCheckAt: now + metaDispatchDeadline } : {}),
      kind: "assistant_reply",
      qualificationQuestionField: args.qualificationQuestionField,
      ...(catalogApproved && args.catalogItemId ? { catalogItemId: args.catalogItemId } : {}),
      ...(catalogMedia.length > 0 && args.catalogMediaItemId ? { catalogMediaItemId: args.catalogMediaItemId } : {}),
      ...(catalogContextItemId ? { catalogContextItemId } : {}),
      ...(args.appointmentDerived ? { appointmentDerived: true, ...(appointmentId ? { appointmentId } : {}) } : {}),
      ...(args.aiProvider ? { aiProvider: args.aiProvider.slice(0, 40) } : {}),
      ...(args.aiModel ? { aiModel: args.aiModel.slice(0, 120) } : {}),
      ...(args.aiFallbackUsed !== undefined ? { aiFallbackUsed: args.aiFallbackUsed } : {}),
      ...(args.aiLatencyMs !== undefined ? { aiLatencyMs: Math.max(0, Math.round(args.aiLatencyMs)) } : {}),
      state: "reserved",
      attempts: 0,
      createdAt: now,
      updatedAt: now,
    });
  },
});

export const markSubmitting = internalMutation({
  args: { dispatchId: v.id("assistantDispatches") },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const dispatch = await ctx.db.get(args.dispatchId);
    if (!dispatch || dispatch.state !== "reserved") return false;
    await ctx.db.patch(dispatch._id, { state: "submitting", attempts: 1, updatedAt: Date.now(), ...(dispatch.metaGeneration !== undefined ? { metaCheckAt: Date.now() + metaDispatchDeadline } : {}) });
    return true;
  },
});

export const cancelBeforeSubmit = internalMutation({
  args: { dispatchId: v.id("assistantDispatches"), errorCode: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const dispatch = await ctx.db.get(args.dispatchId);
    if (!dispatch || dispatch.state !== "submitting") return null;
    const now = Date.now();
    await ctx.db.patch(dispatch._id, { state: "cancelled", errorCode: args.errorCode, updatedAt: now, metaCheckAt: undefined });
    if (dispatch.ownerRescueId) {
      const rescue = await ctx.db.get(dispatch.ownerRescueId);
      if (rescue?.state === "sending") await ctx.db.patch(rescue._id, { state: "open", deliveryError: "Pipelixr did not send this answer because authorization changed. Reply directly in WhatsApp.", updatedAt: now });
    }
    // A cancelled follow-up dispatch would otherwise leave its task stuck in
    // `dispatching`, which the automatic engine treats as already attempted.
    if (dispatch.kind === "follow_up" && dispatch.followUpTaskId) {
      await closeAutomaticDispatch(ctx, { taskId: dispatch.followUpTaskId, dispatchId: dispatch._id, sent: false, reason: args.errorCode });
    }
    return null;
  },
});

export const finish = internalMutation({
  args: {
    dispatchId: v.id("assistantDispatches"),
    state: v.union(v.literal("accepted"), v.literal("failed"), v.literal("unknown"), v.literal("cancelled")),
    providerMessageId: v.optional(v.string()),
    media: v.optional(v.array(v.object({
      providerMessageId: v.optional(v.string()),
      url: v.string(),
      resourceType: v.union(v.literal("image"), v.literal("video")),
    }))),
    errorCode: v.optional(v.string()),
    metaReconciled: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const dispatch = await ctx.db.get(args.dispatchId);
    if (!dispatch || (!["reserved", "submitting"].includes(dispatch.state) && !(args.metaReconciled && dispatch.metaGeneration !== undefined && dispatch.state === "unknown"))) return null;
    await ctx.db.patch(dispatch._id, { state: args.state, providerMessageId: args.providerMessageId, errorCode: args.errorCode, updatedAt: Date.now(), metaCheckAt: undefined });
    if (args.state === "accepted") await recordDuplicateDispatch(ctx, dispatch._id, args.providerMessageId);
    // The follow-up task is the seller-facing record of what happened, so it is
    // closed before the accepted branch's early returns below.
    if (dispatch.kind === "follow_up" && dispatch.followUpTaskId) {
      await closeAutomaticDispatch(ctx, {
        taskId: dispatch.followUpTaskId,
        dispatchId: dispatch._id,
        sent: args.state === "accepted",
        ...(args.state === "accepted" ? {} : { reason: args.errorCode ?? (args.state === "unknown" ? "DELIVERY_UNKNOWN" : "AUTO_SEND_FAILED") }),
      });
    }
    if (dispatch.ownerRescueId) {
      const rescue = await ctx.db.get(dispatch.ownerRescueId);
      if (rescue?.state === "sending" || (args.metaReconciled && rescue?.state === "delivery_unknown")) {
        const now = Date.now();
        if (args.state === "accepted") {
          await ctx.db.patch(rescue._id, { state: "answered", answeredAt: now, deliveryError: undefined, updatedAt: now });
          if (rescue.exceptionId) {
            const exception = await ctx.db.get(rescue.exceptionId);
            if (exception?.businessId === rescue.businessId) await ctx.db.patch(exception._id, { state: "open", approvedResolution: rescue.ownerAnswer, updatedAt: now });
          }
        } else if (args.state === "unknown") {
          await ctx.db.patch(rescue._id, { state: "delivery_unknown", deliveryError: "WhatsApp did not confirm whether this answer was delivered. Check the customer chat before sending anything again.", updatedAt: now });
        } else {
          await ctx.db.patch(rescue._id, { state: "open", deliveryError: "Pipelixr could not deliver this answer. Check the WhatsApp connection and try again.", updatedAt: now });
        }
      }
    }
    if (args.state === "accepted") {
      const now = Date.now();
      const sellerReply = dispatch.kind === "seller_reply";
      const inbound = await ctx.db.get(dispatch.interactionId);
      const allowAnalysis = inbound && canProcessInboxMessage(await ctx.db.get(dispatch.businessId), inbound);
      const customer = await ctx.db.get(dispatch.customerId);
      if (!customer || customer.deletedAt !== undefined) return null;
      const session = await ctx.db.get(dispatch.sessionId);
      // Meta echoes carry a provider message ID that maps 1:1 to a signed
      // webhook event key. Evolution Go echoes the outbound SendMessage with
      // `data.Info.ID`, which matches the ID returned by /send/text and
      // /send/media, so those mirrors are matched by provider message ID.
      const isMeta = session?.provider === "meta" || dispatch.metaGeneration !== undefined;
      const metaSession = isMeta && session?.provider === "meta" ? session : null;
      const metaEventKey = (providerMessageId: string | undefined) =>
        metaSession?.providerInstanceId && providerMessageId ? `meta:${metaSession.providerInstanceId}:${providerMessageId}` : undefined;
      const findMirrorByProviderId = async (providerMessageId: string | undefined) => {
        if (!providerMessageId || isMeta) return null;
        const matches = await ctx.db.query("interactions").withIndex("by_whatsapp_id", (builder) => builder.eq("whatsappMessageId", providerMessageId)).take(10);
        return matches.find((entry) => entry.businessId === dispatch.businessId && entry.customerId === dispatch.customerId && entry.role === "owner") ?? null;
      };
      const providerEventKey = metaEventKey(args.providerMessageId);
      // Evolution Go uses the caller-supplied text `id` as the outbound
      // message ID and echoes it back in data.Info.ID. /send/text sends the
      // inbound interaction ID as that `id`, so the echo always carries it,
      // even if a provider build reports a different response field.
      const textProviderMessageId = isMeta ? args.providerMessageId : dispatch.interactionId;
      const textMirrorCandidates = isMeta
        ? []
        : [...new Set([textProviderMessageId, args.providerMessageId].filter((value): value is string => Boolean(value)))];
      const mirror = providerEventKey
        ? await ctx.db.query("interactions").withIndex("by_business_event", (builder) => builder.eq("businessId", dispatch.businessId).eq("providerEventKey", providerEventKey)).unique()
        : await (async () => {
          for (const candidate of textMirrorCandidates) {
            const found = await findMirrorByProviderId(candidate);
            if (found) return found;
          }
          return null;
        })();
      const insertedMedia: Array<Id<"interactions">> = [];
      const appointmentMarker = dispatch.appointmentDerived
        ? { appointmentDerived: true as const, ...(dispatch.appointmentId ? { appointmentId: dispatch.appointmentId } : {}) }
        : {};
      const insertMediaMirrors = async (baseTimestamp: number) => {
        for (const [index, asset] of (args.media ?? []).entries()) {
          if (!/^https:\/\/res\.cloudinary\.com\//.test(asset.url)) continue;
          const mediaEventKey = metaEventKey(asset.providerMessageId);
          const existingMedia = mediaEventKey
            ? await ctx.db.query("interactions").withIndex("by_business_event", (builder) => builder.eq("businessId", dispatch.businessId).eq("providerEventKey", mediaEventKey)).unique()
            : await findMirrorByProviderId(asset.providerMessageId);
          if (existingMedia) {
            if (existingMedia.customerId === dispatch.customerId && existingMedia.role === "owner") {
              await ctx.db.patch(existingMedia._id, {
                assistantDispatchId: dispatch._id,
                ...appointmentMarker,
                ...(existingMedia.mediaUrl ? {} : { mediaUrl: asset.url }),
                ...(existingMedia.manualReviewRequired ? { manualReviewRequired: false } : {}),
              });
            }
            continue;
          }
          const mediaInteractionId = await ctx.db.insert("interactions", {
            businessId: dispatch.businessId,
            customerId: dispatch.customerId,
            ...(inbound?.conversationId ? { conversationId: inbound.conversationId } : {}),
            sessionId: dispatch.sessionId,
            role: "owner",
            content: "",
            timestamp: baseTimestamp + index + 1,
            receivedAt: now,
            aiProcessingEpoch: inbound?.aiProcessingEpoch ?? null,
            isGroup: dispatch.isGroup,
            messageType: asset.resourceType,
            mediaUrl: asset.url,
            aiProcessedAt: now,
            assistantDispatchId: dispatch._id,
            manualReviewRequired: false,
            ...appointmentMarker,
            ...(mediaEventKey ? { providerEventKey: mediaEventKey } : {}),
            ...(asset.providerMessageId ? { whatsappMessageId: asset.providerMessageId } : {}),
            expiresAt: now + foundationPolicy().messageRetentionDays * 86_400_000,
          });
          insertedMedia.push(mediaInteractionId);
        }
      };
      if (mirror) {
        if (mirror.customerId === dispatch.customerId && mirror.role === "owner") await ctx.db.patch(mirror._id, { assistantDispatchId: dispatch._id, ...appointmentMarker });
        if (args.media?.length && inbound?.conversationId) {
          await insertMediaMirrors(now);
          const conversation = await ctx.db.get(inbound.conversationId);
          if (conversation && insertedMedia.length > 0) await ctx.db.patch(conversation._id, { revision: conversation.revision + insertedMedia.length, lastEventAt: Math.max(conversation.lastEventAt, now + insertedMedia.length), messageCount: conversation.messageCount + insertedMedia.length });
        }
        return null;
      }
      const interactionId = await ctx.db.insert("interactions", { businessId: dispatch.businessId, customerId: dispatch.customerId, ...(inbound?.conversationId ? { conversationId: inbound.conversationId } : {}), sessionId: dispatch.sessionId, role: "owner", content: dispatch.content, timestamp: now, receivedAt: now, aiProcessingEpoch: inbound?.aiProcessingEpoch ?? null, isGroup: dispatch.isGroup, messageType: "text", aiProcessedAt: now, assistantDispatchId: dispatch._id, ...appointmentMarker, ...(providerEventKey ? { providerEventKey } : {}), ...(args.providerMessageId ? { whatsappMessageId: args.providerMessageId } : {}), ...(!isMeta && !args.providerMessageId && textProviderMessageId ? { whatsappMessageId: textProviderMessageId } : {}), expiresAt: now + foundationPolicy().messageRetentionDays * 86_400_000 });
      if (args.media?.length) await insertMediaMirrors(now);
      // Appointment notices and reminders are derived from Google Calendar
      // free/busy data. They must not count as seller responses, close missed
      // opportunities, or pair with a customer message in analytics.
      if (!dispatch.appointmentDerived && inbound?.conversationId) await recordResponseTime(ctx, { businessId: dispatch.businessId, conversationId: inbound.conversationId, responseInteractionId: interactionId, responseAt: now, source: sellerReply ? "owner" : "assistant" });
      if (customer) await ctx.db.patch(customer._id, { lastInteraction: Math.max(customer.lastInteraction, now + insertedMedia.length), ...(dispatch.appointmentDerived ? {} : { lastOutboundAt: now + insertedMedia.length }) });
      if (inbound?.conversationId) {
        const conversation = await ctx.db.get(inbound.conversationId);
        const added = 1 + insertedMedia.length;
        if (conversation) await ctx.db.patch(conversation._id, { revision: conversation.revision + added, lastEventAt: Math.max(conversation.lastEventAt, now + insertedMedia.length), ...(dispatch.appointmentDerived ? {} : { lastOwnerAt: Math.max(conversation.lastOwnerAt ?? 0, now + insertedMedia.length) }), messageCount: conversation.messageCount + added });
        if (!dispatch.appointmentDerived && allowAnalysis && dispatch.qualificationQuestionField) await ctx.scheduler.runAfter(0, internal.leadQualification.recordQuestionAsked, { conversationId: inbound.conversationId, interactionId: inbound._id, field: dispatch.qualificationQuestionField, askedAt: now });
      }
      // Deterministic appointment replies are never analysed as conversation
      // intelligence and do not create an AI activity entry or close seller
      // response evidence.
      if (dispatch.appointmentDerived) return null;
      const missed = await ctx.db.query("missedRevenueOpportunities").withIndex("by_interaction", (builder) => builder.eq("interactionId", dispatch.interactionId)).unique();
      if (missed && missed.state !== "answered") {
        if (missed.scheduledId) { const scheduled = await ctx.db.system.get(missed.scheduledId); if (scheduled?.state.kind === "pending") await ctx.scheduler.cancel(missed.scheduledId); }
        await ctx.db.patch(missed._id, { state: "answered", answeredAt: now });
      }
      const opportunity = await ctx.db.query("communityOpportunities").withIndex("by_interaction", (builder) => builder.eq("interactionId", dispatch.interactionId)).unique();
      if (opportunity && opportunity.state === "open") await ctx.db.patch(opportunity._id, { state: "in_progress", updatedAt: now });
      if (sellerReply) return null;
      if (allowAnalysis && !dispatch.isGroup) await ctx.scheduler.runAfter(0, internal.commerceIntelligence.captureFromInteraction, { interactionId });
      const loggedModel = dispatch.aiModel?.trim() || process.env.GROQ_LLM_MODEL?.trim() || "configured-model";
      const loggedDetails = dispatch.aiProvider
        ? JSON.stringify({
            provider: dispatch.aiProvider,
            model: loggedModel,
            fallbackUsed: dispatch.aiFallbackUsed === true,
            ...(dispatch.aiLatencyMs !== undefined ? { latencyMs: dispatch.aiLatencyMs } : {}),
          })
        : undefined;
      await ctx.db.insert("aiActivityLog", {
        businessId: dispatch.businessId,
        type: "smart_reply",
        interactionId,
        customerId: dispatch.customerId,
        summary: dispatch.kind === "owner_rescue" ? "Sent the business owner's approved answer to a customer" : dispatch.kind === "follow_up" ? "Sent an automatic follow-up to a customer who had gone quiet" : dispatch.isGroup ? "Replied in an authorized WhatsApp group" : "Replied to a customer on WhatsApp",
        model: loggedModel,
        ...(loggedDetails ? { details: loggedDetails } : {}),
        timestamp: now,
      });
    }
    return null;
  },
});

export const applyMetaStatus = internalMutation({
  args: { sessionId: v.id("whatsappSessions"), generation: v.number(), messageId: v.string(), status: v.union(v.literal("sent"), v.literal("delivered"), v.literal("read"), v.literal("failed")), at: v.number(), dispatchRef: v.string(), errorCode: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const session = await ctx.db.get(args.sessionId);
    if (session?.provider !== "meta" || session.generation !== args.generation || session.state !== "connected") return null;
    const callbackId = ctx.db.normalizeId("assistantDispatches", args.dispatchRef);
    const dispatch = callbackId ? await ctx.db.get(callbackId) : await ctx.db.query("assistantDispatches").withIndex("by_business_provider_message", (builder) => builder.eq("businessId", session.businessId).eq("providerMessageId", args.messageId)).first();
    if (!dispatch) {
      // Appointment notices and reminders use their own provider reference
      // (`notice:<appointmentId>:...` / `reminder:<reminderId>:...`) rather
      // than an assistant dispatch row. Record delivery failures against the
      // appointment or reminder so the owner sees them in the agenda.
      const reference = /^(notice|reminder):([^:]+):/.exec(args.dispatchRef);
      if (!reference || args.status !== "failed") return null;
      const errorCode = `META_DELIVERY_FAILED${args.errorCode !== undefined ? `_${args.errorCode}` : ""}`;
      if (reference[1] === "notice") {
        const appointmentId = ctx.db.normalizeId("appointments", reference[2]);
        const appointment = appointmentId ? await ctx.db.get(appointmentId) : null;
        if (appointment && appointment.businessId === session.businessId) await ctx.db.patch(appointment._id, { lastNoticeError: errorCode, updatedAt: Date.now() });
      } else {
        const reminderId = ctx.db.normalizeId("appointmentReminders", reference[2]);
        const reminder = reminderId ? await ctx.db.get(reminderId) : null;
        if (reminder && reminder.businessId === session.businessId) await ctx.db.patch(reminder._id, { state: "failed", errorCode, updatedAt: Date.now() });
      }
      return null;
    }
    if (dispatch.businessId !== session.businessId || dispatch.sessionId !== session._id || dispatch.metaGeneration !== session.generation || !["submitting", "unknown", "accepted"].includes(dispatch.state) || (dispatch.providerMessageId && dispatch.providerMessageId !== args.messageId)) return null;
    if (args.at < Math.floor(dispatch.createdAt / 1000) * 1000) return null;
    const rank = { sent: 1, failed: 2, delivered: 3, read: 4 };
    if (dispatch.metaDeliveryState && rank[dispatch.metaDeliveryState] >= rank[args.status]) return null;
    const errorCode = args.status === "failed" ? `META_DELIVERY_FAILED${args.errorCode !== undefined ? `_${args.errorCode}` : ""}` : undefined;
    if (dispatch.state !== "accepted") {
      await ctx.runMutation(internal.assistantReply.finish, { dispatchId: dispatch._id, state: args.status === "failed" ? "failed" : "accepted", providerMessageId: args.messageId, errorCode, metaReconciled: true });
    }
    await ctx.db.patch(dispatch._id, { metaDeliveryState: args.status, metaDeliveryAt: args.at, errorCode });
    if (dispatch.state === "accepted" && dispatch.ownerRescueId) {
      const rescue = await ctx.db.get(dispatch.ownerRescueId);
      if (args.status === "failed" && rescue?.state === "answered") await ctx.db.patch(rescue._id, { state: "delivery_unknown", deliveryError: "Meta reported a delivery failure. Check the chat in WhatsApp before replying again.", updatedAt: Date.now() });
      else if ((args.status === "delivered" || args.status === "read") && rescue?.state === "delivery_unknown") await ctx.db.patch(rescue._id, { state: "answered", deliveryError: undefined, updatedAt: Date.now() });
    }
    return null;
  },
});

type AssistantContext = {
  knowledge: Array<{ title: string; kind: string; content: string; confidence: number; verifiedAt: number | null }>;
  memories: Array<{ key: string; value: string; state: string; confidence: number }>;
};

const reviewReply = "Thanks for your message. I’ll pass this to the team to review.";

const requiresCommercialReview = containsCommercialClaim;

function intelligencePrompt(context: AssistantContext): string {
  const knowledge = context.knowledge.filter((item) => !requiresCommercialReview(`${item.title} ${item.content}`)).map((item) => `- [${item.kind}] ${item.title}: ${item.content}`).join("\n") || "- No separately approved business facts are available.";
  const memories = context.memories.filter((item) => !requiresCommercialReview(item.value)).map((item) => `- ${item.key}: ${item.value}`).join("\n") || "- No verified customer preferences.";
  return `Approved business knowledge, use only when relevant:\n${knowledge}\n\nVerified customer preferences, never mention that memory is stored:\n${memories}`;
}

function hasKnowledgeConflict(context: AssistantContext): boolean {
  const values = new Map<string, string>();
  for (const item of context.knowledge) {
    const key = `${item.kind}:${item.title.trim().toLowerCase()}`;
    const value = item.content.trim().toLowerCase();
    const existing = values.get(key);
    if (existing && existing !== value) return true;
    values.set(key, value);
  }
  return false;
}

function generatedNeedsOwner(reply: string, inbound: string): boolean {
  if (!/[?]|\b(price|stock|available|availability|delivery|refund|return|warranty|discount|payment|account)\b/i.test(inbound)) return false;
  return /\b(i|we)(?:'ll| will)?\s+(?:check|confirm|verify|get back)|\b(?:owner|team|human)\s+will\s+(?:check|confirm)|\blet me (?:check|confirm|verify)\b/i.test(reply);
}

function replyAsksQualificationField(reply: string, field: "need" | "budget" | "location" | "timeline" | "readiness"): boolean {
  if (!reply.includes("?")) return false;
  const patterns = {
    need: /\b(what|which|wetin|tell me).{0,45}\b(need|want|looking for|service|product|help with)\b/i,
    budget: /\b(budget|price range|how much.{0,20}(spend|pay)|amount.{0,20}(spend|pay))\b/i,
    location: /\b(where|which location|what location|location|area|state|city|deliver to|send to)\b/i,
    timeline: /\b(when|what date|which date|how soon|timeline|need it|delivery date)\b/i,
    readiness: /\b(ready|go ahead|proceed|place.{0,15}order|book now|confirm now)\b/i,
  } satisfies Record<typeof field, RegExp>;
  return patterns[field].test(reply);
}

function latestCustomerTurn(customerName: string, inboundContent: string, isVoiceNote: boolean): string {
  const note = isVoiceNote ? " (voice-note transcript, which may contain recognition errors. Answer the likely intent, or ask one short clarifying question if it is too unclear.)" : "";
  return `${customerName} just sent: ${inboundContent}${note}\nReturn only the WhatsApp reply.`;
}

type GeneratedReply = {
  text: string;
  provider?: string;
  model?: string;
  fallbackUsed?: boolean;
  latencyMs?: number;
};

async function generateRoutedReply(
  ctx: ActionCtx,
  systemPrompt: string,
  customerName: string,
  inboundContent: string,
  history: Array<{ role: "customer" | "owner" | "system"; content: string }>,
  isVoiceNote: boolean,
  authorize: () => Promise<boolean>,
): Promise<GeneratedReply> {
  const result = await runChatCompletion(ctx, {
    workload: "reply",
    temperature: 0.35,
    maxTokens: 1_024,
    reasoningEffort: "low",
    timeoutMs: 10_000,
    rejectTruncated: true,
    authorize,
    messages: [
      { role: "system", content: systemPrompt },
      ...history.map((message) => ({ role: message.role === "owner" ? "assistant" as const : message.role === "customer" ? "user" as const : "system" as const, content: message.content })),
      { role: "user", content: latestCustomerTurn(customerName, inboundContent, isVoiceNote) },
    ],
    validate: (raw) => {
      const normalized = normalizeAssistantReply(raw);
      if (normalized.length < 2 || normalized.length > 1_000) {
        throw new AiRouterError({ code: "AI_GENERATION_EMPTY", kind: "transient" });
      }
    },
  });
  return {
    text: normalizeAssistantReply(result.text),
    provider: result.provider,
    model: result.model,
    fallbackUsed: result.fallbackUsed,
    latencyMs: result.latencyMs,
  };
}

async function generateAgentReply(ctx: ActionCtx, args: {
  systemPrompt: string;
  customerName: string;
  inboundContent: string;
  inboundIsVoiceNote: boolean;
  interactionId: Id<"interactions">;
  history: Array<{ role: "customer" | "owner" | "system"; content: string }>;
  businessId: Id<"businesses">;
  customerId: Id<"customers">;
  conversationId: Id<"conversations"> | null;
  agentThreadId: string | null;
}, authorize: () => Promise<boolean>): Promise<string> {
  const model = process.env.CONVEX_AI_GATEWAY_MODEL?.trim();
  if (!model) throw new Error("AI_GATEWAY_NOT_CONFIGURED");
  const agent = new Agent(components.agent, {
    name: "pipelixr-whatsapp-assistant",
    languageModel: wrapLanguageModel({
      model: convexGateway(model, { zdr: true }),
      middleware: {
        specificationVersion: "v4",
        wrapGenerate: async ({ doGenerate }) => {
          if (!(await authorize())) throw new Error("AI_ASSISTANT_PAUSED");
          return doGenerate();
        },
      },
    }),
  });
  const userId = `business:${args.businessId}:customer:${args.customerId}`;
  let threadId = args.agentThreadId;
  if (!threadId && args.conversationId) {
    const created = await agent.createThread(ctx, { userId, title: "WhatsApp conversation" });
    const attached = await ctx.runMutation(internal.assistantReply.attachAgentThread, { conversationId: args.conversationId, interactionId: args.interactionId, threadId: created.threadId });
    if (!attached.attached) {
      await agent.deleteThreadAsync(ctx, { threadId: created.threadId });
      if (attached.threadId === created.threadId) throw new Error("AI_ASSISTANT_PAUSED");
    }
    threadId = attached.threadId;
  }
  if (!threadId) throw new Error("AI_THREAD_NOT_AVAILABLE");
  if (!(await authorize())) throw new Error("AI_ASSISTANT_PAUSED");
  const result = await agent.generateText(ctx, { threadId, userId }, {
    system: args.systemPrompt,
    messages: [
      ...args.history.map((message) => ({ role: message.role === "owner" ? "assistant" as const : message.role === "customer" ? "user" as const : "system" as const, content: message.content })),
      { role: "user", content: latestCustomerTurn(args.customerName, args.inboundContent, args.inboundIsVoiceNote) },
    ],
    temperature: 0.35,
    maxOutputTokens: 1_024,
    maxRetries: 0,
  }, {
    contextOptions: { recentMessages: 0 },
    storageOptions: { saveMessages: "none" },
  });
  const reply = normalizeAssistantReply(result.text);
  if (reply.length < 2 || reply.length > 1_000) throw new Error("AI_GENERATION_FAILED");
  return reply;
}

export const ownerRescueCandidate = internalQuery({
  args: { rescueId: v.id("ownerRescueRequests") },
  returns: v.union(v.null(), v.object({
    rescueId: v.id("ownerRescueRequests"), businessId: v.id("businesses"), customerId: v.id("customers"), conversationId: v.id("conversations"), interactionId: v.id("interactions"),
  })),
  handler: async (ctx, args) => {
    const rescue = await ctx.db.get(args.rescueId);
    if (!rescue || rescue.state !== "sending" || !rescue.ownerAnswer?.trim() || rescue.expiresAt <= Date.now()) return null;
    const [business, customer, conversation, interaction] = await Promise.all([ctx.db.get(rescue.businessId), ctx.db.get(rescue.customerId), ctx.db.get(rescue.conversationId), ctx.db.get(rescue.interactionId)]);
    if (!interaction || !canProcessInboxMessage(business, interaction, conversation) || (business.killSwitch ?? true) || !(business.customerAutoReplyEnabled ?? false)) return null;
    const access = await billingAccess(ctx, business);
    if (!access.aiAvailable || !access.automation) return null;
    const systemPrompt = business.businessSystemPrompt?.trim() ?? "";
    if (systemPrompt.length < BUSINESS_SYSTEM_PROMPT_MIN_LENGTH || !customer || customer.businessId !== business._id || customer.isGroup || customer.deletedAt !== undefined) return null;
    if (!conversation || conversation.businessId !== business._id || conversation.customerId !== customer._id || interaction.businessId !== business._id || interaction.customerId !== customer._id || interaction.conversationId !== conversation._id || interaction.role !== "customer") return null;
    return { rescueId: rescue._id, businessId: business._id, customerId: customer._id, conversationId: conversation._id, interactionId: interaction._id };
  },
});

export const releaseOwnerRescue = internalMutation({
  args: { rescueId: v.id("ownerRescueRequests"), message: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const rescue = await ctx.db.get(args.rescueId);
    if (rescue?.state === "sending") await ctx.db.patch(rescue._id, { state: "open", deliveryError: args.message.slice(0, 500), updatedAt: Date.now() });
    return null;
  },
});

export const reserveOwnerRescue = internalMutation({
  args: { rescueId: v.id("ownerRescueRequests") },
  returns: v.union(v.null(), v.id("assistantDispatches")),
  handler: async (ctx, args) => {
    const rescue = await ctx.db.get(args.rescueId);
    if (!rescue || rescue.state !== "sending" || !rescue.ownerAnswer?.trim() || rescue.expiresAt <= Date.now()) return null;
    const content = rescue.ownerAnswer;
    if (content.length < 2 || content.length > 1_000) return null;
    const [business, customer, interaction] = await Promise.all([ctx.db.get(rescue.businessId), ctx.db.get(rescue.customerId), ctx.db.get(rescue.interactionId)]);
    const ownerRescueConversation = interaction?.conversationId ? await ctx.db.get(interaction.conversationId) : null;
    if (!interaction || !canProcessInboxMessage(business, interaction, ownerRescueConversation) || (business.killSwitch ?? true) || !(business.customerAutoReplyEnabled ?? false) || (business.businessSystemPrompt?.trim().length ?? 0) < BUSINESS_SYSTEM_PROMPT_MIN_LENGTH) return null;
    const access = await billingAccess(ctx, business);
    if (!access.aiAvailable || !access.automation) return null;
    if (!customer || customer.businessId !== business._id || customer.isGroup || customer.deletedAt !== undefined || interaction.businessId !== business._id || interaction.customerId !== customer._id || interaction.role !== "customer" || !interaction.sessionId) return null;
    const session = await ctx.db.get(interaction.sessionId);
    if (!session || session.businessId !== business._id || session.state !== "connected" || !session.providerInstanceId) return null;
    let conversationId = interaction.conversationId ?? (await ctx.db.query("conversations").withIndex("by_customer", (builder) => builder.eq("customerId", interaction.customerId)).order("desc").first())?._id;
    if (!conversationId) {
      const identityKey = customer.identityKey ?? customer.phone;
      const linked = await ctx.db.query("conversations").withIndex("by_business_identity", (builder) => builder.eq("businessId", business._id).eq("identityKey", identityKey)).unique();
      conversationId = linked?._id ?? await ctx.db.insert("conversations", { businessId: business._id, customerId: customer._id, identityKey, revision: 1, lastEventAt: interaction.timestamp, lastInboundAt: interaction.timestamp, messageCount: 1 });
      await ctx.db.patch(interaction._id, { conversationId });
    }
    if (!conversationId || (session.provider === "meta" && !metaCanReply(session, interaction, await ctx.db.get(conversationId), customer.phone, "owner_rescue")) || !(await reserveAssistedConversation(ctx, { business, conversationId }))) return null;
    const previous = await ctx.db.query("assistantDispatches").withIndex("by_owner_rescue", (builder) => builder.eq("ownerRescueId", rescue._id)).order("desc").take(10);
    if (previous.some((dispatch) => ["reserved", "submitting", "accepted", "unknown"].includes(dispatch.state))) return null;
    const since = Date.now() - 86_400_000;
    const daily = await ctx.db.query("assistantDispatches").withIndex("by_business_time", (builder) => builder.eq("businessId", business._id).gte("createdAt", since)).take(foundationPolicy().assistantDailySendCap);
    if (daily.length >= foundationPolicy().assistantDailySendCap) return null;
    const now = Date.now();
    return await ctx.db.insert("assistantDispatches", { businessId: business._id, interactionId: interaction._id, customerId: customer._id, sessionId: session._id, target: customer.phone, isGroup: false, content, kind: "owner_rescue", ownerRescueId: rescue._id, state: "reserved", attempts: 0, createdAt: now, updatedAt: now, ...(session.provider === "meta" ? { metaGeneration: session.generation, metaCheckAt: now + metaDispatchDeadline } : {}) });
  },
});

export const prepareOwnerRescue = internalAction({
  args: { rescueId: v.id("ownerRescueRequests") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const current = await ctx.runQuery(internal.assistantReply.ownerRescueCandidate, args);
    if (!current) {
      await ctx.runMutation(internal.assistantReply.releaseOwnerRescue, { rescueId: args.rescueId, message: "Pipelixr did not send this answer because your plan allowance, WhatsApp connection, or customer-reply authorization is not ready. Reply directly in WhatsApp." });
      return null;
    }
    try {
      const dispatchId = await ctx.runMutation(internal.assistantReply.reserveOwnerRescue, { rescueId: current.rescueId });
      if (!dispatchId) {
        await ctx.runMutation(internal.assistantReply.releaseOwnerRescue, { rescueId: current.rescueId, message: "Pipelixr could not prepare this answer for delivery. Check the WhatsApp connection and try again." });
        return null;
      }
      await ctx.scheduler.runAfter(0, internal.assistantReply.submit, { dispatchId });
    } catch (error) {
      console.error("owner_rescue_prepare_failed", error instanceof Error ? error.message : "UNKNOWN");
      await ctx.runMutation(internal.assistantReply.releaseOwnerRescue, { rescueId: current.rescueId, message: "Pipelixr could not prepare this answer right now. Please try again." });
    }
    return null;
  },
});

function maxReplyRetries(): number {
  const configured = Number(process.env.AI_REPLY_MAX_RETRIES ?? 2);
  if (!Number.isInteger(configured) || configured < 0) return 2;
  return Math.min(4, configured);
}

export const prepareForInteraction = internalAction({
  args: { interactionId: v.id("interactions"), retryAttempt: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const retryAttempt = Math.max(0, Math.floor(args.retryAttempt ?? 0));
    const current = await ctx.runQuery(internal.assistantReply.candidateForInteraction, { interactionId: args.interactionId });
    if (!current) return null;
    try {
      const authorize = async () => !!(await ctx.runQuery(internal.assistantReply.candidateForInteraction, { interactionId: args.interactionId }));
      const gate = await ctx.runQuery(internal.commerceIntelligence.gateForAssistant, { interactionId: current.interactionId });
      if (gate) {
        const dispatchId = await ctx.runMutation(internal.assistantReply.reserve, { interactionId: current.interactionId, content: reviewReply });
        if (dispatchId) await ctx.scheduler.runAfter(0, internal.assistantReply.submit, { dispatchId });
        return null;
      }
      // Watch direct conversations that are not manually overridden. If a chat
      // clearly looks personal (family, friends, household, casual banter),
      // pause AI for this thread automatically instead of replying.
      if (!current.isGroup && current.conversationId && !current.aiManualOverride && !current.hasCustomerHistory) {
        const heuristic = evaluateConversationRelevanceHeuristics(current.inboundContent);
        if (heuristic?.kind === "personal") {
          const paused = await ctx.runMutation(internal.foundation.autoPauseNonBusinessConversation, {
            conversationId: current.conversationId,
            interactionId: current.interactionId,
            reason: heuristic.reason,
          });
          if (paused) return null;
        } else if (heuristic === null && resolveChatChain("qualification").length > 0) {
          try {
            const relevanceHistory = await ctx.runQuery(internal.assistantReply.recentConversation, { interactionId: args.interactionId });
            const relevanceResult = await runChatCompletion(ctx, {
              workload: "qualification",
              temperature: 0.1,
              maxTokens: 600,
              reasoningEffort: "low",
              timeoutMs: 8_000,
              rejectTruncated: true,
              authorize,
              messages: buildRelevanceClassificationMessages({
                businessName: current.businessName,
                ...(current.businessIndustry ? { industry: current.businessIndustry } : {}),
                systemPrompt: current.systemPrompt,
                history: relevanceHistory,
                latestMessage: current.inboundContent,
                isVoiceNote: current.inboundIsVoiceNote,
              }),
            });
            const parsed = parseRelevanceClassification(relevanceResult.text);
            if (parsed.shouldPause && parsed.decision.kind === "personal") {
              const paused = await ctx.runMutation(internal.foundation.autoPauseNonBusinessConversation, {
                conversationId: current.conversationId,
                interactionId: current.interactionId,
                reason: parsed.decision.reason,
              });
              if (paused) return null;
            }
          } catch (error) {
            if (error instanceof AiRouterError && error.code === "AI_ASSISTANT_PAUSED") return null;
            console.warn("conversation_relevance_check_failed", error instanceof Error ? error.message : "UNKNOWN");
          }
        }
      }
      // Catalogue turns are answered from the saved items. The deterministic
      // matcher runs before the commercial gate so an item the owner marked
      // "quote automatically" can state its exact saved price. Everything else
      // about prices, discounts, or payments still reaches the owner.
      if (!current.isGroup) {
        let catalogue: { handled: boolean; reply: string | null; catalogItemId: Id<"catalogItems"> | null; catalogMediaItemId: Id<"catalogItems"> | null; catalogContextItemId: Id<"catalogItems"> | null } | null = null;
        try {
          catalogue = await ctx.runAction(internal.catalog.handleAssistantTurn, { interactionId: current.interactionId });
        } catch (error) {
          console.error("catalog_turn_failed", error instanceof Error ? error.message : "UNKNOWN");
        }
        if (catalogue?.handled) {
          if (!catalogue.reply) return null;
          if (!(await authorize())) return null;
          const dispatchId = await ctx.runMutation(internal.assistantReply.reserve, {
            interactionId: current.interactionId,
            content: catalogue.reply,
            ...(catalogue.catalogItemId ? { catalogItemId: catalogue.catalogItemId } : {}),
            ...(catalogue.catalogMediaItemId ? { catalogMediaItemId: catalogue.catalogMediaItemId } : {}),
            ...(catalogue.catalogContextItemId ? { catalogContextItemId: catalogue.catalogContextItemId } : {}),
          });
          if (dispatchId) await ctx.scheduler.runAfter(0, internal.assistantReply.submit, { dispatchId });
          return null;
        }
      }
      if (requiresCommercialReview(current.inboundContent)) {
        if (current.isGroup) return null;
        await ctx.runMutation(internal.commerceIntelligence.createGenerationRescue, { interactionId: current.interactionId, reason: "high_risk", question: "What exact message should we send about this price, offer, or payment?", holdingReply: reviewReply });
        const dispatchId = await ctx.runMutation(internal.assistantReply.reserve, { interactionId: current.interactionId, content: reviewReply });
        if (dispatchId) await ctx.scheduler.runAfter(0, internal.assistantReply.submit, { dispatchId });
        return null;
      }
      // Appointment turns are answered only from the deterministic slot engine.
      // If the booking module cannot answer, the normal assistant continues; if
      // it books, the templated reply is sent through the same reserve/submit
      // path that enforces billing, consent, and the Meta service window.
      if (!current.isGroup) {
        let booking: { handled: boolean; reply: string | null; appointmentId: Id<"appointments"> | null } | null = null;
        try {
          booking = await ctx.runAction(internal.appointments.handleAssistantTurn, { interactionId: current.interactionId });
        } catch (error) {
          console.error("appointment_turn_failed", error instanceof Error ? error.message : "UNKNOWN");
        }
        if (booking?.handled) {
          if (!booking.reply) return null;
          if (!(await authorize())) return null;
          const dispatchId = await ctx.runMutation(internal.assistantReply.reserve, {
            interactionId: current.interactionId,
            content: booking.reply,
            appointmentDerived: true,
            ...(booking.appointmentId ? { appointmentId: booking.appointmentId } : {}),
          });
          if (dispatchId) await ctx.scheduler.runAfter(0, internal.assistantReply.submit, { dispatchId });
          return null;
        }
      }
      const acknowledgementTurn = isAcknowledgementTurn(current.inboundContent);
      // A short acknowledgement carries no new qualification facts. Skipping
      // the qualification call keeps its prompt from pushing a budget or
      // price question into a simple "okay" turn.
      const qualification = current.isGroup || acknowledgementTurn ? null : await ctx.runAction(internal.leadQualification.analyzeInteraction, { interactionId: current.interactionId });
      const history = await ctx.runQuery(internal.assistantReply.recentConversation, { interactionId: args.interactionId });
      const context = current.conversationId ? await ctx.runQuery(internal.commerceIntelligence.assistantContext, { businessId: current.businessId, customerId: current.customerId, conversationId: current.conversationId, now: Date.now() }) : { knowledge: [], memories: [] };
      if (!(await authorize())) return null;
      if (hasKnowledgeConflict(context)) {
        const content = await ctx.runMutation(internal.commerceIntelligence.createGenerationRescue, { interactionId: current.interactionId, reason: "conflicting_fact", question: "Which business fact is correct for this customer question?", holdingReply: "I am checking the correct details for you now. I will update you as soon as they are confirmed." });
        const dispatchId = await ctx.runMutation(internal.assistantReply.reserve, { interactionId: current.interactionId, content });
        if (dispatchId) await ctx.scheduler.runAfter(0, internal.assistantReply.submit, { dispatchId });
        return null;
      }
      const groundedSystemPrompt = `${current.systemPrompt}\n\nThe business system prompt above has priority for facts, tone, language, and wording. The WhatsApp channel rules below always apply, even when the business prompt suggests a different format.\n\n${intelligencePrompt(context)}${qualification ? `\n\n${qualification.prompt}` : ""}\n\n${CONVERSATION_STEERING_RULES}\n\n${WHATSAPP_CHANNEL_RULES}\n\n${CUSTOMER_SPEECH_STYLE_RULES}`;
      const generate = async (systemPrompt: string): Promise<GeneratedReply> => process.env.CONVEX_AI_GATEWAY_MODEL?.trim() && current.conversationId
        ? { text: await generateAgentReply(ctx, { ...current, systemPrompt, history }, authorize), provider: "convex_gateway", model: process.env.CONVEX_AI_GATEWAY_MODEL.trim(), fallbackUsed: false }
        : generateRoutedReply(ctx, systemPrompt, current.customerName, current.inboundContent, history, current.inboundIsVoiceNote, authorize);
      let generated = await generate(groundedSystemPrompt);
      let content = generated.text;
      if (!(await authorize())) return null;
      const needsSafeRewrite = (reply: string) => requiresCommercialReview(reply) || (acknowledgementTurn && looksLikeHandoffReply(reply));
      if (!current.isGroup && needsSafeRewrite(content)) {
        try {
          const rewritten = await generate(`${groundedSystemPrompt}\n\n${COMMERCIAL_SAFE_REWRITE_RULES}`);
          if (!(await authorize())) return null;
          generated = rewritten;
          content = rewritten.text;
        } catch (error) {
          console.error("assistant_reply_rewrite_failed", error instanceof Error ? error.message : "UNKNOWN");
        }
      }
      const needsReview = requiresCommercialReview(content);
      if (needsReview && current.isGroup) return null;
      if (!current.isGroup && (needsSafeRewrite(content) || (!acknowledgementTurn && generatedNeedsOwner(content, current.inboundContent)))) {
        if (acknowledgementTurn) {
          content = safeAcknowledgementReply(current.inboundContent);
        } else {
          await ctx.runMutation(internal.commerceIntelligence.createGenerationRescue, { interactionId: current.interactionId, reason: needsReview ? "high_risk" : "missing_fact", question: `What exact reply should we send about: ${current.inboundContent.slice(0, 220)}?`, holdingReply: reviewReply });
          content = reviewReply;
        }
      }
      const dispatchId = await ctx.runMutation(internal.assistantReply.reserve, {
        interactionId: current.interactionId,
        content,
        ...(!acknowledgementTurn && qualification?.questionField && replyAsksQualificationField(content, qualification.questionField) ? { qualificationQuestionField: qualification.questionField } : {}),
        ...(generated.provider ? { aiProvider: generated.provider } : {}),
        ...(generated.model ? { aiModel: generated.model } : {}),
        ...(generated.fallbackUsed !== undefined ? { aiFallbackUsed: generated.fallbackUsed } : {}),
        ...(generated.latencyMs !== undefined ? { aiLatencyMs: generated.latencyMs } : {}),
      });
      if (dispatchId) await ctx.scheduler.runAfter(0, internal.assistantReply.submit, { dispatchId });
    } catch (error) {
      const code = error instanceof Error ? error.message : "UNKNOWN";
      console.error("assistant_reply_prepare_failed", code);
      const retryable = error instanceof AiRouterError && isTransientRetryableKind(error.kind);
      if (!retryable || code === "AI_ASSISTANT_PAUSED") return null;
      // Durable retry with bounded exponential backoff + jitter for live P0 replies.
      // Never drop a customer message on transient provider saturation.
      if (retryAttempt < maxReplyRetries()) {
        const delayMs = backoffWithJitterMs({
          baseMs: 5_000,
          attempt: retryAttempt,
          maxMs: 45_000,
          retryAfterMs: error instanceof AiRouterError ? Math.min(error.retryAfterMs ?? 0, 45_000) || undefined : undefined,
        });
        console.warn("assistant_reply_retry_scheduled", JSON.stringify({ interactionId: args.interactionId, code, retryAttempt: retryAttempt + 1, delayMs }));
        await ctx.scheduler.runAfter(delayMs, internal.assistantReply.prepareForInteraction, { interactionId: args.interactionId, retryAttempt: retryAttempt + 1 });
        return null;
      }
      // Retries exhausted on a direct customer message: hand off cleanly to the
      // owner with a safe holding reply instead of silently ghosting the buyer.
      if (!current.isGroup && await ctx.runQuery(internal.assistantReply.candidateForInteraction, { interactionId: args.interactionId })) {
        try {
          await ctx.runMutation(internal.commerceIntelligence.createGenerationRescue, {
            interactionId: current.interactionId,
            reason: "other",
            question: `AI reply unavailable (${code}). Please answer: ${current.inboundContent.slice(0, 200)}`,
            holdingReply: reviewReply,
          });
          const dispatchId = await ctx.runMutation(internal.assistantReply.reserve, {
            interactionId: current.interactionId,
            content: reviewReply,
          });
          if (dispatchId) await ctx.scheduler.runAfter(0, internal.assistantReply.submit, { dispatchId });
        } catch (fallbackError) {
          console.error("assistant_reply_exhaustion_fallback_failed", fallbackError instanceof Error ? fallbackError.message : "UNKNOWN");
        }
      }
    }
    return null;
  },
});

export const submit = internalAction({
  args: { dispatchId: v.id("assistantDispatches") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const dispatch = await ctx.runMutation(internal.assistantReply.markSubmitting, args);
    if (!dispatch) return null;
    const record = await ctx.runQuery(internal.assistantReply.dispatchForSubmit, args);
    if (!record) {
      await ctx.runMutation(internal.assistantReply.cancelBeforeSubmit, { dispatchId: args.dispatchId, errorCode: "AUTHORIZATION_REVOKED_BEFORE_SUBMIT" });
      return null;
    }
    try {
      const token = await decryptSecret(record.tokenCiphertext, `business:${record.businessId}:session-token`);
      if (record.meta) {
        if (record.automated) await new Promise((resolve) => setTimeout(resolve, 2500));
        const current = await ctx.runQuery(internal.assistantReply.dispatchForSubmit, args);
        if (!current?.meta) {
          await ctx.runMutation(internal.assistantReply.cancelBeforeSubmit, { ...args, errorCode: "META_AUTHORIZATION_CHANGED" });
          return null;
        }
        const messageId = await sendMetaText({ token, phoneId: current.providerInstanceId, target: current.target, content: current.content, dispatchId: args.dispatchId });
        const sentMedia: Array<{ providerMessageId?: string; url: string; resourceType: "image" | "video" }> = [];
        let mediaError: string | undefined;
        for (const asset of current.media) {
          try {
            const mediaMessageId = await sendMetaMedia({ token, phoneId: current.providerInstanceId, target: current.target, dispatchId: args.dispatchId, media: asset });
            sentMedia.push({ providerMessageId: mediaMessageId, url: asset.url, resourceType: asset.resourceType });
          } catch (error) {
            mediaError = error instanceof Error ? error.message : "META_MEDIA_SEND_FAILED";
            console.error("catalog_media_send_failed", mediaError);
            if (error instanceof MetaError && error.code === "META_AUTH_EXPIRED" && record.binding) await ctx.runMutation(internal.metaConnections.healthResult, { ...record.binding, code: mediaError, stopSending: true });
            break;
          }
        }
        await ctx.runMutation(internal.assistantReply.finish, { ...args, state: "accepted", providerMessageId: messageId, ...(sentMedia.length ? { media: sentMedia } : {}), ...(mediaError ? { errorCode: `CATALOG_MEDIA_SEND_FAILED:${mediaError}`.slice(0, 120) } : {}) });
        return null;
      }
      if (!(await ctx.runQuery(internal.assistantReply.dispatchForSubmit, args))) {
        await ctx.runMutation(internal.assistantReply.cancelBeforeSubmit, { dispatchId: args.dispatchId, errorCode: "AUTHORIZATION_REVOKED_BEFORE_TYPING" });
        return null;
      }
      const delayMs = assistantReplyDelayMs(record.content.length, record.interactionId);
      try {
        // Evolution Go keeps the composing indicator alive for this bounded
        // delay and clears it before returning. Failure is non-fatal: the
        // assistant may still send, but consent is revalidated again below.
        await showAuthorizedAssistantTyping({ token, instanceId: record.providerInstanceId, target: record.target, delayMs });
      } catch (error) {
        console.error("assistant_typing_failed", error instanceof Error ? error.message : "UNKNOWN");
      }
      const revalidated = await ctx.runQuery(internal.assistantReply.dispatchForSubmit, args);
      if (!revalidated) {
        await ctx.runMutation(internal.assistantReply.cancelBeforeSubmit, { dispatchId: args.dispatchId, errorCode: "AUTHORIZATION_REVOKED_DURING_TYPING" });
        return null;
      }
      const currentToken = await decryptSecret(revalidated.tokenCiphertext, `business:${revalidated.businessId}:session-token`);
      if (!(await ctx.runQuery(internal.assistantReply.dispatchForSubmit, args))) {
        await ctx.runMutation(internal.assistantReply.cancelBeforeSubmit, { dispatchId: args.dispatchId, errorCode: "AUTHORIZATION_REVOKED_BEFORE_SEND" });
        return null;
      }
      const result = await sendAuthorizedAssistantText({ token: currentToken, instanceId: revalidated.providerInstanceId, target: revalidated.target, content: revalidated.content, interactionId: revalidated.interactionId });
      const provider = providerSendResult(result);
      const sentMedia: Array<{ providerMessageId?: string; url: string; resourceType: "image" | "video" }> = [];
      let mediaError: string | undefined;
      for (const asset of revalidated.media) {
        try {
          const mediaResult = await sendAuthorizedAssistantMedia({
            token: currentToken,
            instanceId: revalidated.providerInstanceId,
            target: revalidated.target,
            mediaUrl: asset.url,
            mediaType: asset.resourceType,
          });
          const mediaProvider = providerSendResult(mediaResult);
          sentMedia.push({ ...(mediaProvider.messageId ? { providerMessageId: mediaProvider.messageId } : {}), url: asset.url, resourceType: asset.resourceType });
        } catch (error) {
          mediaError = error instanceof Error ? error.message : "PROVIDER_MEDIA_SEND_FAILED";
          console.error("catalog_media_send_failed", mediaError);
          break;
        }
      }
      await ctx.runMutation(internal.assistantReply.finish, {
        dispatchId: args.dispatchId,
        state: "accepted",
        ...(provider.messageId ? { providerMessageId: provider.messageId } : {}),
        ...(sentMedia.length ? { media: sentMedia } : {}),
        ...(mediaError ? { errorCode: `CATALOG_MEDIA_SEND_FAILED:${mediaError}`.slice(0, 120) } : {}),
      });
    } catch (error) {
      const code = error instanceof Error ? error.message : "SEND_FAILED";
      const state = (error instanceof MetaError && error.rejected) || ["PROVIDER_NOT_CONFIGURED", "PROVIDER_DISABLED", "INSECURE_PROVIDER_URL", "INVALID_PROVIDER_URL", "INVALID_PROVIDER_AUTH_MODE", "PROVIDER_AUTH_FAILED"].includes(code) ? "failed" as const : "unknown" as const;
      await ctx.runMutation(internal.assistantReply.finish, { dispatchId: args.dispatchId, state, errorCode: code });
      if (record.binding && code === "META_AUTH_EXPIRED") await ctx.runMutation(internal.metaConnections.healthResult, { ...record.binding, code, stopSending: true });
    }
    return null;
  },
});

export const dispatchForSubmit = internalQuery({
  args: { dispatchId: v.id("assistantDispatches") },
  returns: v.union(v.null(), v.object({ businessId: v.id("businesses"), interactionId: v.id("interactions"), target: v.string(), content: v.string(), tokenCiphertext: v.string(), providerInstanceId: v.string(), meta: v.boolean(), automated: v.boolean(), binding: v.optional(v.object({ sessionId: v.id("whatsappSessions"), generation: v.number() })), media: dispatchMediaValidator })),
  handler: async (ctx, args) => {
    const dispatch = await ctx.db.get(args.dispatchId);
    if (!dispatch || dispatch.state !== "submitting") return null;
    const [business, session, interaction, customer] = await Promise.all([
      ctx.db.get(dispatch.businessId),
      ctx.db.get(dispatch.sessionId),
      ctx.db.get(dispatch.interactionId),
      ctx.db.get(dispatch.customerId),
    ]);
    if (dispatch.kind === "seller_reply") {
      if (business?.foundationVersion !== 1 || !session || !interaction || interaction.businessId !== business._id || !customer || customer.phone !== dispatch.target || !session.providerInstanceId || dispatch.metaGeneration !== session.generation || !await sellerReplyTarget(ctx, business, customer, session)) return null;
      return { businessId: business._id, interactionId: dispatch.interactionId, target: dispatch.target, content: dispatch.content, tokenCiphertext: session.tokenCiphertext, providerInstanceId: session.providerInstanceId, meta: true, automated: false, binding: { sessionId: session._id, generation: session.generation }, media: [] };
    }
    // Automatic follow-ups are authorized by their own engine: they do not
    // require a hand-written business prompt or a customer auto-reply opt-in,
    // because they only ever reopen a conversation the customer started and the
    // owner has already had the chance to answer.
    if (dispatch.kind === "follow_up") {
      const task = dispatch.followUpTaskId ? await ctx.db.get(dispatch.followUpTaskId) : null;
      if (!task || !business || task.businessId !== business._id || task.customerId !== dispatch.customerId || task.status !== "pending" || task.autoState !== "dispatching" || task.autoDispatchId !== dispatch._id || task.draftText !== dispatch.content) return null;
      const check = await automaticDeliveryCheck(ctx, task);
      if (!check.ok) return null;
      const providerInstanceId = check.session.providerInstanceId;
      if (!providerInstanceId || check.session._id !== dispatch.sessionId || check.interaction._id !== dispatch.interactionId || check.customer.phone !== dispatch.target || check.customer.isGroup) return null;
      if (requiresCommercialReview(dispatch.content)) return null;
      const meta = check.session.provider === "meta";
      if (meta && (dispatch.metaGeneration !== check.session.generation || !metaCanReply(check.session, check.interaction, check.conversation, dispatch.target, "follow_up"))) return null;
      return { businessId: business._id, interactionId: dispatch.interactionId, target: dispatch.target, content: dispatch.content, tokenCiphertext: check.session.tokenCiphertext, providerInstanceId, meta, automated: true, ...(meta ? { binding: { sessionId: check.session._id, generation: check.session.generation } } : {}), media: [] };
    }
    const submitConversation = interaction?.conversationId ? await ctx.db.get(interaction.conversationId) : null;
    if (!interaction || !canProcessInboxMessage(business, interaction, submitConversation) || !session || session.businessId !== business._id || session.state !== "connected" || !session.providerInstanceId || (business.killSwitch ?? true)) return null;
    const access = await billingAccess(ctx, business);
    if (!access.canUsePaidFeatures || !access.automation) return null;
    if (!interaction || interaction.businessId !== business._id || interaction.customerId !== dispatch.customerId || interaction.sessionId !== session._id || interaction.role !== "customer") return null;
    const kind = dispatch.kind ?? "assistant_reply";
    if (kind === "assistant_reply" && interaction.manualReviewRequired) return null;
    if (kind === "assistant_reply" && interaction.messageType === "image" && (interaction.imageAnalysisState !== "completed" || !interaction.imageAnalysis?.trim())) return null;
    if (!customer || customer.businessId !== business._id || customer.phone !== dispatch.target || !await canSendServiceMessage(ctx, customer) || (business.businessSystemPrompt?.trim().length ?? 0) < BUSINESS_SYSTEM_PROMPT_MIN_LENGTH) return null;
    const meta = session.provider === "meta";
    if (isConversationAiPaused(submitConversation)) return null;
    if (meta && (dispatch.metaGeneration !== session.generation || !metaCanReply(session, interaction, submitConversation, dispatch.target, kind))) return null;
    if (kind === "owner_rescue") {
      if (!dispatch.ownerRescueId || !(business.customerAutoReplyEnabled ?? false)) return null;
      const rescue = await ctx.db.get(dispatch.ownerRescueId);
      if (!rescue || rescue.state !== "sending" || rescue.businessId !== business._id || rescue.customerId !== customer._id || rescue.interactionId !== interaction._id || rescue.ownerAnswer !== dispatch.content || rescue.expiresAt <= Date.now()) return null;
      return { businessId: business._id, interactionId: dispatch.interactionId, target: dispatch.target, content: dispatch.content, tokenCiphertext: session.tokenCiphertext, providerInstanceId: session.providerInstanceId, meta, automated: true, ...(meta ? { binding: { sessionId: session._id, generation: session.generation } } : {}), media: [] };
    }
    const isGroup = interaction.isGroup ?? customer.isGroup ?? false;
    // A reply reserved with a catalogue item was already authorized against the
    // saved price when it was created. Re-checking the customer's inbound text
    // here cancelled every legitimate quote whose question mentioned a price
    // ("Can you tell me the cost"), so the saved item stands in for that check.
    const catalogApproved = await catalogQuoteApproved(ctx, business, dispatch.catalogItemId, dispatch.content);
    if (!catalogApproved && requiresCommercialReview(dispatch.content)) return null;
    if (!catalogApproved && requiresCommercialReview(interaction.content) && dispatch.content !== reviewReply) return null;
    const catalogMedia = dispatch.catalogMediaItemId ? await catalogMediaForSend(ctx, business, dispatch.catalogMediaItemId) : [];
    // The saved media is detached when the owner removes or archives the item;
    // cancel the promised media turn instead of sending a text-only reply.
    if (dispatch.catalogMediaItemId && catalogMedia.length === 0) return null;
    if (isGroup !== dispatch.isGroup) return null;
    if (isGroup) {
      if (!(business.groupAutoReplyEnabled ?? false)) return null;
      const group = await ctx.db.query("managedGroups").withIndex("by_business_group", (builder) => builder.eq("businessId", business._id).eq("groupJid", customer.phone)).unique();
      if (!group || !groupMayAutoReply(group, interaction)) return null;
    } else if (!(business.customerAutoReplyEnabled ?? false)) {
      return null;
    }
    return { businessId: business._id, interactionId: dispatch.interactionId, target: dispatch.target, content: dispatch.content, tokenCiphertext: session.tokenCiphertext, providerInstanceId: session.providerInstanceId, meta, automated: true, ...(meta ? { binding: { sessionId: session._id, generation: session.generation } } : {}), media: catalogMedia };
  },
});
