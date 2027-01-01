
import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { eventFields, sessionFields, supportCategory, supportSeverity, supportStatus } from "./lib/validators";
import { billingBenefits, billingCouponMode, billingDiscountKind, billingInterval, billingPlan, billingPlanContent, billingPolicy, refundState } from "./lib/billingValidators";
import { catalogAvailability, catalogItemKind, catalogMedia, catalogQuoteMode, catalogVariant } from "./lib/catalog";

export default defineSchema({
  businesses: defineTable({
    foundationVersion: v.optional(v.number()),
    timezone: v.optional(v.string()),
    killSwitch: v.optional(v.boolean()),
    messageRetentionDays: v.optional(v.number()),
    disclosureVersion: v.optional(v.string()),
    name: v.string(),
    ownerId: v.string(), // Clerk user ID or similar
    assistantAdminPhones: v.optional(v.array(v.string())),
    whatsappMode: v.optional(v.union(v.literal("official"), v.literal("unofficial"))),
    whatsappStatus: v.union(v.literal("disconnected"), v.literal("connected"), v.literal("error"), v.literal("pending")),
    connectionDetails: v.optional(v.any()), // Tokens or Whapi instance details
    qrCode: v.optional(v.string()), // Base64 QR code for Unofficlal mode
    pairingCode: v.optional(v.string()), // 8-char code for link-by-phone
    workerSessionId: v.optional(v.string()), // ID of the worker owning this connection
    lastHistorySyncAt: v.optional(v.number()),
    lastHistorySyncCount: v.optional(v.number()),
    lastHistorySyncWindowHours: v.optional(v.number()),
    industry: v.optional(v.string()),
    onboardingStep: v.number(),
    // Evolution Go integration
    evolutionInstanceName: v.optional(v.string()),
    evolutionInstanceId: v.optional(v.string()),
    // Automation configuration
    averageOrderValue: v.optional(v.number()),
    responseWindowMinutes: v.optional(v.number()),
    followUpTemplate: v.optional(v.string()),
    followUpCooldownMinutes: v.optional(v.number()),
    dailySuggestionCap: v.optional(v.number()),
    followUpWorkHoursEnabled: v.optional(v.boolean()),
    followUpWorkHoursStart: v.optional(v.number()),
    followUpWorkHoursEnd: v.optional(v.number()),
    followUpQuietHoursEnabled: v.optional(v.boolean()),
    followUpQuietHoursStart: v.optional(v.number()),
    followUpQuietHoursEnd: v.optional(v.number()),
    followUpAiEnabled: v.optional(v.boolean()),
    // Zero-configuration follow-ups are on unless the owner explicitly turns
    // them off. The AI Assistant switch remains the master authorization.
    followUpsAutomaticEnabled: v.optional(v.boolean()),
    stalledOpportunityMinutes: v.optional(v.number()),
    paymentReminderMinutes: v.optional(v.number()),
    attributionWindowDays: v.optional(v.number()),
    statusViewerListEnabled: v.optional(v.boolean()),
    automatedSendingRequested: v.optional(v.boolean()),
    // First-launch assistant controls. These are separate from the legacy
    // automation fields so consent is explicit and can be revoked instantly.
    customerAutoReplyEnabled: v.optional(v.boolean()),
    groupAutoReplyEnabled: v.optional(v.boolean()),
    assistantConsentAt: v.optional(v.number()),
    businessSystemPrompt: v.optional(v.string()),
    businessSystemPromptUpdatedAt: v.optional(v.number()),
    businessSystemPromptGeneratedAt: v.optional(v.number()),
    leadQualificationEnabled: v.optional(v.boolean()),
    leadQualificationCriteria: v.optional(v.string()),
    leadQualificationRequiredFields: v.optional(v.array(v.union(
      v.literal("need"),
      v.literal("budget"),
      v.literal("location"),
      v.literal("timeline"),
      v.literal("readiness"),
    ))),
    lastDirectorySyncAt: v.optional(v.number()),
    // Status-to-Cash: template used when nudging a status viewer who never DMs.
    // Supports the placeholder [Customer Name].
    viewedNoDmTemplate: v.optional(v.string()),
    // AI configuration
    aiEnabled: v.optional(v.boolean()),
    aiProcessingEpoch: v.optional(v.number()),
    aiProcessingEnabledAt: v.optional(v.number()),
    // Deprecated: model selection is now deployment-level via Convex env vars.
    aiLlmModel: v.optional(v.string()),
    aiVisionModel: v.optional(v.string()),

    // ── AI Behaviour (owner-facing, plain-language settings) ──
    // "How should the assistant sound?"
    aiTone: v.optional(v.union(
      v.literal("friendly"),
      v.literal("professional"),
      v.literal("playful"),
    )),
    aiLanguageStyle: v.optional(v.union(
      v.literal("english"),
      v.literal("pidgin"),
      v.literal("mixed"),
    )),
    aiBusinessContext: v.optional(v.string()), // one-liner about the business (max ~300 chars)

    // "When should the assistant reply?"
    aiWorkHoursEnabled: v.optional(v.boolean()),
    aiWorkHoursStart: v.optional(v.number()), // minutes-since-midnight, e.g. 9*60 = 540
    aiWorkHoursEnd: v.optional(v.number()),   // e.g. 21*60 = 1260

    // "What should the assistant never do?" (guardrails)
    aiNeverQuotePrice: v.optional(v.boolean()),
    aiNeverSendPaymentLink: v.optional(v.boolean()),
    aiNeverOfferDiscount: v.optional(v.boolean()),

    // ── Appointment booking ──
    // Ownership of the slots stays with the business owner; the assistant only
    // offers and confirms times inside these saved rules.
    appointmentsEnabled: v.optional(v.boolean()),
    bookingMinNoticeMinutes: v.optional(v.number()),
    bookingHorizonDays: v.optional(v.number()),
    bookingSlotStepMinutes: v.optional(v.number()),
    bookingMaxPerDay: v.optional(v.number()),
    bookingAutoConfirm: v.optional(v.boolean()),
    bookingRemindersEnabled: v.optional(v.boolean()),
  }).index("by_owner", ["ownerId"])
    .index("by_whatsapp_status", ["whatsappStatus"])
    .index("by_foundation_version", ["foundationVersion"])
    .searchIndex("search_billing_name", { searchField: "name", filterFields: ["foundationVersion"] }),


  customers: defineTable({
    identityKey: v.optional(v.string()),
    firstInboundAt: v.optional(v.number()),
    deletedAt: v.optional(v.number()),
    expiresAt: v.optional(v.number()),
    businessId: v.id("businesses"),
    name: v.optional(v.string()),
    phone: v.string(), // International format or Group JID
    email: v.optional(v.string()),
    isGroup: v.optional(v.boolean()),
    groupMetadata: v.optional(v.object({
      owner: v.optional(v.string()),
      participants: v.array(v.string()),
    })),
    totalValue: v.number(),
    lastInteraction: v.number(),
    lastIntent: v.optional(v.string()), // Added for Status-to-Cash Engine
    leadSource: v.optional(v.union(v.literal("status_view"), v.literal("dm"), v.literal("imported"))),
    funnelStage: v.optional(v.union(
      v.literal("viewer"),
      v.literal("engaged"),
      v.literal("intent"),
      v.literal("order_created"),
      v.literal("awaiting_payment"),
      v.literal("paid"),
      v.literal("lost")
    )),
    lastStatusViewedAt: v.optional(v.number()),
    lastOutboundAt: v.optional(v.number()),
    lastInboundAt: v.optional(v.number()),
    memoryLastAskedTopic: v.optional(v.string()),
    memoryPreferredCategory: v.optional(v.string()),
    memoryLastObjection: v.optional(v.string()),
    memoryIgnoredOffers: v.optional(v.array(v.string())),
    memorySummaryUpdatedAt: v.optional(v.number()),
    communicationState: v.optional(v.union(
      v.literal("unknown"),
      v.literal("service_only"),
      v.literal("marketing_opted_in"),
      v.literal("opted_out"),
    )),
    serviceConsentAt: v.optional(v.number()),
    marketingConsentAt: v.optional(v.number()),
    marketingConsentSource: v.optional(v.string()),
    marketingConsentEvidence: v.optional(v.string()),
    optedOutAt: v.optional(v.number()),
    optOutSource: v.optional(v.string()),
    tags: v.array(v.string()),
  }).index("by_business_phone", ["businessId", "phone"])
    .index("by_business", ["businessId"])
    .index("by_business_last_interaction", ["businessId", "lastInteraction"])
    .index("by_business_funnel_stage", ["businessId", "funnelStage"])
    .index("by_expiry", ["expiresAt"])
    .index("by_business_identity", ["businessId", "identityKey"]),

  contactAliases: defineTable({
    businessId: v.id("businesses"),
    jid: v.string(),
    canonicalJid: v.string(),
    canonicalIdentityKey: v.optional(v.string()),
    name: v.optional(v.string()),
    metaContactAt: v.optional(v.number()),
    updatedAt: v.number(),
  }).index("by_business_jid", ["businessId", "jid"])
    .index("by_business", ["businessId"])
    .index("by_business_canonical", ["businessId", "canonicalJid"]),

  orders: defineTable({
    businessId: v.id("businesses"),
    customerId: v.id("customers"),
    items: v.array(v.object({
      name: v.string(),
      quantity: v.number(),
      price: v.number(),
    })),
    totalAmount: v.number(),
    status: v.union(
      v.literal("pending"),
      v.literal("awaiting_payment"),
      v.literal("paid"),
      v.literal("payment_failed"),
      v.literal("expired"),
      v.literal("processing"),
      v.literal("shipped"),
      v.literal("delivered"),
      v.literal("cancelled")
    ),
    paymentLink: v.optional(v.string()),
    paymentReference: v.optional(v.string()),
    paymentCurrency: v.optional(v.literal("NGN")),
    createdAt: v.number(),
    updatedAt: v.optional(v.number()),
    sourceTaskId: v.optional(v.id("followUpTasks")),
    sourceOpportunityId: v.optional(v.id("communityOpportunities")),
    sourceGroupJid: v.optional(v.string()),
    paidAt: v.optional(v.number()),
    lostAt: v.optional(v.number()),
  }).index("by_business", ["businessId"])
    .index("by_customer", ["customerId"])
    .index("by_source_task", ["sourceTaskId"])
    .index("by_source_opportunity", ["sourceOpportunityId"]),

  inventory: defineTable({
    businessId: v.id("businesses"),
    name: v.string(),
    description: v.optional(v.string()),
    price: v.number(),
    stockCount: v.number(),
    category: v.optional(v.string()),
    imageUrl: v.optional(v.string()),
  }).index("by_business", ["businessId"]),

  interactions: defineTable({
    conversationId: v.optional(v.id("conversations")),
    sessionId: v.optional(v.id("whatsappSessions")),
    providerEventKey: v.optional(v.string()),
    metaHistorical: v.optional(v.boolean()),
    receivedAt: v.optional(v.number()),
    aiProcessingEpoch: v.optional(v.union(v.number(), v.null())),
    expiresAt: v.optional(v.number()),
    manualReviewRequired: v.optional(v.boolean()),
    isGroup: v.optional(v.boolean()),
    wasMentioned: v.optional(v.boolean()),
    participantJid: v.optional(v.string()),
    participantName: v.optional(v.string()),
    classifierLabel: v.optional(v.union(v.literal("buying_signal"), v.literal("inquiry"), v.literal("payment_related"), v.literal("casual_noise"), v.literal("manual_review"))),
    classifierVersion: v.optional(v.string()),
    classifierConfidence: v.optional(v.number()),
    classifierRuleIds: v.optional(v.array(v.string())),
    classifiedAt: v.optional(v.number()),
    businessId: v.id("businesses"),
    customerId: v.id("customers"),
    role: v.union(v.literal("customer"), v.literal("system"), v.literal("owner")),
    content: v.string(),
    timestamp: v.number(),
    intent: v.optional(v.string()),
    // AI classification
    aiClassification: v.optional(v.string()), // AI-determined intent (may differ from keyword)
    aiConfidence: v.optional(v.number()), // 0-1 confidence score from AI
    aiReasoning: v.optional(v.string()), // Brief explanation of why AI classified this way
    imageAnalysis: v.optional(v.string()), // AI vision analysis of attached image
    imageAnalysisState: v.optional(v.union(v.literal("pending"), v.literal("completed"), v.literal("failed"))),
    imageAnalysisErrorCode: v.optional(v.string()),
    aiProcessedAt: v.optional(v.number()), // Timestamp when AI processed this message
    // Media support
    messageType: v.optional(v.union(v.literal("text"), v.literal("image"), v.literal("video"), v.literal("audio"), v.literal("document"), v.literal("location"))),
    mediaUrl: v.optional(v.string()),
    mediaId: v.optional(v.string()), // Convex storage ID
    fileName: v.optional(v.string()),
    matchedKeywords: v.optional(v.array(v.string())), // Keywords that triggered the classification
    whatsappMessageId: v.optional(v.string()), // Unique ID from Baileys
    isEdited: v.optional(v.boolean()),
    transcriptionState: v.optional(v.union(v.literal("pending"), v.literal("completed"), v.literal("failed"))),
    transcript: v.optional(v.string()),
    transcriptLanguage: v.optional(v.string()),
    transcriptConfidence: v.optional(v.number()),
    transcribedAt: v.optional(v.number()),
    transcriptionErrorCode: v.optional(v.string()),
    assistantDispatchId: v.optional(v.id("assistantDispatches")),
    // Set on owner-role rows that mirror appointment notices, reminders, or
    // deterministic booking replies. These rows can be derived from Google
    // Calendar free/busy data, so they are kept out of every AI and
    // intelligence pipeline.
    appointmentDerived: v.optional(v.boolean()),
    appointmentId: v.optional(v.id("appointments")),
  }).index("by_business", ["businessId"])
    .index("by_customer", ["customerId"])
    .index("by_customer_timestamp", ["customerId", "timestamp"])
    .index("by_whatsapp_id", ["whatsappMessageId"])
    .index("by_business_event", ["businessId", "providerEventKey"])
    .index("by_conversation", ["conversationId", "timestamp"])
    .index("by_expiry", ["expiresAt"]),

  statuses: defineTable({
    businessId: v.id("businesses"),
    sender: v.string(),
    content: v.optional(v.string()),
    mediaId: v.optional(v.string()),
    mediaType: v.optional(v.string()),
    timestamp: v.number(),
    expiresAt: v.number(),
    whatsappMessageId: v.optional(v.string()),
  }).index("by_business", ["businessId"])
    .index("by_whatsapp_id", ["whatsappMessageId"]),

  statusViews: defineTable({
    businessId: v.id("businesses"),
    statusId: v.optional(v.id("statuses")), // Can be empty if we don't have the status synced yet
    whatsappStatusId: v.string(),
    viewerPhone: v.string(),
    timestamp: v.number(),
  }).index("by_business", ["businessId"])
    .index("by_status", ["whatsappStatusId"]),

  automations: defineTable({
    businessId: v.id("businesses"),
    name: v.string(),
    ruleType: v.union(
      v.literal("viewed_no_dm"),
      v.literal("asked_no_order"),
      v.literal("awaiting_payment"),
      v.literal("reopen_conversation")
    ),
    audienceCriteria: v.any(),
    templateId: v.id("messageTemplates"),
    cooldownMinutes: v.number(),
    quietHoursStart: v.optional(v.number()),
    quietHoursEnd: v.optional(v.number()),
    perContactDailyCap: v.optional(v.number()),
    dailySendCap: v.optional(v.number()),
    isActive: v.boolean(),
    createdAt: v.number(),
  }).index("by_business", ["businessId"]),

  followUpTasks: defineTable({
    businessId: v.id("businesses"),
    customerId: v.id("customers"),
    reason: v.union(
      v.literal("buying_signal"),
      v.literal("viewed_no_dm"),
      v.literal("asked_no_order"),
      v.literal("awaiting_payment")
    ),
    dueAt: v.number(),
    status: v.union(v.literal("pending"), v.literal("done"), v.literal("skipped"), v.literal("cancelled")),
    scheduledFunctionId: v.optional(v.string()),
    createdAt: v.number(),
    opportunityId: v.optional(v.id("missedRevenueOpportunities")),
    conversationId: v.optional(v.id("conversations")),
    triggerInteractionId: v.optional(v.id("interactions")),
    triggerAt: v.optional(v.number()),
    conversationRevision: v.optional(v.number()),
    journeyStage: v.optional(v.union(v.literal("viewer"), v.literal("engaged"), v.literal("intent"), v.literal("order_created"), v.literal("awaiting_payment"), v.literal("paid"), v.literal("lost"))),
    draftText: v.optional(v.string()),
    draftSource: v.optional(v.union(v.literal("template"), v.literal("ai"))),
    draftVersion: v.optional(v.string()),
    draftHash: v.optional(v.string()),
    aiState: v.optional(v.union(v.literal("disabled"), v.literal("pending"), v.literal("applied"), v.literal("fallback"))),
    // Automatic follow-up lifecycle. `none` is the historical suggest-first
    // task; `scheduled` waits for availability; `drafted` holds validated text;
    // `dispatching` has an assistant dispatch reserved; `sent`/`suppressed`
    // record how the task ended without seller action.
    autoState: v.optional(v.union(v.literal("none"), v.literal("scheduled"), v.literal("drafted"), v.literal("dispatching"), v.literal("sent"), v.literal("suppressed"))),
    autoDispatchId: v.optional(v.id("assistantDispatches")),
    autoScheduledId: v.optional(v.id("_scheduled_functions")),
    autoScheduledAt: v.optional(v.number()),
    autoSentAt: v.optional(v.number()),
    autoSkippedReason: v.optional(v.string()),
    guardrailCode: v.optional(v.string()),
    availableAt: v.optional(v.number()),
    expiresAt: v.optional(v.number()),
    cancelledAt: v.optional(v.number()),
    cancellationReason: v.optional(v.string()),
    completedAt: v.optional(v.number()),
    policySnapshot: v.optional(v.object({
      timezone: v.string(),
      cooldownMinutes: v.number(),
      dailyCap: v.number(),
      workHoursEnabled: v.boolean(),
      workHoursStart: v.number(),
      workHoursEnd: v.number(),
      quietHoursEnabled: v.boolean(),
      quietHoursStart: v.number(),
      quietHoursEnd: v.number(),
    })),
    actionKey: v.optional(v.string()),
    orderId: v.optional(v.id("orders")),
    manuallySentAt: v.optional(v.number()),
    sellerApprovedDraftHash: v.optional(v.string()),
    outcome: v.optional(v.union(v.literal("won"), v.literal("lost"))),
    outcomeAt: v.optional(v.number()),
    estimatedValue: v.optional(v.number()),
    priorityScore: v.optional(v.number()),
    reasonSnapshot: v.optional(v.string()),
  }).index("by_business_due", ["businessId", "dueAt"])
    .index("by_business", ["businessId"])
    .index("by_customer_reason", ["customerId", "reason"])
    .index("by_customer_status", ["customerId", "status", "createdAt"])
    .index("by_customer", ["customerId"])
    .index("by_status", ["status"])
    .index("by_opportunity", ["opportunityId"])
    .index("by_trigger_interaction", ["triggerInteractionId"])
    .index("by_customer_status_trigger", ["customerId", "status", "triggerAt"])
    .index("by_business_status_available", ["businessId", "status", "availableAt"])
    .index("by_business_available", ["businessId", "availableAt"])
    .index("by_business_action_key", ["businessId", "actionKey"])
    .index("by_business_auto_due", ["businessId", "autoState", "autoScheduledAt"])
    .index("by_auto_due", ["autoState", "autoScheduledAt"])
    .index("by_expiry", ["expiresAt"]),

  messageTemplates: defineTable({
    businessId: v.id("businesses"),
    name: v.string(),
    type: v.union(
      v.literal("price_list"),
      v.literal("checkout"),
      v.literal("payment_reminder"),
      v.literal("reopen_conversation")
    ),
    body: v.string(),
    isActive: v.boolean(),
    createdAt: v.number(),
  }).index("by_business", ["businessId"])
    .index("by_business_type", ["businessId", "type"]),

  automationRuns: defineTable({
    businessId: v.id("businesses"),
    automationId: v.optional(v.id("automations")),
    segment: v.string(),
    templateId: v.id("messageTemplates"),
    mode: v.union(v.literal("manual"), v.literal("scheduled")),
    scheduledAt: v.optional(v.number()),
    executedAt: v.optional(v.number()),
    status: v.union(v.literal("pending"), v.literal("running"), v.literal("completed"), v.literal("failed")),
    sentCount: v.number(),
    createdAt: v.number(),
  }).index("by_business_status", ["businessId", "status"])
    .index("by_business", ["businessId"])
    .index("by_scheduled_status", ["status", "scheduledAt"]),

  actionOutcomes: defineTable({
    businessId: v.id("businesses"),
    customerId: v.id("customers"),
    status: v.union(v.literal("sent"), v.literal("replied"), v.literal("won"), v.literal("lost")),
    actionType: v.string(),
    suggestedMessage: v.string(),
    initialIntent: v.optional(v.string()),
    scoreAtSend: v.number(),
    estimatedValue: v.number(),
    sentAt: v.number(),
    repliedAt: v.optional(v.number()),
    closedAt: v.optional(v.number()),
    outcomeValue: v.optional(v.number()),
  }).index("by_business_sent", ["businessId", "sentAt"])
    .index("by_business", ["businessId"])
    .index("by_customer_status", ["customerId", "status"]),

  sellerActionEvents: defineTable({
    businessId: v.id("businesses"),
    customerId: v.id("customers"),
    taskId: v.optional(v.id("followUpTasks")),
    orderId: v.optional(v.id("orders")),
    type: v.union(v.literal("manual_send_claim"), v.literal("task_skipped"), v.literal("order_created"), v.literal("order_status_changed"), v.literal("outcome_won"), v.literal("outcome_lost")),
    idempotencyKey: v.string(),
    value: v.optional(v.number()),
    at: v.number(),
  }).index("by_business_time", ["businessId", "at"])
    .index("by_business", ["businessId"])
    .index("by_idempotency", ["businessId", "idempotencyKey"])
    .index("by_customer_time", ["customerId", "at"])
    .index("by_task_time", ["taskId", "at"]),

  revenueAttributions: defineTable({
    businessId: v.id("businesses"),
    customerId: v.id("customers"),
    taskId: v.id("followUpTasks"),
    orderId: v.id("orders"),
    opportunityId: v.id("missedRevenueOpportunities"),
    manualSentAt: v.number(),
    orderWonAt: v.number(),
    windowDays: v.number(),
    claimedValue: v.number(),
    confirmedValue: v.number(),
    evidenceLevel: v.literal("seller_recorded"),
    state: v.union(v.literal("claimed"), v.literal("rejected"), v.literal("reversed")),
    reason: v.string(),
    createdAt: v.number(),
  }).index("by_business_time", ["businessId", "createdAt"])
    .index("by_business", ["businessId"])
    .index("by_order", ["orderId"])
    .index("by_task", ["taskId"])
    .index("by_customer", ["customerId"]),


  aiActivityLog: defineTable({
    businessId: v.id("businesses"),
    type: v.union(
      v.literal("classification"),    // AI classified a message
      v.literal("image_analysis"),     // AI analyzed an image
      v.literal("smart_reply"),        // AI generated a follow-up reply
      v.literal("intent_upgrade"),     // AI upgraded keyword classification
      v.literal("error")              // AI processing failed (logged for debugging)
    ),
    interactionId: v.optional(v.id("interactions")),
    customerId: v.optional(v.id("customers")),
    customerName: v.optional(v.string()),
    summary: v.string(), // Human-readable summary of what AI did
    details: v.optional(v.string()), // JSON details (model used, tokens, etc.)
    model: v.string(), // Which model was used
    confidence: v.optional(v.number()),
    timestamp: v.number(),
  }).index("by_business_time", ["businessId", "timestamp"])
    .index("by_business", ["businessId"]),

  // ── Groups & Communities the owner has opted the AI into ──
  // By default the assistant stays silent in ALL group chats. A group only
  // becomes "AI-managed" when the owner flips it on from the settings screen.
  managedGroups: defineTable({
    businessId: v.id("businesses"),
    groupJid: v.string(),               // e.g. 12036...@g.us
    groupName: v.optional(v.string()),
    memberCount: v.optional(v.number()),
    // Owner's role in the group as reported by WhatsApp. We only surface
    // groups where the connected number is owner/admin by default.
    role: v.optional(v.union(
      v.literal("owner"),
      v.literal("admin"),
      v.literal("member"),
    )),
    // Owner-controlled toggle. false = assistant stays silent in this group.
    isEnabled: v.boolean(),
    // If true, assistant only replies when it's tagged/mentioned (safer default
    // for community groups). If false, assistant replies to any buying signal.
    mentionOnly: v.optional(v.boolean()),
    governanceMode: v.optional(v.union(
      v.literal("watch"),
      v.literal("suggest"),
      v.literal("mentions"),
      v.literal("common_questions"),
      v.literal("custom"),
    )),
    allowPrivateHandoff: v.optional(v.boolean()),
    customInstructions: v.optional(v.string()),
    // Metadata refresh
    lastRefreshedAt: v.optional(v.number()),
    enabledAt: v.optional(v.number()),
    updatedAt: v.optional(v.number()),
    addedAt: v.number(),
  }).index("by_business_group", ["businessId", "groupJid"])
    .index("by_business", ["businessId"])
    .index("by_business_enabled", ["businessId", "isEnabled"]),

  // Durable at-most-once assistant dispatch ledger. A dispatch that reaches
  // `submitting` is never automatically retried: provider timeouts are kept as
  // `unknown` so uncertainty cannot create duplicate WhatsApp replies.
  assistantDispatches: defineTable({
    businessId: v.id("businesses"),
    interactionId: v.id("interactions"),
    customerId: v.id("customers"),
    sessionId: v.id("whatsappSessions"),
    metaGeneration: v.optional(v.number()),
    metaRequestKey: v.optional(v.string()),
    metaCheckAt: v.optional(v.number()),
    metaDeliveryState: v.optional(v.union(v.literal("sent"), v.literal("delivered"), v.literal("read"), v.literal("failed"))),
    metaDeliveryAt: v.optional(v.number()),
    target: v.string(),
    isGroup: v.boolean(),
    content: v.string(),
    kind: v.optional(v.union(v.literal("assistant_reply"), v.literal("owner_rescue"), v.literal("seller_reply"), v.literal("follow_up"))),
    // Set when the reply quoted a catalogue item's price. The dispatch gate
    // revalidates this before the generated amount is allowed out.
    catalogItemId: v.optional(v.id("catalogItems")),
    // Set when the reply asked to send a catalogue item's saved photos/video.
    // Media is re-read from the item at submit time so removed assets never go out.
    catalogMediaItemId: v.optional(v.id("catalogItems")),
    // The catalogue item a deterministic reply was about, even when neither a
    // price nor media was sent. Lets "Can I see pictures?" resolve to it.
    catalogContextItemId: v.optional(v.id("catalogItems")),
    ownerRescueId: v.optional(v.id("ownerRescueRequests")),
    followUpTaskId: v.optional(v.id("followUpTasks")),
    qualificationQuestionField: v.optional(v.union(
      v.literal("need"),
      v.literal("budget"),
      v.literal("location"),
      v.literal("timeline"),
      v.literal("readiness"),
    )),
    // Deterministic appointment/reminder dispatches are excluded from AI
    // context and downstream intelligence capture.
    appointmentDerived: v.optional(v.boolean()),
    appointmentId: v.optional(v.id("appointments")),
    // Telemetry for the actual provider/model that generated this dispatch.
    aiProvider: v.optional(v.string()),
    aiModel: v.optional(v.string()),
    aiFallbackUsed: v.optional(v.boolean()),
    aiLatencyMs: v.optional(v.number()),
    state: v.union(
      v.literal("reserved"),
      v.literal("submitting"),
      v.literal("accepted"),
      v.literal("failed"),
      v.literal("unknown"),
      v.literal("cancelled"),
    ),
    attempts: v.number(),
    providerMessageId: v.optional(v.string()),
    errorCode: v.optional(v.string()),
    duplicateOfDispatchId: v.optional(v.id("assistantDispatches")),
    duplicateDetectedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_interaction", ["interactionId"])
    .index("by_business_meta_request", ["businessId", "metaRequestKey"])
    .index("by_meta_check", ["metaCheckAt"])
    .index("by_customer_kind", ["customerId", "kind"])
    .index("by_business", ["businessId"])
    .index("by_state_updated", ["state", "updatedAt"])
    .index("by_owner_rescue", ["ownerRescueId", "createdAt"])
    .index("by_business_time", ["businessId", "createdAt"])
    .index("by_business_target_time", ["businessId", "target", "createdAt"])
    .index("by_business_provider_message", ["businessId", "providerMessageId"])
    .index("by_duplicate_detected", ["duplicateDetectedAt"]),

  dailySnapshots: defineTable({
    businessId: v.id("businesses"),
    date: v.string(), // "YYYY-MM-DD"
    statusesPosted: v.number(),
    totalViews: v.number(),
    uniqueViewers: v.number(),
    dmsStarted: v.number(),
    ordersCreated: v.number(),
    paymentsClosed: v.number(),
    revenueCollected: v.number(),
    followUpsSent: v.number(),
    revenueRecovered: v.number(),
    hotLeads: v.number(),
    coldViewers: v.number(),
    lostOpportunities: v.number(),
  }).index("by_business_date", ["businessId", "date"])
    .index("by_business", ["businessId"]),

  disconnectionAlerts: defineTable({

    businessId: v.id("businesses"),
    detectedAt: v.number(),
    resolvedAt: v.optional(v.number()),
    status: v.union(v.literal("active"), v.literal("resolved"), v.literal("dismissed")),
    notifiedAt: v.optional(v.number()), // When the in-app notification was shown
    durationMinutes: v.optional(v.number()), // How long disconnected before detected
  }).index("by_business_status", ["businessId", "status"])
    .index("by_business", ["businessId"])
    .index("by_business_detected", ["businessId", "detectedAt"]),

  users: defineTable({
    name: v.optional(v.string()),
    email: v.optional(v.string()),
    emailVerified: v.optional(v.number()),
    image: v.optional(v.string()),
    password: v.optional(v.string()), // Added for Credentials provider
    googleSubject: v.optional(v.string()),
    credentialVersion: v.optional(v.number()),
  })
    .index("by_email", ["email"])
    .index("by_google_subject_and_email", ["googleSubject", "email"]),

  accounts: defineTable({
    userId: v.id("users"),
    type: v.string(),
    provider: v.string(),
    providerAccountId: v.string(),
    refresh_token: v.optional(v.string()),
    access_token: v.optional(v.string()),
    expires_at: v.optional(v.number()),
    token_type: v.optional(v.string()),
    scope: v.optional(v.string()),
    id_token: v.optional(v.string()),
    session_state: v.optional(v.string()),
  })
    .index("by_provider_and_provider_account_id", ["provider", "providerAccountId"])
    .index("by_userId", ["userId"]),

  sessions: defineTable({
    userId: v.id("users"),
    expires: v.number(),
    sessionToken: v.string(),
  })
    .index("by_sessionToken", ["sessionToken"])
    .index("by_userId", ["userId"]),

  verificationTokens: defineTable({
    identifier: v.string(),
    token: v.string(),
    expires: v.number(),
  }).index("by_identifier_and_token", ["identifier", "token"]),

  browserSessions: defineTable({
    userId: v.id("users"), subject: v.string(), credentialVersion: v.number(),
    authenticatedAt: v.number(), expiresAt: v.number(), adminVerifiedAt: v.optional(v.number()), adminFactorFingerprint: v.optional(v.string()),
  }).index("by_user", ["userId"]).index("by_expiry", ["expiresAt"]),

  authEmailChallenges: defineTable({
    email: v.string(), userId: v.optional(v.id("users")),
    purpose: v.union(v.literal("signup"), v.literal("reset")), tokenHash: v.string(), sealedToken: v.string(),
    requestedAt: v.number(), expiresAt: v.number(),
  }).index("by_email_purpose", ["email", "purpose"]).index("by_token", ["tokenHash"]).index("by_expiry", ["expiresAt"]),

  adminFactors: defineTable({
    subject: v.string(), lastStep: v.number(),
  }).index("by_subject", ["subject"]),

  adminDeletionApprovals: defineTable({
    businessId: v.id("businesses"), businessName: v.string(), requestedBy: v.string(),
    expiresAt: v.number(), approvedBy: v.optional(v.string()), claimUntil: v.optional(v.number()),
    requesterFingerprint: v.optional(v.string()), approverFingerprint: v.optional(v.string()),
  }).index("by_business", ["businessId"]).index("by_expiry", ["expiresAt"]),

  whatsappSessions: defineTable(sessionFields)
    .index("by_business", ["businessId"])
    .index("by_provider", ["providerInstanceId"])
    .index("by_meta_waba", ["meta.wabaId"])
    .index("by_health_due", ["nextHealthAt"])
    .index("by_disconnect_due", ["state", "disconnectDueAt"]),
  inboundEvents: defineTable(eventFields)
    .index("by_session_key", ["sessionId", "eventKey"])
    .index("by_business", ["businessId"])
    .index("by_business_identity", ["businessId", "identityKey"])
    .index("by_business_state", ["businessId", "state", "receivedAt"])
    .index("by_due", ["state", "dueAt"])
    .index("by_expiry", ["expiresAt"]),
  conversations: defineTable({
    businessId: v.id("businesses"), customerId: v.id("customers"), identityKey: v.string(),
    revision: v.number(), lastEventAt: v.number(), lastInboundAt: v.optional(v.number()),
    lastOwnerAt: v.optional(v.number()), messageCount: v.number(),
    metaInboundAt: v.optional(v.number()), metaInboundGeneration: v.optional(v.number()),
    metaInboundId: v.optional(v.id("interactions")),
    // Durable model history lives in the Agent component. This optional link is
    // additive so existing production conversations remain valid.
    agentThreadId: v.optional(v.string()),
    // Per-conversation AI pause. Stops automated replies, follow-ups, media AI,
    // qualification, and intelligence capture while keeping messages syncing.
    aiPaused: v.optional(v.boolean()),
    aiPausedSource: v.optional(v.union(v.literal("manual"), v.literal("auto_non_business"))),
    aiPausedReason: v.optional(v.string()),
    aiPausedAt: v.optional(v.number()),
    // Manual owner override prevents automatic non-business detection from
    // fighting an owner who explicitly turned AI back on for a chat.
    aiManualOverride: v.optional(v.boolean()),
  }).index("by_business_identity", ["businessId", "identityKey"])
    .index("by_business_activity", ["businessId", "lastEventAt"])
    .index("by_customer", ["customerId"]),
  communityOpportunities: defineTable({
    businessId: v.id("businesses"),
    customerId: v.id("customers"),
    conversationId: v.id("conversations"),
    interactionId: v.id("interactions"),
    sourceType: v.union(v.literal("group"), v.literal("direct")),
    sourceGroupJid: v.optional(v.string()),
    sourceGroupName: v.optional(v.string()),
    participantJid: v.optional(v.string()),
    participantName: v.optional(v.string()),
    category: v.union(v.literal("opportunity"), v.literal("question"), v.literal("complaint"), v.literal("commitment")),
    state: v.union(v.literal("open"), v.literal("in_progress"), v.literal("won"), v.literal("lost"), v.literal("dismissed")),
    urgency: v.union(v.literal("low"), v.literal("normal"), v.literal("high")),
    confidence: v.number(),
    evidenceText: v.string(),
    reason: v.string(),
    suggestedNextStep: v.string(),
    demandTopic: v.optional(v.string()),
    privateHandoffState: v.optional(v.union(v.literal("not_needed"), v.literal("suggested"), v.literal("consented"), v.literal("declined"), v.literal("completed"))),
    privateHandoffConsentAt: v.optional(v.number()),
    privateHandoffConsentInteractionId: v.optional(v.id("interactions")),
    assignedTo: v.optional(v.string()),
    dueAt: v.optional(v.number()),
    outcomeValue: v.optional(v.number()),
    orderId: v.optional(v.id("orders")),
    createdAt: v.number(),
    updatedAt: v.number(),
    closedAt: v.optional(v.number()),
  }).index("by_interaction", ["interactionId"])
    .index("by_business", ["businessId"])
    .index("by_business_state_updated", ["businessId", "state", "updatedAt"])
    .index("by_business_source_created", ["businessId", "sourceType", "createdAt"])
    .index("by_business_group_created", ["businessId", "sourceGroupJid", "createdAt"])
    .index("by_customer_state", ["customerId", "state", "updatedAt"])
    .index("by_order", ["orderId"]),
  handoffEvents: defineTable({
    businessId: v.id("businesses"),
    opportunityId: v.id("communityOpportunities"),
    interactionId: v.id("interactions"),
    state: v.union(v.literal("consented"), v.literal("declined"), v.literal("completed")),
    evidenceText: v.string(),
    recordedAt: v.number(),
  }).index("by_opportunity_time", ["opportunityId", "recordedAt"])
    .index("by_business", ["businessId"])
    .index("by_business_time", ["businessId", "recordedAt"]),
  knowledgeSuggestions: defineTable({
    businessId: v.id("businesses"),
    interactionId: v.id("interactions"),
    opportunityId: v.optional(v.id("communityOpportunities")),
    question: v.string(),
    suggestedFact: v.string(),
    evidenceText: v.string(),
    state: v.union(v.literal("pending"), v.literal("approved"), v.literal("rejected")),
    createdAt: v.number(),
    reviewedAt: v.optional(v.number()),
  }).index("by_business_state_created", ["businessId", "state", "createdAt"])
    .index("by_business", ["businessId"])
    .index("by_interaction", ["interactionId"]),
  privacySuppressions: defineTable({
    businessId: v.id("businesses"), identityKey: v.string(), createdAt: v.number(),
  }).index("by_business_identity", ["businessId", "identityKey"])
    .index("by_business", ["businessId"]),
  legalAcceptances: defineTable({
    subject: v.string(),
    businessId: v.optional(v.id("businesses")),
    document: v.union(v.literal("terms"), v.literal("privacy"), v.literal("dpa"), v.literal("billing"), v.literal("acceptable_use")),
    version: v.string(),
    acceptedAt: v.number(),
    acceptanceMethod: v.union(v.literal("account_gate"), v.literal("checkout_gate")),
  }).index("by_subject_document", ["subject", "document", "acceptedAt"])
    .index("by_subject", ["subject", "acceptedAt"])
    .index("by_business", ["businessId"]),
  communicationConsents: defineTable({
    businessId: v.id("businesses"),
    customerId: v.id("customers"),
    identityKey: v.string(),
    scope: v.union(v.literal("service"), v.literal("marketing")),
    state: v.union(v.literal("granted"), v.literal("withdrawn")),
    source: v.union(v.literal("inbound_message"), v.literal("seller_recorded"), v.literal("customer_keyword"), v.literal("imported_evidence")),
    evidence: v.optional(v.string()),
    policyVersion: v.string(),
    recordedBy: v.string(),
    recordedAt: v.number(),
  }).index("by_business_identity_scope_time", ["businessId", "identityKey", "scope", "recordedAt"])
    .index("by_customer_scope_time", ["customerId", "scope", "recordedAt"])
    .index("by_business", ["businessId"]),
  privacyRequests: defineTable({
    businessId: v.id("businesses"),
    requesterType: v.union(v.literal("account_owner"), v.literal("customer")),
    ownerSubject: v.optional(v.string()),
    customerId: v.optional(v.id("customers")),
    identityKey: v.optional(v.string()),
    requestType: v.union(v.literal("access"), v.literal("export"), v.literal("correction"), v.literal("restriction"), v.literal("objection"), v.literal("erasure"), v.literal("account_deletion")),
    status: v.union(v.literal("open"), v.literal("in_progress"), v.literal("completed"), v.literal("rejected")),
    details: v.optional(v.string()),
    requestedAt: v.number(),
    dueAt: v.number(),
    completedAt: v.optional(v.number()),
    resolutionNote: v.optional(v.string()),
  }).index("by_business_status_time", ["businessId", "status", "requestedAt"])
    .index("by_business", ["businessId"])
    .index("by_owner_time", ["ownerSubject", "requestedAt"])
    .index("by_customer_time", ["customerId", "requestedAt"]),
  complianceAudit: defineTable({
    businessId: v.optional(v.id("businesses")),
    actor: v.string(),
    action: v.string(),
    subjectType: v.union(v.literal("account"), v.literal("customer"), v.literal("billing"), v.literal("privacy_request"), v.literal("consent")),
    subjectRef: v.optional(v.string()),
    at: v.number(),
    metadata: v.optional(v.string()),
  }).index("by_business_time", ["businessId", "at"])
    .index("by_business", ["businessId"])
    .index("by_actor_time", ["actor", "at"]),
  deletionJobs: defineTable({
    businessId: v.id("businesses"), customerId: v.id("customers"), requestedAt: v.number(),
    state: v.union(v.literal("pending"), v.literal("done"), v.literal("dead_letter")), completedAt: v.optional(v.number()),
    attempts: v.number(), dueAt: v.number(), scheduledId: v.optional(v.id("_scheduled_functions")), errorCode: v.optional(v.string()),
    aliasCleanupJid: v.optional(v.string()),
  }).index("by_customer", ["customerId"]).index("by_state", ["state", "dueAt"]).index("by_business", ["businessId"]),
  deliveryReceipts: defineTable({
    businessId: v.id("businesses"), sessionId: v.id("whatsappSessions"), messageId: v.string(),
    identityKey: v.string(),
    deliveredAt: v.optional(v.number()), readAt: v.optional(v.number()), expiresAt: v.number(),
  }).index("by_session_message", ["sessionId", "messageId"]).index("by_expiry", ["expiresAt"]).index("by_business_identity", ["businessId", "identityKey"]).index("by_business", ["businessId"]),
  statusObservations: defineTable({
    businessId: v.id("businesses"), sessionId: v.id("whatsappSessions"), statusMessageId: v.string(),
    viewerIdentityKey: v.string(), observedAt: v.number(), expiresAt: v.number(),
  }).index("by_session_status_viewer", ["sessionId", "statusMessageId", "viewerIdentityKey"])
    .index("by_business", ["businessId"])
    .index("by_business_identity", ["businessId", "viewerIdentityKey"])
    .index("by_business_time", ["businessId", "observedAt"])
    .index("by_expiry", ["expiresAt"]),
  metaWebhookIncidents: defineTable({
    wabaId: v.string(),
    phoneId: v.string(),
    kind: v.union(v.literal("unbound"), v.literal("inactive")),
    state: v.optional(v.string()),
    count: v.number(),
    firstSeenAt: v.number(),
    lastSeenAt: v.number(),
    expiresAt: v.number(),
  }).index("by_waba_phone_kind", ["wabaId", "phoneId", "kind"])
    .index("by_last_seen", ["lastSeenAt"])
    .index("by_expiry", ["expiresAt"]),
  foundationAudit: defineTable({
    businessId: v.id("businesses"), kind: v.string(), correlationId: v.string(), at: v.number(),
    code: v.optional(v.string()), expiresAt: v.number(),
  }).index("by_business_time", ["businessId", "at"]).index("by_business", ["businessId"]).index("by_expiry", ["expiresAt"]),
  authAttempts: defineTable({
    key: v.string(), windowStart: v.number(), count: v.number(),
  }).index("by_key", ["key"]).index("by_window", ["windowStart"]),
  businessAiUsage: defineTable({
    businessId: v.id("businesses"),
    kind: v.union(v.literal("prompt_generation"), v.literal("voice_transcription")),
    windowStart: v.number(),
    count: v.number(),
  }).index("by_business_kind", ["businessId", "kind"])
    .index("by_business", ["businessId"]),
  billingPolicies: defineTable({
    key: v.literal("default"), policy: billingPolicy, revision: v.number(),
  }).index("by_key", ["key"]),
  billingPlanBenefits: defineTable({
    plan: billingPlan, benefits: billingBenefits, revision: v.number(),
  }).index("by_plan", ["plan"]),
  billingPlanContent: defineTable({
    plan: billingPlan, content: billingPlanContent, revision: v.number(),
  }).index("by_plan", ["plan"]),
  billingPrices: defineTable({
    plan: billingPlan, billingInterval, amountKobo: v.number(), enabled: v.boolean(), providerPlanCode: v.optional(v.string()), revision: v.number(),
  }).index("by_plan_interval", ["plan", "billingInterval"]),
  billingProviderRates: defineTable({
    key: v.string(), providerPlanCode: v.optional(v.string()), attempt: v.string(), retryAfter: v.number(),
  }).index("by_key", ["key"]),
  billingCoupons: defineTable({
    code: v.string(), plan: billingPlan, billingInterval, kind: billingDiscountKind, discount: v.number(), mode: billingCouponMode,
    enabled: v.boolean(), expiresAt: v.optional(v.number()), maxRedemptions: v.optional(v.number()),
    listAmountKobo: v.number(), amountKobo: v.number(), providerPlanCode: v.optional(v.string()),
    reserved: v.number(), redeemed: v.number(), createdBy: v.string(),
  }).index("by_code", ["code"]),
  billingCouponClaims: defineTable({
    couponId: v.id("billingCoupons"), businessId: v.id("businesses"), reference: v.string(), state: v.union(v.literal("reserved"), v.literal("redeemed")),
  }).index("by_coupon_business", ["couponId", "businessId"]).index("by_business", ["businessId"]),
  billingAdminHistory: defineTable({
    actor: v.string(), label: v.string(), detail: v.string(), businessId: v.optional(v.id("businesses")),
  }).index("by_business", ["businessId"]),
  businessSubscriptions: defineTable({
    businessId: v.id("businesses"),
    provider: v.literal("paystack"),
    plan: v.union(v.literal("starter"), v.literal("growth"), v.literal("scale")),
    billingInterval: v.union(v.literal("monthly"), v.literal("annual")),
    status: v.union(
      v.literal("trialing"),
      v.literal("active"),
      v.literal("past_due"),
      v.literal("cancel_at_period_end"),
      v.literal("cancelled"),
      v.literal("expired"),
      v.literal("incomplete"),
    ),
    providerPlanCode: v.optional(v.string()),
    providerCustomerCode: v.optional(v.string()),
    providerSubscriptionCode: v.optional(v.string()),
    providerEmailTokenCiphertext: v.optional(v.string()),
    providerBindingKey: v.optional(v.string()),
    currency: v.literal("NGN"),
    amountKobo: v.number(),
    benefits: v.optional(billingBenefits),
    scheduledChange: v.optional(v.object({ plan: billingPlan, billingInterval, requestedAt: v.number() })),
    billingMode: v.optional(billingCouponMode),
    complimentary: v.optional(v.object({ plan: billingPlan, benefits: billingBenefits, startsAt: v.number(), endsAt: v.number() })),
    currentPeriodStart: v.optional(v.number()),
    currentPeriodEnd: v.optional(v.number()),
    trialStartedAt: v.optional(v.number()),
    trialEndsAt: v.optional(v.number()),
    graceEndsAt: v.optional(v.number()),
    cancelAtPeriodEnd: v.boolean(),
    cancelledAt: v.optional(v.number()),
    lastPaymentAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_business", ["businessId"])
    .index("by_provider_subscription", ["provider", "providerSubscriptionCode"])
    .index("by_provider_customer", ["provider", "providerCustomerCode"])
    .index("by_provider_binding", ["providerBindingKey"])
    .index("by_complimentary_end", ["complimentary.endsAt"])
    .index("by_status_period_end", ["status", "currentPeriodEnd"])
    .index("by_status_grace_end", ["status", "graceEndsAt"]),
  billingCheckoutIntents: defineTable({
    businessId: v.id("businesses"),
    ownerId: v.string(),
    payerKey: v.optional(v.string()),
    reference: v.string(),
    plan: billingPlan,
    billingInterval,
    providerPlanCode: v.optional(v.string()),
    amountKobo: v.number(),
    benefits: v.optional(billingBenefits),
    couponCode: v.optional(v.string()),
    couponClaimId: v.optional(v.id("billingCouponClaims")),
    billingMode: v.optional(billingCouponMode),
    currency: v.literal("NGN"),
    state: v.union(v.literal("initializing"), v.literal("pending"), v.literal("completed"), v.literal("failed"), v.literal("expired")),
    accessCode: v.optional(v.string()),
    authorizationUrl: v.optional(v.string()),
    createdAt: v.number(),
    expiresAt: v.number(),
    nextReviewAt: v.optional(v.number()),
    completedAt: v.optional(v.number()),
  }).index("by_reference", ["reference"])
    .index("by_business", ["businessId"])
    .index("by_business_created", ["businessId", "createdAt"])
    .index("by_business_state_expiry", ["businessId", "state", "expiresAt"])
    .index("by_payer_state_expiry", ["payerKey", "state", "expiresAt"])
    .index("by_state_expiry", ["state", "expiresAt"])
    .index("by_state_review", ["state", "nextReviewAt"]),
  billingWebhookEvents: defineTable({
    provider: v.literal("paystack"),
    eventDigest: v.string(),
    eventType: v.string(),
    state: v.union(v.literal("processed"), v.literal("ignored"), v.literal("failed"), v.literal("deferred")),
    receivedAt: v.number(),
    processedAt: v.number(),
    businessId: v.optional(v.id("businesses")),
    reference: v.optional(v.string()),
    code: v.optional(v.string()),
    reviewedAt: v.optional(v.number()),
    bindingKey: v.optional(v.string()),
    bindingCreatedAt: v.optional(v.number()),
    bindingExpiresAt: v.optional(v.number()),
    binding: v.optional(v.object({ subscriptionCode: v.string(), amountKobo: v.number(), emailTokenCiphertext: v.string() })),
  }).index("by_provider_digest", ["provider", "eventDigest"])
    .index("by_business", ["businessId"])
    .index("by_state_received", ["state", "receivedAt"])
    .index("by_state_reviewed_received", ["state", "reviewedAt", "receivedAt"])
    .index("by_binding_key_created", ["bindingKey", "bindingCreatedAt"])
    .index("by_binding_subscription", ["binding.subscriptionCode"])
    .index("by_state_binding_expiry", ["state", "bindingExpiresAt"]),
  billingPayments: defineTable({
    businessId: v.id("businesses"),
    provider: v.literal("paystack"),
    reference: v.string(),
    providerTransactionId: v.optional(v.string()),
    amountKobo: v.number(),
    currency: v.literal("NGN"),
    status: v.union(v.literal("success"), v.literal("failed"), v.literal("refunded")),
    channel: v.optional(v.string()),
    couponCode: v.optional(v.string()),
    paidAt: v.optional(v.number()),
    createdAt: v.number(),
  }).index("by_provider_reference", ["provider", "reference"])
    .index("by_provider_transaction", ["provider", "providerTransactionId"])
    .index("by_business", ["businessId"])
    .index("by_business_created", ["businessId", "createdAt"])
    .index("by_status_created", ["status", "createdAt"]),
  billingRefunds: defineTable({
    businessId: v.id("businesses"), paymentId: v.id("billingPayments"), amountKobo: v.number(),
    status: refundState, providerRefundId: v.optional(v.string()), reason: v.optional(v.string()),
    requestKey: v.optional(v.string()), processedAt: v.optional(v.number()), updatedAt: v.number(),
  }).index("by_payment", ["paymentId"])
    .index("by_provider_id", ["providerRefundId"])
    .index("by_request", ["requestKey"])
    .index("by_status_processed", ["status", "processedAt"])
    .index("by_business_status", ["businessId", "status"])
    .index("by_business", ["businessId"]),
  billingDisputes: defineTable({
    businessId: v.id("businesses"), paymentId: v.id("billingPayments"), providerDisputeId: v.string(),
    status: v.string(), amountKobo: v.optional(v.number()), updatedAt: v.number(),
  }).index("by_provider_id", ["providerDisputeId"])
    .index("by_payment", ["paymentId"])
    .index("by_business", ["businessId"])
    .index("by_updated", ["updatedAt"]),
  billingUsagePeriods: defineTable({
    businessId: v.id("businesses"),
    periodStart: v.number(),
    periodEnd: v.number(),
    metric: v.literal("assisted_conversation"),
    quantity: v.number(),
    updatedAt: v.number(),
  }).index("by_business_metric_period", ["businessId", "metric", "periodStart"])
    .index("by_business", ["businessId"]),
  billingUsageConversations: defineTable({
    businessId: v.id("businesses"),
    conversationId: v.id("conversations"),
    periodStart: v.number(),
    firstAssistedAt: v.number(),
  }).index("by_business_period_conversation", ["businessId", "periodStart", "conversationId"])
    .index("by_business", ["businessId"])
    .index("by_business_period", ["businessId", "periodStart"]),
  foundationMigrations: defineTable({
    version: v.number(), state: v.union(v.literal("running"), v.literal("done")),
    cursor: v.optional(v.string()), processed: v.number(), updatedAt: v.number(),
  }).index("by_version", ["version"]),
  missedRevenueOpportunities: defineTable({
    businessId: v.id("businesses"), customerId: v.id("customers"), conversationId: v.id("conversations"), interactionId: v.id("interactions"),
    classifierVersion: v.string(), classifierConfidence: v.number(), ruleIds: v.array(v.string()),
    triggerAt: v.number(), responseWindowMinutes: v.number(), dueAt: v.number(), conversationRevision: v.optional(v.number()),
    state: v.union(v.literal("pending"), v.literal("missed"), v.literal("answered"), v.literal("cancelled")),
    answeredAt: v.optional(v.number()), scheduledId: v.optional(v.id("_scheduled_functions")), expiresAt: v.number(),
  }).index("by_interaction", ["interactionId"])
    .index("by_business", ["businessId"])
    .index("by_business_state_due", ["businessId", "state", "dueAt"])
    .index("by_state_due", ["state", "dueAt"])
    .index("by_conversation_state", ["conversationId", "state", "triggerAt"])
    .index("by_customer", ["customerId"])
    .index("by_expiry", ["expiresAt"]),
  messageLabels: defineTable({
    businessId: v.id("businesses"), customerId: v.id("customers"), interactionId: v.id("interactions"),
    label: v.union(v.literal("buying_signal"), v.literal("inquiry"), v.literal("payment_related"), v.literal("casual_noise"), v.literal("manual_review")),
    predictedLabel: v.optional(v.union(v.literal("buying_signal"), v.literal("inquiry"), v.literal("payment_related"), v.literal("casual_noise"), v.literal("manual_review"))),
    messageType: v.optional(v.string()),
    language: v.optional(v.union(v.literal("english"), v.literal("pidgin"), v.literal("mixed"), v.literal("other"))),
    evidenceTags: v.optional(v.array(v.union(v.literal("voice_note"), v.literal("product_image"), v.literal("payment_receipt"), v.literal("ambiguous_language")))),
    sellerVertical: v.optional(v.string()),
    labeledBy: v.string(), labeledAt: v.number(),
  }).index("by_interaction", ["interactionId"])
    .index("by_business", ["businessId"])
    .index("by_business_time", ["businessId", "labeledAt"])
    .index("by_labeled_at", ["labeledAt"])
    .index("by_customer", ["customerId"]),

  businessKnowledge: defineTable({
    businessId: v.id("businesses"),
    title: v.string(),
    kind: v.union(
      v.literal("business_fact"),
      v.literal("product"),
      v.literal("price"),
      v.literal("inventory"),
      v.literal("delivery"),
      v.literal("payment"),
      v.literal("returns"),
      v.literal("warranty"),
      v.literal("policy"),
      v.literal("faq"),
    ),
    content: v.string(),
    sourceType: v.union(v.literal("owner"), v.literal("system_prompt"), v.literal("catalog"), v.literal("integration"), v.literal("conversation")),
    sourceRef: v.optional(v.string()),
    status: v.union(v.literal("active"), v.literal("needs_review"), v.literal("archived")),
    confidence: v.number(),
    effectiveAt: v.number(),
    expiresAt: v.optional(v.number()),
    verifiedAt: v.optional(v.number()),
    verifiedBy: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_business_status_updated", ["businessId", "status", "updatedAt"])
    .index("by_business", ["businessId"])
    .index("by_business_kind_status", ["businessId", "kind", "status"])
    .index("by_business_source", ["businessId", "sourceType", "sourceRef"]),

  catalogItems: defineTable({
    businessId: v.id("businesses"),
    kind: catalogItemKind,
    name: v.string(),
    // Alternate names, pidgin spellings, and common misspellings customers use.
    aliases: v.array(v.string()),
    category: v.optional(v.string()),
    description: v.optional(v.string()),
    priceKobo: v.optional(v.number()),
    priceNote: v.optional(v.string()),
    variants: v.array(catalogVariant),
    availability: catalogAvailability,
    stockCount: v.optional(v.number()),
    // "auto" lets the assistant quote `priceKobo` without asking the owner.
    // "owner_only" answers product questions but routes the amount to the owner.
    quoteMode: catalogQuoteMode,
    media: v.array(catalogMedia),
    isActive: v.boolean(),
    sortOrder: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_business_sort", ["businessId", "sortOrder"])
    .index("by_business_active_sort", ["businessId", "isActive", "sortOrder"])
    .index("by_business", ["businessId"]),

  // Questions the catalogue could not answer. Kept per wording so the owner can
  // see demand for a missing product instead of each rescue disappearing.
  catalogGaps: defineTable({
    businessId: v.id("businesses"),
    queryKey: v.string(),
    query: v.string(),
    status: v.union(v.literal("open"), v.literal("converted"), v.literal("dismissed")),
    count: v.number(),
    lastCustomerId: v.optional(v.id("customers")),
    lastConversationId: v.optional(v.id("conversations")),
    lastInteractionId: v.optional(v.id("interactions")),
    firstSeenAt: v.number(),
    lastSeenAt: v.number(),
  }).index("by_business_status_seen", ["businessId", "status", "lastSeenAt"])
    .index("by_business_key", ["businessId", "queryKey"])
    .index("by_business", ["businessId"]),

  customerMemories: defineTable({
    businessId: v.id("businesses"),
    customerId: v.id("customers"),
    key: v.string(),
    value: v.string(),
    category: v.union(v.literal("preference"), v.literal("identity"), v.literal("purchase"), v.literal("delivery"), v.literal("support"), v.literal("relationship")),
    sourceInteractionId: v.optional(v.id("interactions")),
    state: v.union(v.literal("observed"), v.literal("verified"), v.literal("disputed"), v.literal("forgotten")),
    confidence: v.number(),
    lastObservedAt: v.number(),
    verifiedAt: v.optional(v.number()),
    approvedValue: v.optional(v.string()),
    expiresAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_customer_state_updated", ["customerId", "state", "updatedAt"])
    .index("by_business", ["businessId"])
    .index("by_customer_key", ["customerId", "key"])
    .index("by_business_state_updated", ["businessId", "state", "updatedAt"]),

  conversationCommitments: defineTable({
    businessId: v.id("businesses"),
    customerId: v.id("customers"),
    conversationId: v.id("conversations"),
    sourceInteractionId: v.id("interactions"),
    actor: v.union(v.literal("customer"), v.literal("business")),
    kind: v.union(v.literal("follow_up"), v.literal("stock_check"), v.literal("price_check"), v.literal("payment"), v.literal("delivery"), v.literal("refund"), v.literal("replacement"), v.literal("appointment"), v.literal("other")),
    summary: v.string(),
    dueAt: v.optional(v.number()),
    state: v.union(v.literal("open"), v.literal("completed"), v.literal("cancelled"), v.literal("overdue")),
    confidence: v.number(),
    assignedTo: v.optional(v.string()),
    completionInteractionId: v.optional(v.id("interactions")),
    createdAt: v.number(),
    updatedAt: v.number(),
    completedAt: v.optional(v.number()),
  }).index("by_business_state_due", ["businessId", "state", "dueAt"])
    .index("by_business", ["businessId"])
    .index("by_state_due", ["state", "dueAt"])
    .index("by_customer_state_updated", ["customerId", "state", "updatedAt"])
    .index("by_source_interaction", ["sourceInteractionId"])
    .index("by_conversation_state", ["conversationId", "state", "createdAt"]),

  paymentProofs: defineTable({
    businessId: v.id("businesses"),
    customerId: v.id("customers"),
    conversationId: v.id("conversations"),
    interactionId: v.id("interactions"),
    orderId: v.optional(v.id("orders")),
    mediaId: v.optional(v.string()),
    mediaUrl: v.optional(v.string()),
    extractedAmount: v.optional(v.number()),
    extractedReference: v.optional(v.string()),
    extractedBeneficiary: v.optional(v.string()),
    extractedPaidAt: v.optional(v.number()),
    duplicateFingerprint: v.optional(v.string()),
    receiptState: v.union(v.literal("received"), v.literal("unreadable"), v.literal("review_required"), v.literal("rejected"), v.literal("matched")),
    verificationState: v.union(v.literal("not_started"), v.literal("pending"), v.literal("verified"), v.literal("not_found"), v.literal("mismatch"), v.literal("unavailable")),
    verificationProvider: v.optional(v.string()),
    verificationReason: v.optional(v.string()),
    verifiedAt: v.optional(v.number()),
    verifiedPaymentKey: v.optional(v.string()),
    verifiedReference: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_interaction", ["interactionId"])
    .index("by_business", ["businessId"])
    .index("by_business_verification_updated", ["businessId", "verificationState", "updatedAt"])
    .index("by_customer_created", ["customerId", "createdAt"])
    .index("by_business_verified_reference", ["businessId", "verifiedReference"])
    .index("by_verified_payment_key", ["verifiedPaymentKey"])
    .index("by_business_fingerprint", ["businessId", "duplicateFingerprint"]),

  commerceExceptions: defineTable({
    businessId: v.id("businesses"),
    customerId: v.id("customers"),
    conversationId: v.id("conversations"),
    interactionId: v.id("interactions"),
    orderId: v.optional(v.id("orders")),
    kind: v.union(v.literal("complaint"), v.literal("delay"), v.literal("out_of_stock"), v.literal("payment_failure"), v.literal("wrong_item"), v.literal("damaged_item"), v.literal("refund"), v.literal("return"), v.literal("warranty"), v.literal("delivery_fee"), v.literal("incorrect_information"), v.literal("other")),
    severity: v.union(v.literal("low"), v.literal("normal"), v.literal("high"), v.literal("critical")),
    state: v.union(v.literal("open"), v.literal("waiting_on_business"), v.literal("waiting_on_customer"), v.literal("resolved"), v.literal("dismissed")),
    summary: v.string(),
    proposedResolution: v.optional(v.string()),
    approvedResolution: v.optional(v.string()),
    ownerQuestion: v.optional(v.string()),
    dueAt: v.optional(v.number()),
    resolutionInteractionId: v.optional(v.id("interactions")),
    createdAt: v.number(),
    updatedAt: v.number(),
    resolvedAt: v.optional(v.number()),
  }).index("by_business_state_severity", ["businessId", "state", "severity"])
    .index("by_business", ["businessId"])
    .index("by_customer_state_updated", ["customerId", "state", "updatedAt"])
    .index("by_interaction", ["interactionId"]),

  ownerRescueRequests: defineTable({
    businessId: v.id("businesses"),
    customerId: v.id("customers"),
    conversationId: v.id("conversations"),
    interactionId: v.id("interactions"),
    exceptionId: v.optional(v.id("commerceExceptions")),
    reason: v.union(v.literal("missing_fact"), v.literal("conflicting_fact"), v.literal("policy_approval"), v.literal("discount_approval"), v.literal("payment_review"), v.literal("complaint"), v.literal("high_risk"), v.literal("other")),
    question: v.string(),
    customerHoldingReply: v.string(),
    contextSummary: v.string(),
    state: v.union(v.literal("open"), v.literal("sending"), v.literal("answered"), v.literal("delivery_unknown"), v.literal("expired"), v.literal("cancelled")),
    ownerAnswer: v.optional(v.string()),
    deliveryError: v.optional(v.string()),
    answeredAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
    expiresAt: v.number(),
  }).index("by_business_state_created", ["businessId", "state", "createdAt"])
    .index("by_business", ["businessId"])
    .index("by_interaction", ["interactionId"])
    .index("by_customer_state", ["customerId", "state", "createdAt"]),

  negotiationPolicies: defineTable({
    businessId: v.id("businesses"),
    name: v.string(),
    scope: v.union(v.literal("all"), v.literal("category"), v.literal("product")),
    scopeRef: v.optional(v.string()),
    minimumPrice: v.optional(v.number()),
    maximumDiscountPercent: v.number(),
    freeDeliveryThreshold: v.optional(v.number()),
    allowedBundles: v.array(v.string()),
    requireApprovalBelow: v.optional(v.number()),
    isActive: v.boolean(),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_business_active_scope", ["businessId", "isActive", "scope"])
    .index("by_business", ["businessId"]),

  leadQualifications: defineTable({
    businessId: v.id("businesses"),
    customerId: v.id("customers"),
    conversationId: v.id("conversations"),
    status: v.union(v.literal("qualifying"), v.literal("qualified"), v.literal("not_qualified"), v.literal("opted_out"), v.literal("stalled")),
    answers: v.array(v.object({
      field: v.union(v.literal("need"), v.literal("budget"), v.literal("location"), v.literal("timeline"), v.literal("readiness")),
      value: v.string(),
      confidence: v.number(),
      sourceInteractionId: v.id("interactions"),
      updatedAt: v.number(),
    })),
    missingFields: v.array(v.union(v.literal("need"), v.literal("budget"), v.literal("location"), v.literal("timeline"), v.literal("readiness"))),
    questionAttempts: v.array(v.object({
      field: v.union(v.literal("need"), v.literal("budget"), v.literal("location"), v.literal("timeline"), v.literal("readiness")),
      count: v.number(),
      lastAskedAt: v.number(),
    })),
    score: v.number(),
    fitState: v.union(v.literal("fit"), v.literal("uncertain"), v.literal("not_fit")),
    fitConfidence: v.number(),
    fitReason: v.optional(v.string()),
    lastAssessedInteractionId: v.id("interactions"),
    lastQuestionField: v.optional(v.union(v.literal("need"), v.literal("budget"), v.literal("location"), v.literal("timeline"), v.literal("readiness"))),
    lastQuestionAt: v.optional(v.number()),
    qualifiedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_conversation", ["conversationId"])
    .index("by_business", ["businessId"])
    .index("by_customer_updated", ["customerId", "updatedAt"])
    .index("by_business_status_updated", ["businessId", "status", "updatedAt"]),

  conversationOutcomes: defineTable({
    businessId: v.id("businesses"),
    customerId: v.id("customers"),
    conversationId: v.id("conversations"),
    outcome: v.union(v.literal("paid"), v.literal("booked"), v.literal("qualified"), v.literal("abandoned"), v.literal("lost_price"), v.literal("lost_stock"), v.literal("lost_delivery"), v.literal("resolved_support"), v.literal("unresolved_support")),
    value: v.optional(v.number()),
    objection: v.optional(v.string()),
    decisiveInteractionId: v.optional(v.id("interactions")),
    sourceCampaignId: v.optional(v.string()),
    sourceAdSetId: v.optional(v.string()),
    sourceAdId: v.optional(v.string()),
    sourceCreativeId: v.optional(v.string()),
    recordedBy: v.union(v.literal("system"), v.literal("owner"), v.literal("integration")),
    occurredAt: v.number(),
    createdAt: v.number(),
  }).index("by_business_occurred", ["businessId", "occurredAt"])
    .index("by_business", ["businessId"])
    .index("by_occurred", ["occurredAt"])
    .index("by_business_outcome_occurred", ["businessId", "outcome", "occurredAt"])
    .index("by_conversation_occurred", ["conversationId", "occurredAt"])
    .index("by_ad_occurred", ["businessId", "sourceAdId", "occurredAt"]),

  businessProductMetrics: defineTable({
    businessId: v.id("businesses"),
    businessCreatedAt: v.number(),
    firstConnectedAt: v.optional(v.number()),
    firstUsefulOpportunityAt: v.optional(v.number()),
    firstSuggestedActionAt: v.optional(v.number()),
    firstSuggestedActionCompletedAt: v.optional(v.number()),
    automationOptInAt: v.optional(v.number()),
    demoCompletedAt: v.optional(v.number()),
    demoDismissedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_business", ["businessId"])
    .index("by_created", ["createdAt"])
    .index("by_business_created", ["businessCreatedAt"]),

  businessActivityWeeks: defineTable({
    businessId: v.id("businesses"),
    weekStart: v.number(),
    firstSeenAt: v.number(),
    lastSeenAt: v.number(),
    activityCount: v.number(),
  }).index("by_business_week", ["businessId", "weekStart"])
    .index("by_business", ["businessId"])
    .index("by_week_start", ["weekStart"]),

  responseTimeSamples: defineTable({
    businessId: v.id("businesses"),
    conversationId: v.id("conversations"),
    inboundInteractionId: v.id("interactions"),
    responseInteractionId: v.id("interactions"),
    source: v.union(v.literal("owner"), v.literal("assistant")),
    inboundAt: v.number(),
    responseAt: v.number(),
    responseMs: v.number(),
  }).index("by_response_interaction", ["responseInteractionId"])
    .index("by_inbound_interaction", ["inboundInteractionId"])
    .index("by_business_response", ["businessId", "responseAt"])
    .index("by_business", ["businessId"])
    .index("by_response_at", ["responseAt"]),

  assistantReplyFeedback: defineTable({
    businessId: v.id("businesses"),
    interactionId: v.id("interactions"),
    dispatchId: v.id("assistantDispatches"),
    rating: v.union(v.literal("correct"), v.literal("wrong"), v.literal("unsupported")),
    recordedBy: v.string(),
    recordedAt: v.number(),
  }).index("by_interaction", ["interactionId"])
    .index("by_business", ["businessId"])
    .index("by_business_time", ["businessId", "recordedAt"])
    .index("by_recorded_at", ["recordedAt"]),

  connectionIncidents: defineTable({
    businessId: v.id("businesses"),
    sessionId: v.id("whatsappSessions"),
    status: v.union(v.literal("active"), v.literal("resolved")),
    kind: v.union(v.literal("disconnection"), v.literal("provider_error"), v.literal("health_failure")),
    previousState: v.string(),
    currentState: v.string(),
    code: v.optional(v.string()),
    startedAt: v.number(),
    updatedAt: v.number(),
    resolvedAt: v.optional(v.number()),
  }).index("by_business_status", ["businessId", "status", "startedAt"])
    .index("by_business", ["businessId"])
    .index("by_status_started", ["status", "startedAt"])
    .index("by_started", ["startedAt"]),

  supportRequests: defineTable({
    businessId: v.id("businesses"),
    category: supportCategory,
    severity: supportSeverity,
    status: supportStatus,
    summary: v.string(),
    details: v.string(),
    createdBy: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
    updatedBy: v.optional(v.string()),
    sellerUpdate: v.optional(v.string()),
    resolvedAt: v.optional(v.number()),
  }).index("by_business_status", ["businessId", "status", "createdAt"])
    .index("by_business", ["businessId"])
    .index("by_status_created", ["status", "createdAt"])
    .index("by_created", ["createdAt"]),

  adminAccountDeletionJobs: defineTable({
    approvedBy: v.optional(v.string()),
    cleanupUserId: v.optional(v.id("users")),
    businessId: v.id("businesses"),
    businessName: v.string(),
    ownerId: v.string(),
    requestedBy: v.string(),
    requestedAt: v.number(),
    state: v.union(v.literal("pending"), v.literal("running"), v.literal("done"), v.literal("dead_letter")),
    phase: v.number(),
    deletedRecords: v.number(),
    updatedAt: v.number(),
    completedAt: v.optional(v.number()),
    errorCode: v.optional(v.string()),
    scheduledId: v.optional(v.id("_scheduled_functions")),
  }).index("by_business", ["businessId"])
    .index("by_state_updated", ["state", "updatedAt"]),

  bookingServices: defineTable({
    businessId: v.id("businesses"),
    name: v.string(),
    durationMinutes: v.number(),
    bufferMinutes: v.number(),
    locationType: v.union(v.literal("in_person"), v.literal("phone"), v.literal("video")),
    locationDetail: v.optional(v.string()),
    requiresApproval: v.boolean(),
    isActive: v.boolean(),
    sortOrder: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_business", ["businessId", "sortOrder"])
    .index("by_business_active", ["businessId", "isActive"]),

  bookingAvailability: defineTable({
    businessId: v.id("businesses"),
    weekday: v.number(), // 0 = Sunday, 6 = Saturday, in the business timezone
    startMinute: v.number(),
    endMinute: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_business", ["businessId", "weekday", "startMinute"])
    .index("by_business_weekday", ["businessId", "weekday"]),

  bookingIntegrations: defineTable({
    businessId: v.id("businesses"),
    provider: v.literal("google_calendar"),
    state: v.union(v.literal("connected"), v.literal("disconnected"), v.literal("error")),
    accountEmail: v.optional(v.string()),
    calendarId: v.string(),
    calendarName: v.optional(v.string()),
    refreshTokenCiphertext: v.optional(v.string()),
    accessTokenCiphertext: v.optional(v.string()),
    accessTokenExpiresAt: v.optional(v.number()),
    scope: v.optional(v.string()),
    connectedAt: v.optional(v.number()),
    lastSyncAt: v.optional(v.number()),
    lastError: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_business", ["businessId"]),

  bookingOAuthStates: defineTable({
    stateHash: v.string(),
    businessId: v.id("businesses"),
    ownerId: v.string(),
    expiresAt: v.number(),
    createdAt: v.number(),
  }).index("by_state_hash", ["stateHash"])
    .index("by_expiry", ["expiresAt"])
    .index("by_business", ["businessId"])
    .index("by_business_created", ["businessId", "createdAt"]),

  appointments: defineTable({
    businessId: v.id("businesses"),
    customerId: v.id("customers"),
    conversationId: v.optional(v.id("conversations")),
    serviceId: v.id("bookingServices"),
    sourceInteractionId: v.optional(v.id("interactions")),
    customerName: v.string(),
    customerPhone: v.string(),
    customerEmail: v.optional(v.string()),
    startAt: v.number(),
    endAt: v.number(),
    bufferMinutes: v.number(),
    timezone: v.string(),
    state: v.union(
      v.literal("pending_approval"),
      v.literal("confirmed"),
      v.literal("cancelled_by_customer"),
      v.literal("cancelled_by_owner"),
      v.literal("completed"),
      v.literal("no_show"),
    ),
    source: v.union(v.literal("assistant"), v.literal("owner")),
    createdBy: v.string(),
    googleEventId: v.optional(v.string()),
    googleCalendarId: v.optional(v.string()),
    googleSyncState: v.union(v.literal("pending"), v.literal("synced"), v.literal("failed"), v.literal("skipped")),
    googleSyncError: v.optional(v.string()),
    lastNoticeAt: v.optional(v.number()),
    lastNoticeError: v.optional(v.string()),
    rescheduledFromId: v.optional(v.id("appointments")),
    cancellationReason: v.optional(v.string()),
    cancelledAt: v.optional(v.number()),
    completedAt: v.optional(v.number()),
    notes: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_business", ["businessId"])
    .index("by_business_start", ["businessId", "startAt"])
    .index("by_customer_start", ["customerId", "startAt"])
    .index("by_conversation", ["conversationId", "createdAt"])
    .index("by_state_start", ["businessId", "state", "startAt"])
    .index("by_google_event", ["googleEventId"])
    .index("by_business_updated", ["businessId", "updatedAt"]),

  bookingSessions: defineTable({
    businessId: v.id("businesses"),
    customerId: v.id("customers"),
    conversationId: v.id("conversations"),
    serviceId: v.optional(v.id("bookingServices")),
    state: v.union(
      v.literal("collecting"),
      v.literal("slots_offered"),
      v.literal("awaiting_approval"),
      v.literal("booked"),
      v.literal("expired"),
      v.literal("cancelled"),
    ),
    offeredSlots: v.array(v.object({
      startAt: v.number(),
      endAt: v.number(),
      serviceId: v.id("bookingServices"),
    })),
    requestedFrom: v.optional(v.number()),
    requestedTo: v.optional(v.number()),
    pendingStartAt: v.optional(v.number()),
    pendingEndAt: v.optional(v.number()),
    pendingServiceId: v.optional(v.id("bookingServices")),
    rescheduleFromAppointmentId: v.optional(v.id("appointments")),
    customerEmail: v.optional(v.string()),
    appointmentId: v.optional(v.id("appointments")),
    lastInteractionId: v.optional(v.id("interactions")),
    expiresAt: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_business", ["businessId"])
    .index("by_customer", ["customerId"])
    .index("by_conversation", ["conversationId"])
    .index("by_customer_state", ["customerId", "state", "updatedAt"])
    .index("by_business_updated", ["businessId", "updatedAt"])
    .index("by_expiry", ["expiresAt"]),

  appointmentReminders: defineTable({
    businessId: v.id("businesses"),
    appointmentId: v.id("appointments"),
    customerId: v.id("customers"),
    kind: v.union(v.literal("2h"), v.literal("1h"), v.literal("30m"), v.literal("10m")),
    channel: v.literal("whatsapp"),
    remindAt: v.number(),
    state: v.union(v.literal("pending"), v.literal("sent"), v.literal("failed"), v.literal("skipped")),
    scheduledId: v.optional(v.id("_scheduled_functions")),
    sentAt: v.optional(v.number()),
    errorCode: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_appointment", ["appointmentId", "remindAt"])
    .index("by_business", ["businessId"])
    .index("by_state_remind", ["state", "remindAt"])
    .index("by_business_remind", ["businessId", "remindAt"]),

  // ── AI Availability & Routing Telemetry ──
  // Per-(provider, model, capability) circuit-breaker state shared across all
  // Convex actions. Only written on failures, state transitions, or recovery
  // so healthy traffic incurs zero extra write contention.
  aiProviderHealth: defineTable({
    key: v.string(),
    provider: v.union(
      v.literal("groq"),
      v.literal("openai"),
      v.literal("anthropic"),
      v.literal("gemini"),
      v.literal("openai_compatible"),
    ),
    model: v.string(),
    capability: v.union(v.literal("chat"), v.literal("transcription"), v.literal("vision")),
    state: v.union(v.literal("closed"), v.literal("open"), v.literal("half_open")),
    consecutiveFailures: v.number(),
    windowStartedAt: v.number(),
    windowFailures: v.number(),
    windowRateLimits: v.number(),
    openedAt: v.optional(v.number()),
    openUntil: v.optional(v.number()),
    halfOpenProbeStartedAt: v.optional(v.number()),
    lastErrorCode: v.optional(v.string()),
    lastErrorKind: v.optional(v.string()),
    lastFailureAt: v.optional(v.number()),
    lastSuccessAt: v.optional(v.number()),
    updatedAt: v.number(),
  }).index("by_key", ["key"])
    .index("by_capability_state", ["capability", "state"]),

  // Hourly aggregated invocation metrics (bounded cardinality, TTL-cleaned).
  aiInvocationMetrics: defineTable({
    bucketKey: v.string(),
    hourStart: v.number(),
    provider: v.string(),
    model: v.string(),
    capability: v.union(v.literal("chat"), v.literal("transcription"), v.literal("vision")),
    workload: v.union(
      v.literal("reply"),
      v.literal("qualification"),
      v.literal("followup_draft"),
      v.literal("followup_suggestion"),
      v.literal("prompt_generation"),
      v.literal("transcription"),
      v.literal("vision"),
    ),
    requests: v.number(),
    successes: v.number(),
    failures: v.number(),
    rateLimits: v.number(),
    quotaExhausted: v.number(),
    timeouts: v.number(),
    fallbacks: v.number(),
    shed: v.number(),
    totalLatencyMs: v.number(),
    maxLatencyMs: v.number(),
    promptTokens: v.number(),
    completionTokens: v.number(),
    expiresAt: v.number(),
  }).index("by_bucket_key", ["bucketKey"])
    .index("by_hour", ["hourStart"])
    .index("by_expiry", ["expiresAt"]),
});
