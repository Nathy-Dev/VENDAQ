import { ConvexError, v, type Infer } from "convex/values";
import { internalAction, internalMutation, type MutationCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { eventDocument, normalizedEvent } from "./lib/validators";
import { foundationPolicy, logEvent } from "./lib/policy";
import { keywordClassifier } from "./lib/classifier";
import { journeyAfterInbound, type JourneyStage } from "./lib/journey";
import { createStalledInquiryTask } from "./sellerActions";
import { BUSINESS_SYSTEM_PROMPT_MIN_LENGTH, STATUS_TO_CASH_ENABLED } from "./lib/launch";
import { recordBusinessActivity, recordConnectionTransition, recordResponseTime } from "./productAnalytics";
import { COMMUNICATION_POLICY_VERSION, isMarketingOptInKeyword, isOptOutKeyword } from "./lib/compliance";
import { activeMessageAiEpoch, canProcessInboxMessage, isConversationAiPaused } from "./lib/inboxAi";
import { detectDeterministicPersonalChat } from "./lib/conversationRelevance";
import { cancelConversationPendingAutomation } from "./lib/conversationAi";
import { identityDigest } from "./lib/crypto";
import { suppressIdentity, suppressionFor } from "./lib/contactPrivacy";

async function messageSuppressed(ctx: MutationCtx, businessId: Parameters<typeof suppressionFor>[1], payload: Extract<Infer<typeof normalizedEvent>, { kind: "message" }>) {
  const keys = new Set([payload.identityKey]);
  let suppressed = Boolean(await suppressionFor(ctx, businessId, payload.identityKey));
  if (payload.isGroup) return suppressed;
  for (const jid of [payload.chat, ...(payload.aliasJids ?? [])]) {
    if (jid !== payload.chat) keys.add(await identityDigest(businessId, jid));
    const alias = await ctx.db.query("contactAliases").withIndex("by_business_jid", (index) => index.eq("businessId", businessId).eq("jid", jid)).unique();
    if (alias) keys.add(alias.canonicalIdentityKey ?? await identityDigest(businessId, alias.canonicalJid));
  }
  if (!suppressed) for (const key of keys) {
    if (key !== payload.identityKey && await suppressionFor(ctx, businessId, key)) { suppressed = true; break; }
  }
  if (suppressed) for (const key of keys) await suppressIdentity(ctx, businessId, key);
  return suppressed;
}

// One scheduling point for every AI processor that runs on an inbound message.
// Messages reach the inbox through more than one path (a fresh delivery, or a
// history row later confirmed live), and any path that skipped this silently
// dropped classification, media processing, capture, and assistant replies.
async function scheduleInboxAi(ctx: MutationCtx, args: { business: Doc<"businesses">; interactionId: Id<"interactions">; payload: Extract<Infer<typeof normalizedEvent>, { kind: "message" }> }) {
  const { business, interactionId, payload } = args;
  const interaction = await ctx.db.get(interactionId);
  if (!interaction || interaction.appointmentDerived) return;
  const conversation = interaction.conversationId ? await ctx.db.get(interaction.conversationId) : null;
  if (isConversationAiPaused(conversation)) return;
  if (!payload.fromMe && !payload.isGroup && !payload.manualReview && payload.mediaType === "text" && payload.text.trim() && conversation && !conversation.aiManualOverride) {
    const personal = detectDeterministicPersonalChat(payload.text);
    if (personal?.kind === "personal") {
      const [existingOrder, existingAppointment] = await Promise.all([
        ctx.db.query("orders").withIndex("by_customer", (builder) => builder.eq("customerId", conversation.customerId)).first(),
        ctx.db.query("appointments").withIndex("by_customer_start", (builder) => builder.eq("customerId", conversation.customerId)).first(),
      ]);
      if (!existingOrder && !existingAppointment) {
        const now = Date.now();
        await ctx.db.patch(conversation._id, {
          aiPaused: true,
          aiPausedSource: "auto_non_business",
          aiPausedReason: personal.reason,
          aiPausedAt: now,
        });
        await cancelConversationPendingAutomation(ctx, conversation, "NON_BUSINESS_CONVERSATION", now);
        return;
      }
    }
  }
  const group = payload.isGroup && !payload.fromMe ? await ctx.db.query("managedGroups").withIndex("by_business_group", (builder) => builder.eq("businessId", business._id).eq("groupJid", payload.chat)).unique() : null;
  const groupAuthorized = business.groupAutoReplyEnabled === true && !!group?.isEnabled && (!(group.mentionOnly ?? true) || payload.mentioned);
  if (!payload.fromMe && (!payload.isGroup || groupAuthorized) && payload.mediaPayload) {
    const mediaArgs = { interactionId, mediaPayload: payload.mediaPayload, ...(payload.mediaMimeType ? { mediaMimeType: payload.mediaMimeType } : {}) };
    if (payload.mediaType === "audio") await ctx.scheduler.runAfter(0, internal.transcription.transcribe, mediaArgs);
    if (payload.mediaType === "image") await ctx.scheduler.runAfter(0, internal.imageAnalysis.analyze, mediaArgs);
  }
  if (!payload.manualReview && payload.mediaType === "text" && payload.text.trim()) {
    if (!payload.fromMe) await ctx.scheduler.runAfter(0, internal.communityEngine.captureFromInteraction, { interactionId });
    if (!payload.isGroup) await ctx.scheduler.runAfter(0, internal.commerceIntelligence.captureFromInteraction, { interactionId });
    const replyAuthorized = payload.isGroup ? groupAuthorized : business.customerAutoReplyEnabled === true;
    if (!payload.fromMe && replyAuthorized && !isOptOutKeyword(payload.text) && !(business.killSwitch ?? true) && (business.businessSystemPrompt?.trim().length ?? 0) >= BUSINESS_SYSTEM_PROMPT_MIN_LENGTH) {
      await ctx.scheduler.runAfter(0, internal.assistantReply.prepareForInteraction, { interactionId });
    }
  }
}

// A buying signal opens a response window unless the seller already answered.
// Delivered out of order, the opportunity must not appear after that answer.
async function recordMissedOpportunity(ctx: MutationCtx, args: {
  business: Doc<"businesses">;
  customer: Doc<"customers">;
  conversation: Doc<"conversations">;
  interactionId: Id<"interactions">;
  payload: Extract<Infer<typeof normalizedEvent>, { kind: "message" }>;
  classification: { label: string; version: string; confidence: number; ruleIds: string[] };
  lastOwnerAt: number;
}) {
  const { business, customer, conversation, interactionId, payload, classification, lastOwnerAt } = args;
  const responseWindowMinutes = business.responseWindowMinutes ?? foundationPolicy().responseWindowMinutes;
  const dueAt = payload.eventAt + responseWindowMinutes * 60000;
  const expiresAt = payload.eventAt + (business.messageRetentionDays ?? foundationPolicy().messageRetentionDays) * 86400000;
  const evidence = { businessId: business._id, customerId: customer._id, conversationId: conversation._id, interactionId, classifierVersion: classification.version, classifierConfidence: classification.confidence, ruleIds: classification.ruleIds, triggerAt: payload.eventAt, responseWindowMinutes, dueAt, expiresAt };
  if (lastOwnerAt >= payload.eventAt) {
    await ctx.db.insert("missedRevenueOpportunities", { ...evidence, state: "answered", answeredAt: lastOwnerAt });
    return;
  }
  const opportunityId = await ctx.db.insert("missedRevenueOpportunities", { ...evidence, conversationRevision: conversation.revision + 1, state: "pending" });
  const scheduledId = await ctx.scheduler.runAfter(Math.max(0, dueAt - Date.now()), internal.readOnly.promoteOpportunity, { opportunityId });
  await ctx.db.patch(opportunityId, { scheduledId });
}

const enqueueArgs = v.object({ sessionId: v.id("whatsappSessions"), generation: v.number(), tokenHash: v.string(), eventKey: v.string(), correlationId: v.string(), payload: normalizedEvent, receivedAt: v.optional(v.number()), observedAiEpoch: v.optional(v.union(v.number(), v.null())), quarantineCode: v.optional(v.string()) });

export const enqueue = internalMutation({
  args: enqueueArgs.fields,
  returns: v.object({ eventId: v.id("inboundEvents"), duplicate: v.boolean(), correlationId: v.string() }),
  handler: enqueueEvent,
});

async function enqueueEvent(ctx: MutationCtx, args: Infer<typeof enqueueArgs>, meta = false) {
    const session = await ctx.db.get(args.sessionId);
    if (!session || (session.provider === "meta") !== meta || session.state === "revoked" || session.generation !== args.generation || session.tokenHash !== args.tokenHash) throw new ConvexError({ code: "INVALID_WEBHOOK_AUTH" });
    const business = await ctx.db.get(session.businessId);
    if (!business || business.foundationVersion !== 1) throw new ConvexError({ code: "INVALID_WEBHOOK_AUTH" });
    const now = Date.now();
    const eventKey = `${session.generation}:${args.eventKey}`;
    // Apply every authenticated connection delivery before deduplication. The
    // provider can emit the same event name across multiple disconnect/reconnect
    // cycles, so treating all later "Connected" events as duplicates would
    // leave the UI stuck after the first cycle.
    if (args.payload.kind === "connection") {
      const event = args.payload.event;
      const state = event === "Connected" || event === "OfflineSyncCompleted"
        ? "connected" as const
        : event === "Disconnected" || event === "LoggedOut"
          ? "disconnected" as const
          : event === "QRTimeout"
            ? "error" as const
            : event === "QRCode" || event === "PairSuccess"
              ? "pending" as const
              : null;
      if (state && !(session.state === "connected" && (state === "pending" || event === "QRTimeout")) && !(session.pairingMethod === "phone" && event === "QRCode")) {
        await ctx.db.patch(session._id, {
          state,
          updatedAt: now,
          lastError: event === "QRTimeout" ? "QR_TIMEOUT" : undefined,
          nextHealthAt: now,
          ...(state !== "pending" ? { qrCiphertext: undefined, qrExpiresAt: undefined, pairingCodeCiphertext: undefined, pairingCodeExpiresAt: undefined } : {}),
          ...(args.payload.qrCiphertext ? { qrCiphertext: args.payload.qrCiphertext, qrExpiresAt: now + foundationPolicy().qrLifetimeMs } : {}),
        });
        await ctx.db.patch(session.businessId, { whatsappStatus: state === "connected" ? "connected" : state === "pending" ? "pending" : state === "error" ? "error" : "disconnected" });
        if (session.state !== state || event === "QRTimeout") await recordConnectionTransition(ctx, { businessId: session.businessId, sessionId: session._id, previousState: session.state, currentState: state, ...(event === "QRTimeout" ? { code: "QR_TIMEOUT" } : {}), at: now });
      }
      if (state === "connected" && session.providerInstanceId) {
        await ctx.scheduler.runAfter(0, internal.directorySync.sync, { sessionId: session._id, generation: session.generation });
      }
      if (event !== "QRCode" && session.providerInstanceId) await ctx.scheduler.runAfter(0, internal.connections.checkHealth, { sessionId: session._id, generation: session.generation });
    }
    const existing = await ctx.db.query("inboundEvents").withIndex("by_session_key", (builder) => builder.eq("sessionId", session._id).eq("eventKey", eventKey)).unique();
    if (existing) return { eventId: existing._id, duplicate: true, correlationId: existing.correlationId };
    const identityKey = args.payload.kind === "message" || args.payload.kind === "receipt" || args.payload.kind === "metaContact" ? args.payload.identityKey : undefined;
    const suppression = args.payload.kind === "message" ? await messageSuppressed(ctx, session.businessId, args.payload) : identityKey ? await suppressionFor(ctx, session.businessId, identityKey) : null;
    // Never persist a new content copy after this contact requested deletion.
    const payload = suppression ? { kind: "ignored" as const, reason: "CONTACT_DELETED" } : { ...args.payload };
    const eligibleEpoch = payload.kind === "message" && !payload.historical && args.receivedAt !== undefined ? activeMessageAiEpoch(business, Math.min(payload.eventAt, args.receivedAt)) : null;
    // Meta can deliver a message while activation is still finishing. claimEvent
    // holds those events until the session connects and applyEvent refuses to
    // run them before then, so capture the epoch at delivery. Recording null
    // here permanently disabled every AI processor for messages received during
    // the connection window, even once the session was connected.
    const aiProcessingEpoch = meta ? eligibleEpoch : args.observedAiEpoch === eligibleEpoch ? eligibleEpoch : null;
    if (payload.kind === "message" && aiProcessingEpoch === null) delete payload.mediaPayload;
    const eventId = await ctx.db.insert("inboundEvents", { businessId: session.businessId, sessionId: session._id, generation: session.generation, eventKey, correlationId: args.correlationId, payload, ...(identityKey ? { identityKey } : {}), state: "pending", attempts: 0, receivedAt: args.receivedAt ?? now, aiProcessingEpoch, dueAt: now, expiresAt: now + foundationPolicy().eventRetentionDays * 86400000 });
    if (args.quarantineCode) {
      // A permanent contract mismatch is visible but stores no raw personal data.
      await ctx.db.patch(eventId, { state: "dead_letter", payload: undefined, errorCode: args.quarantineCode });
    } else {
      const scheduledId = await ctx.scheduler.runAfter(0, internal.ingestion.runEvent, { eventId });
      await ctx.db.patch(eventId, { scheduledId });
    }
    if (!meta) logEvent("webhook_committed", { correlationId: args.correlationId, businessId: session.businessId, eventId });
    return { eventId, duplicate: false, correlationId: args.correlationId };
}

const metaQueueItem = v.object({ eventKey: v.string(), payload: normalizedEvent });

export const enqueueMeta = internalMutation({
  args: { sessionId: v.id("whatsappSessions"), generation: v.number(), tokenHash: v.string(), correlationId: v.string(), receivedAt: v.number(), events: v.array(metaQueueItem) },
  returns: v.null(),
  handler: async (ctx, { events, ...source }) => {
    const session = await ctx.db.get(source.sessionId);
    if (session?.provider !== "meta" || session.generation !== source.generation || !["pending", "connected"].includes(session.state)) {
      // Signed Meta deliveries used to disappear here without a trace, which
      // made "Meta says it delivered" indistinguishable from "Pipelixr lost it".
      console.warn("meta_webhook_session_inactive", { correlationId: source.correlationId, sessionId: source.sessionId, state: session?.state });
      return null;
    }
    if ((await ctx.db.get(session.businessId))?.foundationVersion !== 1) return null;
    for (const event of events) await enqueueEvent(ctx, { ...source, ...event }, true);
    return null;
  },
});

export const claimEvent = internalMutation({
  args: { eventId: v.id("inboundEvents") }, returns: v.union(v.null(), eventDocument),
  handler: async (ctx, args) => {
    const event = await ctx.db.get(args.eventId);
    if (!event || event.state !== "pending" || event.dueAt > Date.now()) return null;
    const session = await ctx.db.get(event.sessionId);
    if (session?.provider === "meta" && session.generation === event.generation && session.state === "pending") {
      await ctx.db.patch(event._id, { dueAt: Date.now() + 15_000 });
      return null;
    }
    if (!event.payload || event.expiresAt <= Date.now() || event.attempts >= (event.retryLimit ?? foundationPolicy().retryAttempts)) {
      await ctx.db.patch(event._id, { state: "dead_letter", errorCode: "EVENT_EXPIRED_OR_EXHAUSTED", payload: undefined });
      return null;
    }
    await ctx.db.patch(event._id, { state: "processing", attempts: event.attempts + 1, dueAt: Date.now() + foundationPolicy().leaseMs });
    return await ctx.db.get(event._id);
  },
});

async function appointmentEchoSource(
  ctx: MutationCtx,
  businessId: Id<"businesses">,
  customerId: Id<"customers">,
  messageId: string,
): Promise<{ appointmentId?: Id<"appointments"> } | null> {
  const dispatch = await ctx.db.query("assistantDispatches").withIndex("by_business_provider_message", (builder) => builder.eq("businessId", businessId).eq("providerMessageId", messageId)).first();
  if (dispatch?.appointmentDerived && (dispatch.customerId === customerId || !dispatch.appointmentId)) {
    return dispatch.appointmentId ? { appointmentId: dispatch.appointmentId } : {};
  }
  const notice = /^notice:([^:]+):/.exec(messageId);
  if (notice) {
    const appointmentId = ctx.db.normalizeId("appointments", notice[1]);
    if (appointmentId) {
      const appointment = await ctx.db.get(appointmentId);
      if (appointment?.businessId === businessId && appointment.customerId === customerId) return { appointmentId };
    }
  }
  const reminder = /^reminder:([^:]+):/.exec(messageId);
  if (reminder) {
    const reminderId = ctx.db.normalizeId("appointmentReminders", reminder[1]);
    const row = reminderId ? await ctx.db.get(reminderId) : null;
    const appointment = row ? await ctx.db.get(row.appointmentId) : null;
    if (appointment?.businessId === businessId && appointment.customerId === customerId) return { appointmentId: appointment._id };
  }
  return null;
}

export const applyEvent = internalMutation({
  args: { eventId: v.id("inboundEvents"), attempt: v.number() }, returns: v.null(),
  handler: async (ctx, args) => {
    const event = await ctx.db.get(args.eventId);
    if (!event || event.state !== "processing" || event.attempts !== args.attempt || event.dueAt < Date.now()) return null;
    const session = await ctx.db.get(event.sessionId);
    const business = await ctx.db.get(event.businessId);
    const payload = event.payload;
    if (!session || !business || business.foundationVersion !== 1 || session.businessId !== business._id || session.state === "revoked" || (session.provider === "meta" && session.state !== "connected") || session.generation !== event.generation || !payload || event.expiresAt <= Date.now()) {
      await ctx.db.patch(event._id, { state: "ignored", errorCode: "STALE_OR_REVOKED", payload: undefined, completedAt: Date.now() });
      return null;
    }
    if (payload.kind === "message") {
      const suppression = await messageSuppressed(ctx, business._id, payload);
      // Reject old replay after both inbox and conversation retention expire.
      const tooOld = payload.eventAt + (business.messageRetentionDays ?? foundationPolicy().messageRetentionDays) * 86400000 <= Date.now();
      if (!payload.identityKey || suppression || (!payload.historical && payload.eventAt < (session.provider === "meta" ? Math.floor(session.consentAt / 1000) * 1000 : session.consentAt)) || tooOld) {
        await ctx.db.patch(event._id, { state: "ignored", errorCode: suppression ? "CONTACT_DELETED" : "BEFORE_CONSENT", payload: undefined, completedAt: Date.now() });
        return null;
      }
      const messageKey = session.provider === "meta" ? `meta:${session.providerInstanceId}:${payload.messageId}` : `${session._id}:${event.eventKey}`;
      let existingMessage = await ctx.db.query("interactions").withIndex("by_business_event", (builder) => builder.eq("businessId", business._id).eq("providerEventKey", messageKey)).unique();
      // Evolution Go emits a SendMessage webhook echo for every message the
      // instance sends, including assistant replies and catalogue media. Those
      // rows are mirrored synchronously by the dispatch ledger with the same
      // provider message ID, so attach the echo to the existing owner row
      // instead of showing the message twice in the inbox.
      if (!existingMessage && session.provider !== "meta" && payload.fromMe) {
        const providerMatches = await ctx.db.query("interactions").withIndex("by_whatsapp_id", (builder) => builder.eq("whatsappMessageId", payload.messageId)).take(10);
        existingMessage = providerMatches.find((entry) => entry.businessId === business._id && entry.role === "owner" && (entry.sessionId === undefined || entry.sessionId === session._id)) ?? null;
        if (existingMessage) {
          // An echo can race ahead of the dispatch or appointment notice
          // mirror, and older rows may predate the provenance marker. Resolve
          // provenance in both directions so the row cannot re-enter AI
          // context or intelligence capture.
          const echoSource = await appointmentEchoSource(ctx, business._id, existingMessage.customerId, payload.messageId);
          const appointmentId = existingMessage.appointmentId ?? echoSource?.appointmentId;
          await ctx.db.patch(existingMessage._id, {
            providerEventKey: messageKey,
            ...(existingMessage.appointmentDerived || echoSource ? { appointmentDerived: true, ...(appointmentId ? { appointmentId } : {}) } : {}),
          });
        }
      }
      const liveMetaInbound = session.provider === "meta" && !payload.fromMe && !payload.historical;
      const metaInboundAt = Math.min(payload.eventAt, event.receivedAt);
      // A message can be imported from initial history and then delivered again
      // as a live inbound event (the shared-history window overlaps live
      // traffic). The historical row was display-only, so without this it kept
      // no classification, no media processing, no capture, and no assistant
      // reply: a message the customer had just sent was treated as archive.
      // Promote it in place so it is processed exactly like a fresh delivery.
      if (existingMessage?.metaHistorical && existingMessage.role === "customer" && existingMessage.conversationId && !payload.historical && !payload.fromMe) {
        const conversation = await ctx.db.get(existingMessage.conversationId);
        const customer = await ctx.db.get(existingMessage.customerId);
        if (!conversation || !customer || customer.deletedAt !== undefined || customer.identityKey !== payload.identityKey) {
          await ctx.db.patch(event._id, { state: "ignored", errorCode: "CONTACT_DELETED", payload: undefined, completedAt: Date.now() });
          return null;
        }
        const messageAiAllowed = canProcessInboxMessage(business, { timestamp: payload.eventAt, aiProcessingEpoch: event.aiProcessingEpoch }, conversation);
        const classification = messageAiAllowed ? keywordClassifier.classify({ text: payload.text, mediaType: payload.mediaType, manualReview: payload.manualReview }) : null;
        if (classification) {
          const currentStage = (customer.funnelStage ?? "viewer") as JourneyStage;
          const nextStage = journeyAfterInbound(currentStage, classification.label);
          if (nextStage !== currentStage) await ctx.db.patch(customer._id, { funnelStage: nextStage });
        }
        await ctx.db.patch(existingMessage._id, {
          metaHistorical: undefined,
          aiProcessingEpoch: messageAiAllowed ? event.aiProcessingEpoch : null,
          ...(payload.mediaType !== "unsupported" ? { messageType: payload.mediaType } : {}),
          ...(classification ? { classifierLabel: classification.label, classifierVersion: classification.version, classifierConfidence: classification.confidence, classifierRuleIds: classification.ruleIds, classifiedAt: Date.now() } : {}),
        });
        // This is now a real customer-initiated message, so record the same
        // consent evidence a fresh delivery would. A history import never does.
        const recordsConsent = !payload.isGroup && payload.mediaType === "text" && !!payload.text.trim();
        const optedOut = recordsConsent && isOptOutKeyword(payload.text);
        const optedIn = recordsConsent && isMarketingOptInKeyword(payload.text);
        const serviceAlreadyRecorded = customer.serviceConsentAt !== undefined;
        await ctx.db.patch(customer._id, {
          firstInboundAt: customer.firstInboundAt ?? metaInboundAt,
          lastInboundAt: Math.max(customer.lastInboundAt ?? 0, metaInboundAt),
          ...(recordsConsent && !serviceAlreadyRecorded ? { serviceConsentAt: metaInboundAt } : {}),
          ...(optedOut
            ? { communicationState: "opted_out", optedOutAt: metaInboundAt, optOutSource: "customer_keyword", marketingConsentAt: undefined, marketingConsentSource: undefined, marketingConsentEvidence: undefined }
            : optedIn
              ? { communicationState: "marketing_opted_in", marketingConsentAt: metaInboundAt, marketingConsentSource: "customer_keyword", marketingConsentEvidence: payload.text.slice(0, 500), optedOutAt: undefined, optOutSource: undefined }
              : recordsConsent && !serviceAlreadyRecorded && customer.communicationState !== "marketing_opted_in" ? { communicationState: "service_only" } : {}),
        });
        if (recordsConsent) {
          const identityKey = customer.identityKey ?? payload.identityKey;
          if (!serviceAlreadyRecorded) {
            await ctx.db.insert("communicationConsents", { businessId: business._id, customerId: customer._id, identityKey, scope: "service", state: "granted", source: "inbound_message", evidence: "Customer initiated a one-to-one WhatsApp conversation.", policyVersion: COMMUNICATION_POLICY_VERSION, recordedBy: "system", recordedAt: payload.eventAt });
          }
          if (optedOut) await ctx.db.insert("communicationConsents", { businessId: business._id, customerId: customer._id, identityKey, scope: "marketing", state: "withdrawn", source: "customer_keyword", evidence: payload.text.slice(0, 500), policyVersion: COMMUNICATION_POLICY_VERSION, recordedBy: "customer", recordedAt: payload.eventAt });
          else if (optedIn) await ctx.db.insert("communicationConsents", { businessId: business._id, customerId: customer._id, identityKey, scope: "marketing", state: "granted", source: "customer_keyword", evidence: payload.text.slice(0, 500), policyVersion: COMMUNICATION_POLICY_VERSION, recordedBy: "customer", recordedAt: payload.eventAt });
        }
        await ctx.db.patch(conversation._id, {
          // The row already counted when history imported it, so only the
          // revision advances; messageCount stays put.
          revision: conversation.revision + 1,
          lastEventAt: Math.max(conversation.lastEventAt, payload.eventAt),
          lastInboundAt: Math.max(conversation.lastInboundAt ?? 0, payload.eventAt),
          ...(conversation.metaInboundGeneration !== session.generation || metaInboundAt >= (conversation.metaInboundAt ?? 0) ? { metaInboundGeneration: session.generation, metaInboundAt, metaInboundId: existingMessage._id } : {}),
        });
        await recordBusinessActivity(ctx, business._id, payload.eventAt);
        if (messageAiAllowed) await scheduleInboxAi(ctx, { business, interactionId: existingMessage._id, payload });
        const promotedConversation = await ctx.db.get(conversation._id);
        // The same message-effect a fresh delivery gets: a buying signal seen
        // only through this confirmation still needs its response window, and
        // an inquiry still needs its stalled task.
        if (!isConversationAiPaused(promotedConversation) && !payload.isGroup && classification?.label === "buying_signal") await recordMissedOpportunity(ctx, { business, customer, conversation, interactionId: existingMessage._id, payload, classification, lastOwnerAt: conversation.lastOwnerAt ?? 0 });
        if (!isConversationAiPaused(promotedConversation) && !payload.isGroup && classification?.label === "inquiry") await createStalledInquiryTask(ctx, { businessId: business._id, customerId: customer._id, conversationId: conversation._id, interactionId: existingMessage._id });
        await ctx.db.patch(event._id, { state: "processed", payload: undefined, completedAt: Date.now() });
        return null;
      }
      if (!existingMessage) {
        const aliases = payload.isGroup ? [] : [...new Set([payload.chat, ...(payload.aliasJids ?? [])])];
        let canonicalChat = payload.chat;
        let canonicalIdentityKey = payload.identityKey;
        let savedName = "";
        for (const jid of aliases) {
          const alias = await ctx.db.query("contactAliases").withIndex("by_business_jid", (builder) => builder.eq("businessId", business._id).eq("jid", jid)).unique();
          if (alias) {
            canonicalChat = alias.canonicalJid;
            canonicalIdentityKey = alias.canonicalIdentityKey ?? canonicalIdentityKey;
            savedName ||= alias.name ?? "";
          }
        }
        if (canonicalIdentityKey !== payload.identityKey) await ctx.db.patch(event._id, { identityKey: canonicalIdentityKey });
        for (const jid of aliases) {
          const existingAlias = await ctx.db.query("contactAliases").withIndex("by_business_jid", (builder) => builder.eq("businessId", business._id).eq("jid", jid)).unique();
          if (existingAlias) await ctx.db.patch(existingAlias._id, { canonicalJid: canonicalChat, canonicalIdentityKey, updatedAt: Date.now() });
          else await ctx.db.insert("contactAliases", { businessId: business._id, jid, canonicalJid: canonicalChat, canonicalIdentityKey, updatedAt: Date.now() });
        }
        let customer = await ctx.db.query("customers").withIndex("by_business_identity", (builder) => builder.eq("businessId", business._id).eq("identityKey", canonicalIdentityKey)).unique();
        if (!customer) customer = await ctx.db.query("customers").withIndex("by_business_phone", (builder) => builder.eq("businessId", business._id).eq("phone", canonicalChat)).unique();
        if (!customer && canonicalChat !== payload.chat) customer = await ctx.db.query("customers").withIndex("by_business_identity", (builder) => builder.eq("businessId", business._id).eq("identityKey", payload.identityKey)).unique();
        const canonicalSuppression = canonicalIdentityKey !== payload.identityKey ? await ctx.db.query("privacySuppressions").withIndex("by_business_identity", (builder) => builder.eq("businessId", business._id).eq("identityKey", canonicalIdentityKey)).unique() : null;
        if (canonicalSuppression || customer?.deletedAt !== undefined) {
          await ctx.db.patch(event._id, { state: "ignored", errorCode: "CONTACT_DELETED", payload: undefined, completedAt: Date.now() });
          return null;
        }
        if (!customer) {
          const preferredName = savedName || payload.name;
          const customerId = await ctx.db.insert("customers", { businessId: business._id, phone: canonicalChat, ...(preferredName ? { name: preferredName } : {}), identityKey: canonicalIdentityKey, totalValue: 0, lastInteraction: payload.eventAt, isGroup: payload.isGroup, ...(payload.historical ? {} : payload.fromMe ? {} : { firstInboundAt: payload.eventAt, lastInboundAt: payload.eventAt }), leadSource: payload.fromMe || payload.historical ? "imported" : "dm", funnelStage: payload.fromMe || payload.historical ? "viewer" : "engaged", tags: ["captured", ...(payload.isGroup ? ["group"] : [])] });
          customer = await ctx.db.get(customerId);
        }
        if (!customer || customer.deletedAt !== undefined) throw new Error("INVALID_CUSTOMER_STATE");
        // Resolve appointment provenance before touching seller-response state:
        // notices and reminders come from Google Calendar free/busy data and are
        // not seller replies.
        const echoSource = payload.fromMe && !payload.historical ? await appointmentEchoSource(ctx, business._id, customer._id, payload.messageId) : null;
        const appointmentDerived = Boolean(echoSource);
        if (customer.phone !== canonicalChat || customer.identityKey !== canonicalIdentityKey || (savedName && customer.name !== savedName) || payload.isGroup !== (customer.isGroup ?? false)) {
          await ctx.db.patch(customer._id, { phone: canonicalChat, identityKey: canonicalIdentityKey, ...(savedName ? { name: savedName } : {}), isGroup: payload.isGroup });
        }
        await ctx.db.patch(customer._id, { expiresAt: Math.max(customer.lastInteraction, payload.eventAt) + (business.messageRetentionDays ?? foundationPolicy().messageRetentionDays) * 86400000 });
        await ctx.db.patch(customer._id, { lastInteraction: Math.max(customer.lastInteraction, payload.eventAt), ...(payload.historical ? {} : payload.fromMe ? (appointmentDerived ? {} : { lastOutboundAt: Math.max(customer.lastOutboundAt ?? 0, payload.eventAt) }) : { firstInboundAt: customer.firstInboundAt === undefined ? payload.eventAt : Math.min(customer.firstInboundAt, payload.eventAt), lastInboundAt: Math.max(customer.lastInboundAt ?? 0, payload.eventAt), leadSource: "dm" }), ...(!savedName && !payload.fromMe && payload.name && !customer.name ? { name: payload.name } : {}) });
        if (!payload.historical && !payload.fromMe && !payload.isGroup && payload.mediaType === "text" && payload.text.trim()) {
          const optedOut = isOptOutKeyword(payload.text);
          const optedIn = isMarketingOptInKeyword(payload.text);
          const serviceAlreadyRecorded = customer.serviceConsentAt !== undefined;
          if (!serviceAlreadyRecorded) {
            await ctx.db.insert("communicationConsents", { businessId: business._id, customerId: customer._id, identityKey: canonicalIdentityKey, scope: "service", state: "granted", source: "inbound_message", evidence: "Customer initiated a one-to-one WhatsApp conversation.", policyVersion: COMMUNICATION_POLICY_VERSION, recordedBy: "system", recordedAt: payload.eventAt });
          }
          if (optedOut) {
            await ctx.db.insert("communicationConsents", { businessId: business._id, customerId: customer._id, identityKey: canonicalIdentityKey, scope: "marketing", state: "withdrawn", source: "customer_keyword", evidence: payload.text.slice(0, 500), policyVersion: COMMUNICATION_POLICY_VERSION, recordedBy: "customer", recordedAt: payload.eventAt });
            await ctx.db.patch(customer._id, { communicationState: "opted_out", serviceConsentAt: customer.serviceConsentAt ?? payload.eventAt, optedOutAt: payload.eventAt, optOutSource: "customer_keyword", marketingConsentAt: undefined, marketingConsentSource: undefined, marketingConsentEvidence: undefined });
          } else if (optedIn) {
            await ctx.db.insert("communicationConsents", { businessId: business._id, customerId: customer._id, identityKey: canonicalIdentityKey, scope: "marketing", state: "granted", source: "customer_keyword", evidence: payload.text.slice(0, 500), policyVersion: COMMUNICATION_POLICY_VERSION, recordedBy: "customer", recordedAt: payload.eventAt });
            await ctx.db.patch(customer._id, { communicationState: "marketing_opted_in", serviceConsentAt: customer.serviceConsentAt ?? payload.eventAt, marketingConsentAt: payload.eventAt, marketingConsentSource: "customer_keyword", marketingConsentEvidence: payload.text.slice(0, 500), optedOutAt: undefined, optOutSource: undefined });
          } else if (!serviceAlreadyRecorded && customer.communicationState !== "marketing_opted_in") {
            await ctx.db.patch(customer._id, { communicationState: "service_only", serviceConsentAt: payload.eventAt });
          }
        }
        let conversation = await ctx.db.query("conversations").withIndex("by_business_identity", (builder) => builder.eq("businessId", business._id).eq("identityKey", canonicalIdentityKey)).unique();
        if (!conversation && canonicalIdentityKey !== payload.identityKey) conversation = await ctx.db.query("conversations").withIndex("by_business_identity", (builder) => builder.eq("businessId", business._id).eq("identityKey", payload.identityKey)).unique();
        if (!conversation) {
          const conversationId = await ctx.db.insert("conversations", { businessId: business._id, customerId: customer._id, identityKey: canonicalIdentityKey, revision: 0, lastEventAt: payload.eventAt, messageCount: 0 });
          conversation = await ctx.db.get(conversationId);
        }
        if (!conversation) throw new Error("INVALID_CONVERSATION_STATE");
        if (conversation.customerId !== customer._id || conversation.identityKey !== canonicalIdentityKey) await ctx.db.patch(conversation._id, { customerId: customer._id, identityKey: canonicalIdentityKey });
        const lastOwnerAt = Math.max(conversation.lastOwnerAt ?? 0, payload.fromMe && !appointmentDerived ? payload.eventAt : 0);
        await ctx.db.patch(conversation._id, { revision: conversation.revision + 1, lastEventAt: Math.max(conversation.lastEventAt, payload.eventAt), messageCount: conversation.messageCount + 1, ...(payload.historical ? {} : payload.fromMe ? (appointmentDerived ? {} : { lastOwnerAt }) : { lastInboundAt: Math.max(conversation.lastInboundAt ?? 0, payload.eventAt) }) });
        // Predictions are immutable evidence on customer messages. Owner messages
        // are response evidence only and never enter classifier evaluation.
        const messageAiAllowed = canProcessInboxMessage(business, { timestamp: payload.eventAt, aiProcessingEpoch: event.aiProcessingEpoch }, conversation);
        const classification = payload.fromMe || !messageAiAllowed ? null : keywordClassifier.classify({ text: payload.text, mediaType: payload.mediaType, manualReview: payload.manualReview });
        if (classification) {
          const currentStage = (customer.funnelStage ?? "viewer") as JourneyStage;
          const nextStage = journeyAfterInbound(currentStage, classification.label);
          if (nextStage !== currentStage) await ctx.db.patch(customer._id, { funnelStage: nextStage });
        }
        const expiresAt = payload.eventAt + (business.messageRetentionDays ?? foundationPolicy().messageRetentionDays) * 86400000;
        const interactionId = await ctx.db.insert("interactions", { businessId: business._id, customerId: customer._id, conversationId: conversation._id, sessionId: session._id, role: payload.fromMe ? "owner" : "customer", content: payload.text, timestamp: payload.eventAt, receivedAt: event.receivedAt, aiProcessingEpoch: messageAiAllowed && !appointmentDerived ? event.aiProcessingEpoch : null, providerEventKey: messageKey, whatsappMessageId: payload.messageId, ...(payload.mediaType !== "unsupported" ? { messageType: payload.mediaType } : {}), manualReviewRequired: payload.manualReview, isGroup: payload.isGroup, wasMentioned: payload.mentioned, ...(payload.participantJid ? { participantJid: payload.participantJid } : {}), ...(payload.participantName ? { participantName: payload.participantName } : {}), ...(classification ? { classifierLabel: classification.label, classifierVersion: classification.version, classifierConfidence: classification.confidence, classifierRuleIds: classification.ruleIds, classifiedAt: Date.now() } : {}), expiresAt });
        // A provider echo can arrive before the dispatch ledger or appointment
        // module has written its synchronous mirror. Evolution Go echoes the
        // caller-supplied `id` as the message ID, so appointment notices carry
        // `notice:<appointmentId>:...` and reminders
        // `reminder:<reminderId>:...`. Stamp the same provenance now so the
        // echo can never enter AI context or intelligence capture.
        if (echoSource) await ctx.db.patch(interactionId, { appointmentDerived: true, ...(echoSource.appointmentId ? { appointmentId: echoSource.appointmentId } : {}) });
        if (payload.historical) {
          await ctx.db.patch(interactionId, { metaHistorical: true });
          await ctx.db.patch(event._id, { state: "processed", payload: undefined, completedAt: Date.now() });
          return null;
        }
        if (liveMetaInbound && (conversation.metaInboundGeneration !== session.generation || metaInboundAt >= (conversation.metaInboundAt ?? 0))) {
          await ctx.db.patch(conversation._id, { metaInboundGeneration: session.generation, metaInboundAt, metaInboundId: interactionId });
        }
        if (!appointmentDerived) await recordBusinessActivity(ctx, business._id, payload.eventAt);
        if (payload.fromMe && !appointmentDerived) await recordResponseTime(ctx, { businessId: business._id, conversationId: conversation._id, responseInteractionId: interactionId, responseAt: payload.eventAt, source: "owner" });
        if (payload.isGroup) await ctx.scheduler.runAfter(0, internal.groups.upsertDiscovered, { businessId: business._id, groupJid: payload.chat, ...(payload.name ? { groupName: payload.name } : {}) });
        if (messageAiAllowed) await scheduleInboxAi(ctx, { business, interactionId, payload });
        const freshConversation = await ctx.db.get(conversation._id);
        if (payload.fromMe) {
          if (!appointmentDerived) {
            // A seller reply closes both pending and already-missed evidence. Query
            // each state separately so every database read remains index-backed.
            for (const state of ["pending", "missed"] as const) {
              const opportunities = await ctx.db.query("missedRevenueOpportunities").withIndex("by_conversation_state", (builder) => builder.eq("conversationId", conversation._id).eq("state", state).lte("triggerAt", payload.eventAt)).take(foundationPolicy().batchSize);
              for (const opportunity of opportunities) {
                if (opportunity.scheduledId) {
                  const scheduled = await ctx.db.system.get(opportunity.scheduledId);
                  if (scheduled?.state.kind === "pending") await ctx.scheduler.cancel(opportunity.scheduledId);
                }
                await ctx.db.patch(opportunity._id, { state: "answered", answeredAt: payload.eventAt });
              }
              if (opportunities.length === foundationPolicy().batchSize) await ctx.scheduler.runAfter(0, internal.maintenance.answerConversationOpportunities, { conversationId: conversation._id, ownerAt: payload.eventAt, state });
            }
          }
        } else if (!isConversationAiPaused(freshConversation) && !payload.isGroup && classification?.label === "buying_signal") {
          await recordMissedOpportunity(ctx, { business, customer, conversation, interactionId, payload, classification, lastOwnerAt });
        }
        if (!appointmentDerived) {
          const phase3Pending = await ctx.db.query("followUpTasks").withIndex("by_customer_status_trigger", (builder) => builder.eq("customerId", customer._id).eq("status", "pending").lte("triggerAt", payload.eventAt)).take(foundationPolicy().batchSize);
          const legacyPending = await ctx.db.query("followUpTasks").withIndex("by_customer_status", (builder) => builder.eq("customerId", customer._id).eq("status", "pending").lte("createdAt", payload.eventAt)).take(foundationPolicy().batchSize);
          const pending = Array.from(new Map([...phase3Pending, ...legacyPending].map((task) => [task._id, task])).values()).slice(0, foundationPolicy().batchSize);
          for (const task of pending) {
            const scheduledId = task.scheduledFunctionId ? ctx.db.system.normalizeId("_scheduled_functions", task.scheduledFunctionId) : null;
            const scheduled = scheduledId ? await ctx.db.system.get(scheduledId) : null;
            if (scheduledId && scheduled?.state.kind === "pending") await ctx.scheduler.cancel(scheduledId);
            await ctx.db.patch(task._id, { status: "cancelled", cancelledAt: Date.now(), cancellationReason: payload.fromMe ? "SELLER_REPLIED" : "CUSTOMER_REPLIED" });
          }
          if (phase3Pending.length === foundationPolicy().batchSize || legacyPending.length === foundationPolicy().batchSize) await ctx.scheduler.runAfter(0, internal.maintenance.cancelCustomerTasks, { customerId: customer._id, since: payload.eventAt });
        }
        if (!isConversationAiPaused(freshConversation) && !payload.fromMe && !payload.isGroup && classification?.label === "inquiry") await createStalledInquiryTask(ctx, { businessId: business._id, customerId: customer._id, conversationId: conversation._id, interactionId });
      }
    } else if (payload.kind === "metaContact") {
      const alias = await ctx.db.query("contactAliases").withIndex("by_business_jid", (builder) => builder.eq("businessId", business._id).eq("jid", payload.chat)).unique();
      const suppression = await suppressionFor(ctx, business._id, payload.identityKey) || (alias && await suppressionFor(ctx, business._id, alias.canonicalIdentityKey ?? await identityDigest(business._id, alias.canonicalJid)));
      if (!suppression && payload.eventAt >= (alias?.metaContactAt ?? 0)) {
        if (alias) await ctx.db.patch(alias._id, { name: payload.removed ? undefined : payload.name, metaContactAt: payload.eventAt, updatedAt: Date.now() });
        else await ctx.db.insert("contactAliases", { businessId: business._id, jid: payload.chat, canonicalJid: payload.chat, canonicalIdentityKey: payload.identityKey, ...(payload.removed ? {} : { name: payload.name }), metaContactAt: payload.eventAt, updatedAt: Date.now() });
        const contact = await ctx.db.query("customers").withIndex("by_business_identity", (builder) => builder.eq("businessId", business._id).eq("identityKey", alias?.canonicalIdentityKey ?? payload.identityKey)).unique();
        if (contact && contact.deletedAt === undefined && (!payload.removed || contact.name === alias?.name)) await ctx.db.patch(contact._id, { name: payload.removed ? undefined : payload.name });
      }
    } else if (payload.kind === "metaStatus") {
      await ctx.runMutation(internal.assistantReply.applyMetaStatus, { sessionId: session._id, generation: session.generation, messageId: payload.messageId, status: payload.status, at: payload.at, dispatchRef: payload.dispatchRef, errorCode: payload.errorCode });
    } else if (payload.kind === "receipt") {
      const suppression = await ctx.db.query("privacySuppressions").withIndex("by_business_identity", (builder) => builder.eq("businessId", business._id).eq("identityKey", payload.identityKey)).unique();
      // ReadSelf is the seller's device, not evidence that a buyer read a message.
      if (suppression || payload.state === "read_self" || payload.eventAt < session.consentAt || payload.eventAt + foundationPolicy().eventRetentionDays * 86400000 <= Date.now()) {
        await ctx.db.patch(event._id, { state: "ignored", errorCode: "RECEIPT_NOT_ELIGIBLE", payload: undefined, completedAt: Date.now() });
        return null;
      }
      for (const messageId of payload.messageIds) {
        if (payload.chat === "status@broadcast") {
          if (!STATUS_TO_CASH_ENABLED) continue;
          if (payload.state !== "read" || !payload.identityKey) continue;
          const existing = await ctx.db.query("statusObservations").withIndex("by_session_status_viewer", (builder) => builder.eq("sessionId", session._id).eq("statusMessageId", messageId).eq("viewerIdentityKey", payload.identityKey)).unique();
          if (!existing) await ctx.db.insert("statusObservations", { businessId: business._id, sessionId: session._id, statusMessageId: messageId, viewerIdentityKey: payload.identityKey, observedAt: payload.eventAt, expiresAt: event.expiresAt });
        } else {
          const existing = await ctx.db.query("deliveryReceipts").withIndex("by_session_message", (builder) => builder.eq("sessionId", session._id).eq("messageId", messageId)).unique();
          const deliveredAt = existing?.deliveredAt === undefined ? payload.eventAt : Math.min(existing.deliveredAt, payload.eventAt);
          const readAt = payload.state === "delivered" ? existing?.readAt : Math.min(existing?.readAt ?? payload.eventAt, payload.eventAt);
          if (existing) await ctx.db.patch(existing._id, { deliveredAt, ...(readAt !== undefined ? { readAt } : {}) });
          else await ctx.db.insert("deliveryReceipts", { businessId: business._id, sessionId: session._id, messageId, identityKey: payload.identityKey, deliveredAt, ...(readAt !== undefined ? { readAt } : {}), expiresAt: event.expiresAt });
        }
      }
    } else if (payload.kind === "connection") {
      // Connection state and QR artifacts are applied synchronously by enqueue
      // so clients do not wait for this background event processor.
    }
    await ctx.db.patch(event._id, { state: payload.kind === "ignored" ? "ignored" : "processed", payload: undefined, completedAt: Date.now(), errorCode: payload.kind === "ignored" ? payload.reason : undefined });
    logEvent("event_processed", { correlationId: event.correlationId, businessId: event.businessId, eventId: event._id, attempt: event.attempts });
    return null;
  },
});

export const failEvent = internalMutation({
  args: { eventId: v.id("inboundEvents"), attempt: v.number(), jitterMs: v.number() }, returns: v.null(),
  handler: async (ctx, args) => {
    const event = await ctx.db.get(args.eventId);
    if (!event || event.state !== "processing" || event.attempts !== args.attempt) return null;
    const exhausted = event.attempts >= (event.retryLimit ?? foundationPolicy().retryAttempts) || event.expiresAt <= Date.now();
    const delay = Math.min(300000, foundationPolicy().retryBaseMs * 2 ** (event.attempts - 1)) + Math.max(0, Math.min(args.jitterMs, foundationPolicy().retryBaseMs));
    const scheduledId = exhausted ? undefined : await ctx.scheduler.runAfter(delay, internal.ingestion.runEvent, { eventId: event._id });
    await ctx.db.patch(event._id, { state: exhausted ? "dead_letter" : "pending", errorCode: "EVENT_PROCESSING_FAILED", dueAt: Date.now() + delay, ...(scheduledId ? { scheduledId } : {}) });
    logEvent(exhausted ? "event_dead_letter" : "event_retry", { correlationId: event.correlationId, businessId: event.businessId, eventId: event._id, attempt: event.attempts, code: "EVENT_PROCESSING_FAILED" });
    return null;
  },
});

export const runEvent = internalAction({
  args: { eventId: v.id("inboundEvents") }, returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const event: Infer<typeof eventDocument> | null = await ctx.runMutation(internal.ingestion.claimEvent, args);
    if (!event) return null;
    try {
      await ctx.runMutation(internal.ingestion.applyEvent, { eventId: event._id, attempt: event.attempts });
    } catch {
      await ctx.runMutation(internal.ingestion.failEvent, { eventId: event._id, attempt: event.attempts, jitterMs: Math.floor(Math.random() * foundationPolicy().retryBaseMs) });
    }
    return null;
  },
});
