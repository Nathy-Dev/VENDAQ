import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { ConvexError, v } from "convex/values";
import { action, mutation, query, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { adminFactorFingerprint, adminStatus, canDeleteAsAdmin, requireAdmin } from "./lib/adminAuthorization";
import { isAiAssistantEnabled } from "./lib/inboxAi";
import { supportCategory, supportSeverity, supportStatus } from "./lib/validators";
import { subscriptionMayRenew } from "./lib/billingAccess";

const BUSINESS_LIMIT = 500;
const LIST_LIMIT = 100;
const EVENT_LIMIT = 100;
const DAY_MS = 86_400_000;

const businessStatus = v.union(
  v.literal("disconnected"),
  v.literal("connected"),
  v.literal("error"),
  v.literal("pending"),
);

const subscriptionStatus = v.union(
  v.literal("trialing"),
  v.literal("active"),
  v.literal("past_due"),
  v.literal("cancel_at_period_end"),
  v.literal("cancelled"),
  v.literal("expired"),
  v.literal("incomplete"),
);

const businessSummary = v.object({
  id: v.id("businesses"),
  name: v.string(),
  ownerId: v.string(),
  industry: v.union(v.string(), v.null()),
  whatsappStatus: businessStatus,
  onboardingStep: v.number(),
  createdAt: v.number(),
  lastHistorySyncAt: v.union(v.number(), v.null()),
  assistantEnabled: v.boolean(),
  plan: v.string(),
  subscriptionStatus: v.string(),
  currentPeriodEnd: v.union(v.number(), v.null()),
  sessionState: v.union(v.string(), v.null()),
  sessionLastHealthAt: v.union(v.number(), v.null()),
});

const statuses = ["connected", "disconnected", "pending", "error"] as const;
const subscriptionStatuses = ["trialing", "active", "past_due", "cancel_at_period_end", "cancelled", "expired", "incomplete"] as const;

async function businessesByStatus(ctx: QueryCtx, status: (typeof statuses)[number], limit = BUSINESS_LIMIT) {
  return await ctx.db
    .query("businesses")
    .withIndex("by_whatsapp_status", (builder) => builder.eq("whatsappStatus", status))
    .order("desc")
    .take(limit);
}

async function subscriptionsByStatus(ctx: QueryCtx, status: (typeof subscriptionStatuses)[number], limit = BUSINESS_LIMIT) {
  return await ctx.db
    .query("businessSubscriptions")
    .withIndex("by_status_period_end", (builder) => builder.eq("status", status))
    .order("desc")
    .take(limit);
}

function startOfDay(timestamp: number) {
  const date = new Date(timestamp);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

function planMrr(subscription: Doc<"businessSubscriptions">, now: number) {
  const renewing = subscription.status === "active" && (subscription.currentPeriodEnd ?? 0) > now
    || subscription.status === "past_due" && (subscription.graceEndsAt ?? 0) > now;
  if (!renewing || !subscriptionMayRenew(subscription)) return 0;
  return subscription.billingInterval === "annual" ? Math.round(subscription.amountKobo / 12) : subscription.amountKobo;
}

export const access = query({
  args: {},
  returns: v.object({ isAdmin: v.boolean(), configured: v.boolean(), canDelete: v.boolean(), needsMfa: v.boolean(), needsSignIn: v.boolean(), deletionFresh: v.boolean() }),
  handler: adminStatus,
});

export const overview = query({
  args: { rangeDays: v.number() },
  returns: v.object({
    generatedAt: v.number(),
    rangeDays: v.number(),
    dataComplete: v.boolean(),
    businesses: v.object({ total: v.number(), connected: v.number(), disconnected: v.number(), pending: v.number(), error: v.number(), newInRange: v.number() }),
    subscriptions: v.object({ active: v.number(), trialing: v.number(), pastDue: v.number(), cancelling: v.number(), mrrKobo: v.number() }),
    revenue: v.object({ grossKobo: v.number(), refundedKobo: v.number(), netKobo: v.number(), successfulPayments: v.number() }),
    operations: v.object({ deadLetters: v.number(), failedWebhooks: v.number(), paidOutcomes: v.number(), qualifiedOutcomes: v.number() }),
    revenueTrend: v.array(v.object({ day: v.number(), grossKobo: v.number(), payments: v.number() })),
  }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const rangeDays = Math.min(90, Math.max(7, Math.floor(args.rangeDays)));
    const now = Date.now();
    const since = startOfDay(now) - (rangeDays - 1) * DAY_MS;
    const [businessGroups, subscriptionGroups, successful, refunded, refunds, deadLetters, failedWebhooks, outcomes] = await Promise.all([
      Promise.all(statuses.map((status) => businessesByStatus(ctx, status))),
      Promise.all(subscriptionStatuses.map((status) => subscriptionsByStatus(ctx, status))),
      ctx.db.query("billingPayments").withIndex("by_status_created", (builder) => builder.eq("status", "success").gte("createdAt", since)).order("desc").take(BUSINESS_LIMIT),
      ctx.db.query("billingPayments").withIndex("by_status_created", (builder) => builder.eq("status", "refunded").gte("createdAt", since)).order("desc").take(BUSINESS_LIMIT),
      ctx.db.query("billingRefunds").withIndex("by_status_processed", (builder) => builder.eq("status", "processed").gte("processedAt", since)).order("desc").take(BUSINESS_LIMIT),
      ctx.db.query("inboundEvents").withIndex("by_due", (builder) => builder.eq("state", "dead_letter")).order("desc").take(EVENT_LIMIT),
      ctx.db.query("billingWebhookEvents").withIndex("by_state_received", (builder) => builder.eq("state", "failed").gte("receivedAt", since)).order("desc").take(EVENT_LIMIT),
      ctx.db.query("conversationOutcomes").withIndex("by_occurred", (builder) => builder.gte("occurredAt", since)).order("desc").take(BUSINESS_LIMIT),
    ]);
    const businesses = businessGroups.flat();
    const subscriptions = subscriptionGroups.flat();
    const grossKobo = [...successful, ...refunded].reduce((sum, payment) => sum + payment.amountKobo, 0);
    const refundedKobo = [...refunded, ...refunds].reduce((sum, payment) => sum + payment.amountKobo, 0);
    const trend = new Map<number, { grossKobo: number; payments: number }>();
    for (let index = 0; index < rangeDays; index += 1) trend.set(since + index * DAY_MS, { grossKobo: 0, payments: 0 });
    for (const payment of [...successful, ...refunded]) {
      const day = startOfDay(payment.createdAt);
      const entry = trend.get(day);
      if (entry) trend.set(day, { grossKobo: entry.grossKobo + payment.amountKobo, payments: entry.payments + 1 });
    }
    return {
      generatedAt: now,
      rangeDays,
      dataComplete: [...businessGroups, ...subscriptionGroups, successful, refunded, refunds, outcomes].every((records) => records.length < BUSINESS_LIMIT)
        && deadLetters.length < EVENT_LIMIT && failedWebhooks.length < EVENT_LIMIT,
      businesses: {
        total: businesses.length,
        connected: businessGroups[0].length,
        disconnected: businessGroups[1].length,
        pending: businessGroups[2].length,
        error: businessGroups[3].length,
        newInRange: businesses.filter((business) => business._creationTime >= since).length,
      },
      subscriptions: {
        trialing: subscriptionGroups[0].length,
        active: subscriptionGroups[1].length,
        pastDue: subscriptionGroups[2].length,
        cancelling: subscriptionGroups[3].length,
        mrrKobo: subscriptions.reduce((sum, subscription) => sum + planMrr(subscription, now), 0),
      },
      revenue: { grossKobo, refundedKobo, netKobo: grossKobo - refundedKobo, successfulPayments: successful.length + refunded.length },
      operations: {
        deadLetters: deadLetters.length,
        failedWebhooks: failedWebhooks.length,
        paidOutcomes: outcomes.filter((outcome) => outcome.outcome === "paid").length,
        qualifiedOutcomes: outcomes.filter((outcome) => outcome.outcome === "qualified").length,
      },
      revenueTrend: [...trend.entries()].map(([day, value]) => ({ day, ...value })),
    };
  },
});

export const businesses = query({
  args: {},
  returns: v.object({ dataComplete: v.boolean(), businesses: v.array(businessSummary) }),
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const groups = await Promise.all(statuses.map((status) => businessesByStatus(ctx, status, LIST_LIMIT)));
    const records = groups.flat().sort((a, b) => b._creationTime - a._creationTime).slice(0, LIST_LIMIT);
    const summaries = await Promise.all(records.map(async (business) => {
      const [subscription, session] = await Promise.all([
        ctx.db.query("businessSubscriptions").withIndex("by_business", (builder) => builder.eq("businessId", business._id)).unique(),
        ctx.db.query("whatsappSessions").withIndex("by_business", (builder) => builder.eq("businessId", business._id)).unique(),
      ]);
      return {
        id: business._id,
        name: business.name,
        ownerId: business.ownerId,
        industry: business.industry ?? null,
        whatsappStatus: business.whatsappStatus,
        onboardingStep: business.onboardingStep,
        createdAt: business._creationTime,
        lastHistorySyncAt: business.lastHistorySyncAt ?? null,
        assistantEnabled: isAiAssistantEnabled(business),
        plan: subscription?.plan ?? "free",
        subscriptionStatus: subscription?.status ?? "none",
        currentPeriodEnd: subscription?.currentPeriodEnd ?? null,
        sessionState: session?.state ?? null,
        sessionLastHealthAt: session?.lastHealthAt ?? null,
      };
    }));
    return { dataComplete: !groups.some((group) => group.length === LIST_LIMIT), businesses: summaries };
  },
});

export const businessDetail = query({
  args: { businessId: v.id("businesses") },
  returns: v.union(v.null(), v.object({
    business: businessSummary,
    counts: v.object({ customers: v.number(), conversations: v.number(), orders: v.number(), paidOrders: v.number(), openExceptions: v.number(), openRescues: v.number() }),
    latestOrders: v.array(v.object({ id: v.id("orders"), totalAmount: v.number(), status: v.string(), createdAt: v.number() })),
  })),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const business = await ctx.db.get(args.businessId);
    if (!business) return null;
    const [subscription, session, customers, conversations, orders, openExceptions, openRescues] = await Promise.all([
      ctx.db.query("businessSubscriptions").withIndex("by_business", (builder) => builder.eq("businessId", business._id)).unique(),
      ctx.db.query("whatsappSessions").withIndex("by_business", (builder) => builder.eq("businessId", business._id)).unique(),
      ctx.db.query("customers").withIndex("by_business_last_interaction", (builder) => builder.eq("businessId", business._id)).take(BUSINESS_LIMIT),
      ctx.db.query("conversations").withIndex("by_business_activity", (builder) => builder.eq("businessId", business._id)).take(BUSINESS_LIMIT),
      ctx.db.query("orders").withIndex("by_business", (builder) => builder.eq("businessId", business._id)).order("desc").take(BUSINESS_LIMIT),
      ctx.db.query("commerceExceptions").withIndex("by_business_state_severity", (builder) => builder.eq("businessId", business._id).eq("state", "open")).take(BUSINESS_LIMIT),
      ctx.db.query("ownerRescueRequests").withIndex("by_business_state_created", (builder) => builder.eq("businessId", business._id).eq("state", "open")).take(BUSINESS_LIMIT),
    ]);
    return {
      business: {
        id: business._id, name: business.name, ownerId: business.ownerId, industry: business.industry ?? null,
        whatsappStatus: business.whatsappStatus, onboardingStep: business.onboardingStep, createdAt: business._creationTime,
        lastHistorySyncAt: business.lastHistorySyncAt ?? null, assistantEnabled: isAiAssistantEnabled(business),
        plan: subscription?.plan ?? "free", subscriptionStatus: subscription?.status ?? "none", currentPeriodEnd: subscription?.currentPeriodEnd ?? null,
        sessionState: session?.state ?? null, sessionLastHealthAt: session?.lastHealthAt ?? null,
      },
      counts: { customers: customers.length, conversations: conversations.length, orders: orders.length, paidOrders: orders.filter((order) => order.status === "paid").length, openExceptions: openExceptions.length, openRescues: openRescues.length },
      latestOrders: orders.slice(0, 8).map((order) => ({ id: order._id, totalAmount: order.totalAmount, status: order.status, createdAt: order.createdAt })),
    };
  },
});

export const operations = query({
  args: {},
  returns: v.object({
    unhealthyBusinesses: v.array(v.object({ id: v.id("businesses"), name: v.string(), status: businessStatus, sessionState: v.union(v.string(), v.null()), lastHealthAt: v.union(v.number(), v.null()), lastError: v.union(v.string(), v.null()), updatedAt: v.union(v.number(), v.null()) })),
    deadLetters: v.array(v.object({ id: v.id("inboundEvents"), businessId: v.id("businesses"), businessName: v.string(), attempts: v.number(), errorCode: v.union(v.string(), v.null()), receivedAt: v.number(), dueAt: v.number() })),
    failedWebhooks: v.array(v.object({ id: v.id("billingWebhookEvents"), businessId: v.union(v.id("businesses"), v.null()), businessName: v.string(), eventType: v.string(), code: v.union(v.string(), v.null()), receivedAt: v.number() })),
    unknownDispatches: v.array(v.object({ id: v.id("assistantDispatches"), businessId: v.id("businesses"), businessName: v.string(), target: v.string(), errorCode: v.union(v.string(), v.null()), createdAt: v.number() })),
    duplicateDispatches: v.array(v.object({ id: v.id("assistantDispatches"), businessId: v.id("businesses"), businessName: v.string(), providerMessageId: v.union(v.string(), v.null()), detectedAt: v.number() })),
    activeIncidents: v.array(v.object({ id: v.id("connectionIncidents"), businessId: v.id("businesses"), businessName: v.string(), kind: v.string(), code: v.union(v.string(), v.null()), startedAt: v.number() })),
    openSupportRequests: v.array(v.object({ id: v.id("supportRequests"), businessId: v.id("businesses"), businessName: v.string(), category: v.string(), severity: v.string(), summary: v.string(), createdAt: v.number() })),
  }),
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const [disconnected, pending, errors, deadLetters, failedWebhooks, unknownDispatches, duplicateDispatches, activeIncidents, openSupportRequests] = await Promise.all([
      businessesByStatus(ctx, "disconnected", 40),
      businessesByStatus(ctx, "pending", 40),
      businessesByStatus(ctx, "error", 40),
      ctx.db.query("inboundEvents").withIndex("by_due", (builder) => builder.eq("state", "dead_letter")).order("desc").take(40),
      ctx.db.query("billingWebhookEvents").withIndex("by_state_received", (builder) => builder.eq("state", "failed")).order("desc").take(40),
      ctx.db.query("assistantDispatches").withIndex("by_state_updated", (builder) => builder.eq("state", "unknown")).order("desc").take(40),
      ctx.db.query("assistantDispatches").withIndex("by_duplicate_detected", (builder) => builder.gte("duplicateDetectedAt", 0)).order("desc").take(40),
      ctx.db.query("connectionIncidents").withIndex("by_status_started", (builder) => builder.eq("status", "active")).order("desc").take(40),
      ctx.db.query("supportRequests").withIndex("by_status_created", (builder) => builder.eq("status", "open")).order("desc").take(40),
    ]);
    const unknown = unknownDispatches;
    const unhealthy = [...errors, ...pending, ...disconnected].slice(0, 60);
    const unhealthyBusinesses = await Promise.all(unhealthy.map(async (business) => {
      const session = await ctx.db.query("whatsappSessions").withIndex("by_business", (builder) => builder.eq("businessId", business._id)).unique();
      return { id: business._id, name: business.name, status: business.whatsappStatus, sessionState: session?.state ?? null, lastHealthAt: session?.lastHealthAt ?? null, lastError: session?.lastError ?? null, updatedAt: session?.updatedAt ?? null };
    }));
    const businessIds = new Set<Id<"businesses">>();
    for (const event of deadLetters) businessIds.add(event.businessId);
    for (const event of failedWebhooks) if (event.businessId) businessIds.add(event.businessId);
    for (const dispatch of [...unknown, ...duplicateDispatches]) businessIds.add(dispatch.businessId);
    for (const incident of activeIncidents) businessIds.add(incident.businessId);
    for (const request of openSupportRequests) businessIds.add(request.businessId);
    const names = new Map<Id<"businesses">, string>();
    await Promise.all([...businessIds].map(async (id) => {
      const business = await ctx.db.get(id);
      names.set(id, business?.name ?? "Deleted business");
    }));
    return {
      unhealthyBusinesses,
      deadLetters: deadLetters.map((event) => ({ id: event._id, businessId: event.businessId, businessName: names.get(event.businessId) ?? "Unknown business", attempts: event.attempts, errorCode: event.errorCode ?? null, receivedAt: event.receivedAt, dueAt: event.dueAt })),
      failedWebhooks: failedWebhooks.map((event) => ({ id: event._id, businessId: event.businessId ?? null, businessName: event.businessId ? names.get(event.businessId) ?? "Unknown business" : "Unmatched event", eventType: event.eventType, code: event.code ?? null, receivedAt: event.receivedAt })),
      unknownDispatches: unknown.map((dispatch) => ({ id: dispatch._id, businessId: dispatch.businessId, businessName: names.get(dispatch.businessId) ?? "Unknown business", target: dispatch.target, errorCode: dispatch.errorCode ?? null, createdAt: dispatch.createdAt })),
      duplicateDispatches: duplicateDispatches.map((dispatch) => ({ id: dispatch._id, businessId: dispatch.businessId, businessName: names.get(dispatch.businessId) ?? "Unknown business", providerMessageId: dispatch.providerMessageId ?? null, detectedAt: dispatch.duplicateDetectedAt ?? dispatch.updatedAt })),
      activeIncidents: activeIncidents.map((incident) => ({ id: incident._id, businessId: incident.businessId, businessName: names.get(incident.businessId) ?? "Unknown business", kind: incident.kind, code: incident.code ?? null, startedAt: incident.startedAt })),
      openSupportRequests: openSupportRequests.map((request) => ({ id: request._id, businessId: request.businessId, businessName: names.get(request.businessId) ?? "Unknown business", category: request.category, severity: request.severity, summary: request.summary, createdAt: request.createdAt })),
    };
  },
});

export const supportRequests = query({
  args: { status: supportStatus, paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(v.object({
    id: v.id("supportRequests"), businessName: v.string(), category: supportCategory, severity: supportSeverity,
    status: supportStatus, summary: v.string(), details: v.string(), sellerUpdate: v.union(v.string(), v.null()), createdAt: v.number(), updatedAt: v.number(),
  })),
  handler: async (ctx, { status, paginationOpts }) => {
    await requireAdmin(ctx);
    if (!Number.isSafeInteger(paginationOpts.numItems) || paginationOpts.numItems < 1 || paginationOpts.numItems > 25) throw new ConvexError({ code: "INVALID_SUPPORT_PAGE_SIZE" });
    const result = await ctx.db.query("supportRequests").withIndex("by_status_created", (index) => index.eq("status", status))
      .order(status === "resolved" ? "desc" : "asc").paginate({ ...paginationOpts, maximumRowsRead: 100 });
    const businessIds = [...new Set(result.page.map((request) => request.businessId))];
    const names = new Map(await Promise.all(businessIds.map(async (id) => [id, (await ctx.db.get(id))?.name ?? "Deleted business"] as const)));
    return { ...result, page: result.page.map((request) => ({
      id: request._id, businessName: names.get(request.businessId) ?? "Unknown business", category: request.category, severity: request.severity,
      status: request.status, summary: request.summary, details: request.details, sellerUpdate: request.sellerUpdate ?? null, createdAt: request.createdAt, updatedAt: request.updatedAt,
    })) };
  },
});

export const updateSupportRequest = mutation({
  args: { requestId: v.id("supportRequests"), expectedUpdatedAt: v.number(), status: v.union(v.literal("investigating"), v.literal("resolved")), sellerUpdate: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const operator = await requireAdmin(ctx);
    const request = await ctx.db.get(args.requestId);
    if (!request || request.status === "resolved" || request.updatedAt !== args.expectedUpdatedAt) throw new ConvexError({ code: "SUPPORT_REQUEST_CHANGED" });
    const sellerUpdate = args.sellerUpdate.replaceAll("\u0000", "").trim();
    if (sellerUpdate.length < 10 || sellerUpdate.length > 1_000) throw new ConvexError({ code: "INVALID_SUPPORT_UPDATE" });
    const now = Date.now();
    await ctx.db.patch(request._id, { status: args.status, sellerUpdate, updatedBy: operator.subject, updatedAt: Math.max(now, request.updatedAt + 1), resolvedAt: args.status === "resolved" ? now : undefined });
    return null;
  },
});

export const learning = query({
  args: { rangeDays: v.number() },
  returns: v.object({
    generatedAt: v.number(),
    rangeDays: v.number(),
    dataComplete: v.boolean(),
    metrics: v.object({
      connectionCompletion: v.number(), connectedBusinesses: v.number(), totalBusinesses: v.number(),
      averageTimeToFirstOpportunityMs: v.union(v.number(), v.null()), opportunityBusinesses: v.number(),
      suggestedActionCompletion: v.number(), businessesReceivingSuggestions: v.number(), businessesCompletingActions: v.number(),
      weeklyRetainedBusinesses: v.number(), previousWeekActiveBusinesses: v.number(),
      buyingSignalPrecision: v.union(v.number(), v.null()), falsePositiveRate: v.union(v.number(), v.null()), labeledMessages: v.number(),
      responseTimeReduction: v.union(v.number(), v.null()), earlierResponseMs: v.union(v.number(), v.null()), recentResponseMs: v.union(v.number(), v.null()), responseSamples: v.number(),
      automationOptInRate: v.number(), automationOptedIn: v.number(),
      wrongUnsupportedReplyRate: v.union(v.number(), v.null()), replyFeedbackSamples: v.number(),
      connectionIncidents: v.number(), duplicateSends: v.number(),
    }),
    evidence: v.object({ english: v.number(), pidgin: v.number(), mixed: v.number(), voiceNotes: v.number(), productImages: v.number(), paymentReceipts: v.number(), ambiguousLanguage: v.number(), sellerVerticals: v.array(v.object({ vertical: v.string(), samples: v.number() })) }),
  }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const rangeDays = Math.min(90, Math.max(7, Math.floor(args.rangeDays)));
    const now = Date.now();
    const since = now - rangeDays * 86_400_000;
    const currentWeekStart = startOfDay(now) - (((new Date(now).getUTCDay() || 7) - 1) * 86_400_000);
    const previousWeekStart = currentWeekStart - 7 * 86_400_000;
    const [metricRecords, currentActivity, previousActivity, labels, responseSamples, feedback, incidents, duplicates] = await Promise.all([
      ctx.db.query("businessProductMetrics").withIndex("by_business_created", (builder) => builder.gte("businessCreatedAt", since)).order("desc").take(BUSINESS_LIMIT),
      ctx.db.query("businessActivityWeeks").withIndex("by_week_start", (builder) => builder.eq("weekStart", currentWeekStart)).take(BUSINESS_LIMIT),
      ctx.db.query("businessActivityWeeks").withIndex("by_week_start", (builder) => builder.eq("weekStart", previousWeekStart)).take(BUSINESS_LIMIT),
      ctx.db.query("messageLabels").withIndex("by_labeled_at", (builder) => builder.gte("labeledAt", since)).order("desc").take(BUSINESS_LIMIT),
      ctx.db.query("responseTimeSamples").withIndex("by_response_at", (builder) => builder.gte("responseAt", since)).order("asc").take(BUSINESS_LIMIT),
      ctx.db.query("assistantReplyFeedback").withIndex("by_recorded_at", (builder) => builder.gte("recordedAt", since)).order("desc").take(BUSINESS_LIMIT),
      ctx.db.query("connectionIncidents").withIndex("by_started", (builder) => builder.gte("startedAt", since)).order("desc").take(BUSINESS_LIMIT),
      ctx.db.query("assistantDispatches").withIndex("by_duplicate_detected", (builder) => builder.gte("duplicateDetectedAt", since)).order("desc").take(BUSINESS_LIMIT),
    ]);
    const totalBusinesses = metricRecords.length;
    const connectedBusinesses = metricRecords.filter((record) => record.firstConnectedAt !== undefined).length;
    const opportunityDurations = metricRecords.filter((record) => record.firstUsefulOpportunityAt !== undefined).map((record) => Math.max(0, record.firstUsefulOpportunityAt! - record.businessCreatedAt));
    const receivingSuggestions = metricRecords.filter((record) => record.firstSuggestedActionAt !== undefined);
    const completingActions = receivingSuggestions.filter((record) => record.firstSuggestedActionCompletedAt !== undefined);
    const currentBusinesses = new Set(currentActivity.map((record) => record.businessId));
    const retained = new Set(previousActivity.map((record) => record.businessId)).size ? new Set(previousActivity.filter((record) => currentBusinesses.has(record.businessId)).map((record) => record.businessId)).size : 0;
    const classifiedLabels = labels.filter((label) => label.predictedLabel !== undefined);
    const actualPositive = (label: Doc<"messageLabels">) => label.label === "buying_signal" || label.label === "payment_related";
    const predictedPositive = (label: Doc<"messageLabels">) => label.predictedLabel === "buying_signal" || label.predictedLabel === "payment_related";
    const truePositive = classifiedLabels.filter((label) => actualPositive(label) && predictedPositive(label)).length;
    const falsePositive = classifiedLabels.filter((label) => !actualPositive(label) && predictedPositive(label)).length;
    const trueNegative = classifiedLabels.filter((label) => !actualPositive(label) && !predictedPositive(label)).length;
    const midpoint = Math.ceil(responseSamples.length / 2);
    const earlier = responseSamples.slice(0, midpoint);
    const recent = responseSamples.slice(midpoint);
    const average = (values: number[]) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
    const earlierResponseMs = average(earlier.map((sample) => sample.responseMs));
    const recentResponseMs = average(recent.map((sample) => sample.responseMs));
    const optedIn = metricRecords.filter((record) => record.automationOptInAt !== undefined).length;
    const wrongUnsupported = feedback.filter((record) => record.rating === "wrong" || record.rating === "unsupported").length;
    const verticals = new Map<string, number>();
    for (const label of labels) if (label.sellerVertical) verticals.set(label.sellerVertical, (verticals.get(label.sellerVertical) ?? 0) + 1);
    return {
      generatedAt: now,
      rangeDays,
      dataComplete: [metricRecords, currentActivity, previousActivity, labels, responseSamples, feedback, incidents, duplicates].every((records) => records.length < BUSINESS_LIMIT),
      metrics: {
        connectionCompletion: totalBusinesses ? connectedBusinesses / totalBusinesses : 0, connectedBusinesses, totalBusinesses,
        averageTimeToFirstOpportunityMs: average(opportunityDurations), opportunityBusinesses: opportunityDurations.length,
        suggestedActionCompletion: receivingSuggestions.length ? completingActions.length / receivingSuggestions.length : 0, businessesReceivingSuggestions: receivingSuggestions.length, businessesCompletingActions: completingActions.length,
        weeklyRetainedBusinesses: retained, previousWeekActiveBusinesses: new Set(previousActivity.map((record) => record.businessId)).size,
        buyingSignalPrecision: truePositive + falsePositive ? truePositive / (truePositive + falsePositive) : null,
        falsePositiveRate: falsePositive + trueNegative ? falsePositive / (falsePositive + trueNegative) : null,
        labeledMessages: classifiedLabels.length,
        responseTimeReduction: earlierResponseMs !== null && recentResponseMs !== null && earlierResponseMs > 0 ? (earlierResponseMs - recentResponseMs) / earlierResponseMs : null,
        earlierResponseMs, recentResponseMs, responseSamples: responseSamples.length,
        automationOptInRate: totalBusinesses ? optedIn / totalBusinesses : 0, automationOptedIn: optedIn,
        wrongUnsupportedReplyRate: feedback.length ? wrongUnsupported / feedback.length : null, replyFeedbackSamples: feedback.length,
        connectionIncidents: incidents.length, duplicateSends: duplicates.length,
      },
      evidence: {
        english: labels.filter((label) => label.language === "english").length,
        pidgin: labels.filter((label) => label.language === "pidgin").length,
        mixed: labels.filter((label) => label.language === "mixed").length,
        voiceNotes: labels.filter((label) => label.evidenceTags?.includes("voice_note")).length,
        productImages: labels.filter((label) => label.evidenceTags?.includes("product_image")).length,
        paymentReceipts: labels.filter((label) => label.evidenceTags?.includes("payment_receipt")).length,
        ambiguousLanguage: labels.filter((label) => label.evidenceTags?.includes("ambiguous_language")).length,
        sellerVerticals: [...verticals.entries()].sort((left, right) => right[1] - left[1]).slice(0, 12).map(([vertical, samples]) => ({ vertical, samples })),
      },
    };
  },
});

export const billing = query({
  args: { rangeDays: v.number() },
  returns: v.object({
    dataComplete: v.boolean(),
    summary: v.object({ mrrKobo: v.number(), active: v.number(), trialing: v.number(), pastDue: v.number(), cancelling: v.number(), grossKobo: v.number(), netKobo: v.number() }),
    planMix: v.array(v.object({ plan: v.string(), subscriptions: v.number(), mrrKobo: v.number() })),
    recentPayments: v.array(v.object({ id: v.id("billingPayments"), businessId: v.id("businesses"), businessName: v.string(), amountKobo: v.number(), status: v.string(), channel: v.union(v.string(), v.null()), paidAt: v.number() })),
    attention: v.array(v.object({ id: v.id("businessSubscriptions"), businessId: v.id("businesses"), businessName: v.string(), plan: v.string(), status: subscriptionStatus, amountKobo: v.number(), periodEnd: v.union(v.number(), v.null()) })),
  }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const rangeDays = Math.min(90, Math.max(7, Math.floor(args.rangeDays)));
    const now = Date.now();
    const since = startOfDay(now) - (rangeDays - 1) * DAY_MS;
    const [subscriptionGroups, successful, failed, refunded, refunds] = await Promise.all([
      Promise.all(subscriptionStatuses.map((status) => subscriptionsByStatus(ctx, status))),
      ctx.db.query("billingPayments").withIndex("by_status_created", (builder) => builder.eq("status", "success").gte("createdAt", since)).order("desc").take(BUSINESS_LIMIT),
      ctx.db.query("billingPayments").withIndex("by_status_created", (builder) => builder.eq("status", "failed").gte("createdAt", since)).order("desc").take(100),
      ctx.db.query("billingPayments").withIndex("by_status_created", (builder) => builder.eq("status", "refunded").gte("createdAt", since)).order("desc").take(100),
      ctx.db.query("billingRefunds").withIndex("by_status_processed", (builder) => builder.eq("status", "processed").gte("processedAt", since)).order("desc").take(BUSINESS_LIMIT),
    ]);
    const subscriptions = subscriptionGroups.flat();
    const allPayments = [...successful, ...failed, ...refunded].sort((first, second) => second.createdAt - first.createdAt).slice(0, 50);
    const attention = [...subscriptionGroups[2], ...subscriptionGroups[3]].sort((first, second) => (first.currentPeriodEnd ?? Infinity) - (second.currentPeriodEnd ?? Infinity)).slice(0, 40);
    const businessIds = new Set<Id<"businesses">>();
    for (const payment of allPayments) businessIds.add(payment.businessId);
    for (const subscription of attention) businessIds.add(subscription.businessId);
    const names = new Map<Id<"businesses">, string>();
    await Promise.all([...businessIds].map(async (id) => {
      const business = await ctx.db.get(id);
      names.set(id, business?.name ?? "Deleted business");
    }));
    const planMix = new Map<string, { subscriptions: number; mrrKobo: number }>();
    for (const subscription of subscriptions) {
      const current = planMix.get(subscription.plan) ?? { subscriptions: 0, mrrKobo: 0 };
      planMix.set(subscription.plan, { subscriptions: current.subscriptions + 1, mrrKobo: current.mrrKobo + planMrr(subscription, now) });
    }
    const grossKobo = [...successful, ...refunded].reduce((sum, payment) => sum + payment.amountKobo, 0);
    const refundedKobo = [...refunded, ...refunds].reduce((sum, payment) => sum + payment.amountKobo, 0);
    return {
      dataComplete: [...subscriptionGroups, successful, refunds].every((records) => records.length < BUSINESS_LIMIT) && failed.length < 100 && refunded.length < 100,
      summary: { mrrKobo: subscriptions.reduce((sum, subscription) => sum + planMrr(subscription, now), 0), active: subscriptionGroups[1].length, trialing: subscriptionGroups[0].length, pastDue: subscriptionGroups[2].length, cancelling: subscriptionGroups[3].length, grossKobo, netKobo: grossKobo - refundedKobo },
      planMix: [...planMix.entries()].map(([plan, value]) => ({ plan, ...value })).sort((a, b) => b.mrrKobo - a.mrrKobo),
      recentPayments: allPayments.map((payment) => ({ id: payment._id, businessId: payment.businessId, businessName: names.get(payment.businessId) ?? "Unknown business", amountKobo: payment.amountKobo, status: payment.status, channel: payment.channel ?? null, paidAt: payment.paidAt ?? payment.createdAt })),
      attention: attention.map((subscription) => ({ id: subscription._id, businessId: subscription.businessId, businessName: names.get(subscription.businessId) ?? "Unknown business", plan: subscription.plan, status: subscription.status, amountKobo: subscription.amountKobo, periodEnd: subscription.currentPeriodEnd ?? null })),
    };
  },
});

export const deletionStatus = query({
  args: { businessId: v.id("businesses") },
  returns: v.union(v.null(), v.object({
    jobId: v.id("adminAccountDeletionJobs"),
    state: v.union(v.literal("pending"), v.literal("running"), v.literal("done"), v.literal("dead_letter")),
    phase: v.number(),
    deletedRecords: v.number(),
    requestedAt: v.number(),
    completedAt: v.union(v.number(), v.null()),
    errorCode: v.union(v.string(), v.null()),
  })),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const job = await ctx.db.query("adminAccountDeletionJobs").withIndex("by_business", (builder) => builder.eq("businessId", args.businessId)).unique();
    return job ? { jobId: job._id, state: job.state, phase: job.phase, deletedRecords: job.deletedRecords, requestedAt: job.requestedAt, completedAt: job.completedAt ?? null, errorCode: job.errorCode ?? null } : null;
  },
});

export const deletionApproval = query({
  args: { businessId: v.id("businesses") },
  returns: v.union(v.null(), v.object({ canApprove: v.boolean(), expiresAt: v.number() })),
  handler: async (ctx, { businessId }) => {
    const identity = await requireAdmin(ctx);
    if (!(await adminStatus(ctx)).canDelete) return null;
    const pending = await ctx.db.query("adminDeletionApprovals").withIndex("by_business", (index) => index.eq("businessId", businessId)).unique();
    if (!pending || pending.expiresAt <= Date.now() || !canDeleteAsAdmin(pending.requestedBy) || !pending.requesterFingerprint || pending.requesterFingerprint !== await adminFactorFingerprint(pending.requestedBy)) return null;
    return { canApprove: pending.requestedBy !== identity.subject, expiresAt: pending.expiresAt };
  },
});

export const requestAccountDeletion = mutation({
  args: { businessId: v.id("businesses"), confirmation: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const identity = await requireAdmin(ctx, true);
    const business = await ctx.db.get(args.businessId);
    if (!business) throw new ConvexError({ code: "BUSINESS_NOT_FOUND" });
    if (args.confirmation !== business.name) throw new ConvexError({ code: "DELETION_CONFIRMATION_MISMATCH" });
    const requesterFingerprint = await adminFactorFingerprint(identity.subject);
    if (!requesterFingerprint) throw new ConvexError({ code: "ADMIN_FORBIDDEN" });
    const now = Date.now();
    const prior = await ctx.db.query("adminDeletionApprovals").withIndex("by_business", (index) => index.eq("businessId", args.businessId)).unique();
    if (prior && ((prior.claimUntil ?? 0) > now || (prior.expiresAt > now && canDeleteAsAdmin(prior.requestedBy) && prior.requesterFingerprint && prior.requesterFingerprint === await adminFactorFingerprint(prior.requestedBy)))) return null;
    if (prior) await ctx.db.delete(prior._id);
    await ctx.db.insert("adminDeletionApprovals", { businessId: args.businessId, businessName: business.name, requestedBy: identity.subject, requesterFingerprint, expiresAt: now + 30 * 60_000 });
    return null;
  },
});

export const approveAccountDeletion = action({
  args: { businessId: v.id("businesses"), confirmation: v.string() },
  returns: v.id("adminAccountDeletionJobs"),
  handler: async (ctx, args): Promise<Id<"adminAccountDeletionJobs">> => {
    const approval = await ctx.runMutation(internal.adminDeletion.claimApproval, args);
    try {
      const preparation = await ctx.runQuery(internal.adminDeletion.accountDeletionPreparation, { businessId: args.businessId });
      if (!preparation) throw new ConvexError({ code: "BUSINESS_NOT_FOUND" });
      if (preparation.openCheckout) throw new ConvexError({ code: "BILLING_CHECKOUT_REVIEW_REQUIRED" });
      if (preparation.renewalPending && !preparation.cancellation) throw new ConvexError({ code: "BILLING_PROVIDER_SYNC_PENDING" });
      if (preparation.cancellation) await ctx.runAction(internal.billing.cancelPaystackRenewal, preparation.cancellation);
      return await ctx.runMutation(internal.adminDeletion.beginAccountDeletion, { businessId: args.businessId, requestedBy: approval.requestedBy, approvalId: approval.id, approvalLease: approval.claimUntil });
    } catch (error) {
      await ctx.runMutation(internal.adminDeletion.releaseApproval, { id: approval.id, claimUntil: approval.claimUntil });
      throw error;
    }
  },
});
