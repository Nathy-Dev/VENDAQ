import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { action, internalMutation, internalQuery, mutation, query, type ActionCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { requireAdmin, requireRecentBillingAdmin } from "./lib/adminAuthorization";
import { requireIdentity } from "./lib/authorization";
import { applyProviderDispute, applyProviderRefund, refundRows, refundTotals } from "./lib/billingLedger";
import { billingFailure, billingInteger, recordBillingChange } from "./lib/billingSettings";
import { paystackCasePaymentFacts, paystackConfigured, paystackNumericId, paystackRefundFacts, paystackRequest, paystackTimestamp, providerObject, safeProviderString } from "./lib/paystack";

const paymentArgs = { paymentId: v.id("billingPayments") };

export const payments = query({
  args: { paginationOpts: paginationOptsValidator, businessId: v.optional(v.id("businesses")), reference: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const identity = await requireIdentity(ctx);
    const owner = await ctx.db.query("businesses").withIndex("by_owner", (index) => index.eq("ownerId", identity.subject)).unique();
    const adminView = args.businessId !== undefined || args.reference !== undefined;
    if (adminView) await requireAdmin(ctx);
    const businessId = adminView ? args.businessId : owner?.foundationVersion === 1 ? owner._id : null;
    const opts = { ...args.paginationOpts, numItems: Math.min(30, args.paginationOpts.numItems) };
    const reference = args.reference?.trim().slice(0, 120);
    const results = reference ? await ctx.db.query("billingPayments").withIndex("by_provider_reference", (index) => index.eq("provider", "paystack").eq("reference", reference)).paginate(opts) :
      businessId ? await ctx.db.query("billingPayments").withIndex("by_business_created", (index) => index.eq("businessId", businessId)).order("desc").paginate(opts) :
        adminView ? await ctx.db.query("billingPayments").order("desc").paginate(opts) : { page: [], isDone: true, continueCursor: "" };
    return { ...results, page: await Promise.all(results.page.filter((payment) => !businessId || payment.businessId === businessId).map(async (payment) => {
      const [rows, business, dispute] = await Promise.all([refundRows(ctx, payment._id), adminView ? ctx.db.get(payment.businessId) : null,
        adminView ? ctx.db.query("billingDisputes").withIndex("by_payment", (index) => index.eq("paymentId", payment._id)).first() : null]);
      const { refundedKobo, canRefund, inFlight } = refundTotals(payment, rows);
      return { id: payment._id, businessId: payment.businessId, businessName: business?.name ?? null, amountKobo: payment.amountKobo, reference: payment.reference,
        couponCode: payment.couponCode ?? null, status: payment.status, paidAt: payment.paidAt ?? payment.createdAt, refundedKobo, inFlight,
        canRefund: adminView && canRefund && business?.foundationVersion === 1 && !dispute, hasDispute: Boolean(dispute),
        refunds: rows.slice(0, 10).map(({ _id, amountKobo, status, providerRefundId, updatedAt }) => ({ id: _id, amountKobo, status, canRefresh: status !== "processed" && status !== "failed", providerKnown: Boolean(providerRefundId), updatedAt })),
      };
    })) };
  },
});

export const reserveRefund = internalMutation({
  args: { ...paymentArgs, amountKobo: v.number(), reason: v.string(), requestKey: v.string() },
  handler: async (ctx, args) => {
    const actor = await requireRecentBillingAdmin(ctx);
    if (!paystackConfigured()) throw billingFailure("BILLING_CONNECTION_UNAVAILABLE");
    const previous = await ctx.db.query("billingRefunds").withIndex("by_request", (index) => index.eq("requestKey", args.requestKey)).unique();
    if (previous) {
      if (previous.paymentId !== args.paymentId || previous.amountKobo !== args.amountKobo) throw billingFailure("BILLING_SETTINGS_CHANGED");
      return null;
    }
    const payment = await ctx.db.get(args.paymentId);
    const business = payment ? await ctx.db.get(payment.businessId) : null;
    if (!payment || business?.foundationVersion !== 1) throw billingFailure("BILLING_NOT_FOUND");
    const rows = await refundRows(ctx, payment._id);
    const { canRefund, refundedKobo } = refundTotals(payment, rows);
    const disputes = await ctx.db.query("billingDisputes").withIndex("by_payment", (index) => index.eq("paymentId", payment._id)).take(1);
    if (disputes.length) throw billingFailure("BILLING_DISPUTE_EXISTS");
    if (!canRefund) throw billingFailure("BILLING_REFUND_UNAVAILABLE");
    billingInteger(args.amountKobo, 1, payment.amountKobo - refundedKobo);
    const reason = args.reason.trim();
    if (reason.length < 3 || reason.length > 240 || !/^[a-f0-9-]{36}$/.test(args.requestKey)) throw billingFailure("BILLING_REFUND_REASON_REQUIRED");
    const refundId = await ctx.db.insert("billingRefunds", { businessId: payment.businessId, paymentId: payment._id, amountKobo: args.amountKobo, reason, requestKey: args.requestKey, status: "submitting", updatedAt: Date.now() });
    await recordBillingChange(ctx, actor.subject, "Requested a refund", `NGN ${(args.amountKobo / 100).toFixed(2)} · ${payment.reference} · ${reason}`, payment.businessId);
    return { refundId, reference: payment.reference, requestKey: args.requestKey };
  },
});

const providerRefund = v.object({
  refundId: v.optional(v.string()), state: v.optional(v.union(v.literal("processed"), v.literal("pending"), v.literal("failed"), v.literal("review"))),
  currency: v.optional(v.string()), reference: v.optional(v.string()), transactionId: v.optional(v.string()), amountKobo: v.optional(v.number()),
  merchantNote: v.optional(v.string()), processedAt: v.optional(v.number()),
});

export const saveRefundResponse = internalMutation({
  args: { id: v.id("billingRefunds"), facts: v.optional(providerRefund) }, returns: v.boolean(),
  handler: async (ctx, args) => {
    if (args.facts && await applyProviderRefund(ctx, args.facts, args.id)) return true;
    const refund = await ctx.db.get(args.id);
    if (refund?.status === "submitting") await ctx.db.patch(refund._id, { status: "review", updatedAt: Date.now() });
    return refund?.status === "processed" || refund?.status === "pending";
  },
});

export const requestRefund = action({
  args: { ...paymentArgs, amountKobo: v.number(), reason: v.string(), requestKey: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args): Promise<boolean> => {
    const reservation = await ctx.runMutation(internal.billingMoney.reserveRefund, args);
    if (!reservation) return false;
    let facts: ReturnType<typeof paystackRefundFacts> | undefined;
    try {
      const payload = await paystackRequest("/refund", { method: "POST", body: { transaction: reservation.reference, amount: args.amountKobo, currency: "NGN", merchant_note: `Pipelixr refund ${reservation.requestKey}` } });
      facts = paystackRefundFacts(providerObject(payload.data));
    } catch { facts = undefined; }
    return await ctx.runMutation(internal.billingMoney.saveRefundResponse, { id: reservation.refundId, facts });
  },
});

export const refundTarget = internalQuery({
  args: { id: v.id("billingRefunds") },
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const refund = await ctx.db.get(args.id);
    const payment = refund ? await ctx.db.get(refund.paymentId) : null;
    if (!refund || !payment) throw billingFailure("BILLING_NOT_FOUND");
    return { providerId: refund.providerRefundId, requestKey: refund.requestKey, createdAt: refund._creationTime, reference: payment.reference, transactionId: payment.providerTransactionId };
  },
});

async function locateRefund(ctx: ActionCtx, id: Id<"billingRefunds">) {
  const target = await ctx.runQuery(internal.billingMoney.refundTarget, { id });
  if (target.providerId) return paystackRefundFacts(providerObject((await paystackRequest(`/refund/${target.providerId}`)).data));
  if (!target.requestKey) return undefined;
  const from = encodeURIComponent(new Date(target.createdAt - 86_400_000).toISOString());
  const response = await paystackRequest(`/refund?perPage=100&from=${from}${target.transactionId && paystackNumericId(target.transactionId) ? `&transaction=${target.transactionId}` : ""}`);
  const refunds = Array.isArray(response.data) ? response.data.map((value) => paystackRefundFacts(providerObject(value))) : [];
  const matches = refunds.filter((refund) => refund.merchantNote === `Pipelixr refund ${target.requestKey}` && (refund.reference === target.reference || target.transactionId !== undefined && refund.transactionId === target.transactionId));
  return matches.length === 1 ? matches[0] : undefined;
}

export const refreshRefund = action({
  args: { id: v.id("billingRefunds") }, returns: v.boolean(),
  handler: async (ctx, args): Promise<boolean> => {
    const facts = await locateRefund(ctx, args.id);
    if (!facts) return false;
    return await ctx.runMutation(internal.billingMoney.saveRefundResponse, { ...args, facts });
  },
});

export const disputes = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const results = await ctx.db.query("billingDisputes").withIndex("by_updated").order("desc").paginate({ ...args.paginationOpts, numItems: Math.min(30, args.paginationOpts.numItems) });
    return { ...results, page: await Promise.all(results.page.map(async (dispute) => {
      const [business, payment] = await Promise.all([ctx.db.get(dispute.businessId), ctx.db.get(dispute.paymentId)]);
      return { id: dispute._id, businessName: business?.name ?? "Deleted business", reference: payment?.reference ?? null, status: dispute.status, amountKobo: dispute.amountKobo ?? payment?.amountKobo ?? 0, updatedAt: dispute.updatedAt };
    })) };
  },
});

const reviewLabels: Record<string, string> = {
  BILLING_PAYMENT_UNMATCHED: "Couldn’t match a confirmed payment",
  BILLING_PAYMENT_MISMATCH: "Payment details don’t match the original checkout",
  BILLING_SUBSCRIPTION_BINDING_UNMATCHED: "Couldn’t link a subscription to a payment",
  BILLING_SUBSCRIPTION_BINDING_REVIEW_REQUIRED: "Paystack sent incomplete subscription details",
  BILLING_REFUND_UNMATCHED: "Couldn’t match a refund update",
  BILLING_DISPUTE_UNMATCHED: "Couldn’t match a dispute to a payment",
};

export const needsAttention = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const results = await ctx.db.query("billingWebhookEvents").withIndex("by_state_reviewed_received", (index) => index.eq("state", "failed").eq("reviewedAt", undefined)).order("desc").paginate({ ...args.paginationOpts, numItems: Math.min(30, args.paginationOpts.numItems) });
    return { ...results, page: results.page.map((event) => ({ id: event._id, reference: event.reference ?? null, receivedAt: event.receivedAt, message: reviewLabels[event.code ?? ""] ?? "A payment update needs a manual check" })) };
  },
});

export const markIssueReviewed = mutation({
  args: { id: v.id("billingWebhookEvents"), note: v.string() }, returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await requireAdmin(ctx);
    const event = await ctx.db.get(args.id);
    if (!event || event.state !== "failed") throw billingFailure("BILLING_NOT_FOUND");
    if (event.reviewedAt !== undefined) return null;
    const note = args.note.trim();
    if (note.length < 3 || note.length > 240) throw billingFailure("BILLING_REASON_REQUIRED");
    await ctx.db.patch(event._id, { reviewedAt: Date.now() });
    await recordBillingChange(ctx, actor.subject, "Reviewed a payment issue", `${reviewLabels[event.code ?? ""] ?? "Payment update"}${event.reference ? ` · ${event.reference}` : ""} · ${note}`, event.businessId);
    return null;
  },
});

export const disputeTarget = internalQuery({
  args: { id: v.id("billingDisputes") },
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const dispute = await ctx.db.get(args.id);
    if (!dispute) throw billingFailure("BILLING_NOT_FOUND");
    return dispute.providerDisputeId;
  },
});

export const saveDisputeResponse = internalMutation({
  args: { reference: v.optional(v.string()), transactionId: v.optional(v.string()), disputeId: v.string(), status: v.string(), amountKobo: v.optional(v.number()), updatedAt: v.optional(v.number()) },
  returns: v.boolean(),
  handler: async (ctx, args) => Boolean(await applyProviderDispute(ctx, args, true)),
});

export const refreshDispute = action({
  args: { id: v.id("billingDisputes") }, returns: v.boolean(),
  handler: async (ctx, args): Promise<boolean> => {
    const disputeId = await ctx.runQuery(internal.billingMoney.disputeTarget, args);
    const data = providerObject((await paystackRequest(`/dispute/${disputeId}`)).data);
    const status = safeProviderString(data.status, 40);
    if (paystackNumericId(data.id) !== disputeId || !status) return false;
    return await ctx.runMutation(internal.billingMoney.saveDisputeResponse, { ...paystackCasePaymentFacts(data), disputeId, status, amountKobo: typeof data.refund_amount === "number" && Number.isSafeInteger(data.refund_amount) && data.refund_amount > 0 ? data.refund_amount : undefined, updatedAt: paystackTimestamp(data.updatedAt ?? data.updated_at) });
  },
});

export const logChange = internalMutation({
  args: { actor: v.string(), label: v.string(), detail: v.string(), businessId: v.optional(v.id("businesses")) }, returns: v.null(),
  handler: async (ctx, args) => {
    await recordBillingChange(ctx, args.actor, args.label, args.detail, args.businessId);
    return null;
  },
});

const disputeFacts = v.object({ reference: v.optional(v.string()), transactionId: v.optional(v.string()), disputeId: v.optional(v.string()), status: v.optional(v.string()), amountKobo: v.optional(v.number()), updatedAt: v.optional(v.number()) });

export const processMoneyWebhook = internalMutation({
  args: { eventDigest: v.string(), eventType: v.string(), refund: v.optional(providerRefund), dispute: v.optional(disputeFacts) },
  returns: v.object({ processed: v.boolean() }),
  handler: async (ctx, args) => {
    const existing = await ctx.db.query("billingWebhookEvents").withIndex("by_provider_digest", (index) => index.eq("provider", "paystack").eq("eventDigest", args.eventDigest)).unique();
    if (existing?.state === "processed") return { processed: true };
    const businessId = args.refund ? await applyProviderRefund(ctx, args.refund) : args.dispute ? await applyProviderDispute(ctx, args.dispute) : null;
    const now = Date.now();
    const patch = { state: businessId ? "processed" as const : "failed" as const, processedAt: now, businessId: businessId ?? undefined,
      reference: args.refund?.reference ?? args.dispute?.reference, code: businessId ? undefined : args.refund ? "BILLING_REFUND_UNMATCHED" : "BILLING_DISPUTE_UNMATCHED" };
    if (existing) await ctx.db.patch(existing._id, patch);
    else await ctx.db.insert("billingWebhookEvents", { ...patch, provider: "paystack", eventDigest: args.eventDigest, eventType: args.eventType, receivedAt: now });
    return { processed: Boolean(businessId) };
  },
});
