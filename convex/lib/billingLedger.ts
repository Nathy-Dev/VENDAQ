import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";

type ReadCtx = Pick<QueryCtx, "db">;

export async function paymentFromProvider(ctx: ReadCtx, facts: { reference?: string; transactionId?: string }) {
  const { reference, transactionId } = facts;
  const [byReference, byTransaction] = await Promise.all([
    reference ? ctx.db.query("billingPayments").withIndex("by_provider_reference", (index) => index.eq("provider", "paystack").eq("reference", reference)).unique() : null,
    transactionId ? ctx.db.query("billingPayments").withIndex("by_provider_transaction", (index) => index.eq("provider", "paystack").eq("providerTransactionId", transactionId)).unique() : null,
  ]);
  const payment = byReference ?? byTransaction;
  if (!payment || payment.status === "failed" || (reference && reference !== payment.reference) ||
    (transactionId && payment.providerTransactionId && transactionId !== payment.providerTransactionId)) return null;
  return payment;
}

export function refundRows(ctx: ReadCtx, paymentId: Id<"billingPayments">) {
  return ctx.db.query("billingRefunds").withIndex("by_payment", (index) => index.eq("paymentId", paymentId)).order("desc").take(101);
}

export function refundTotals(payment: Doc<"billingPayments">, rows: Doc<"billingRefunds">[]) {
  const inFlight = rows.some(({ status }) => status === "submitting" || status === "pending" || status === "review");
  const refundedKobo = payment.status === "refunded" ? payment.amountKobo : rows.reduce((sum, row) => sum + (row.status === "processed" ? row.amountKobo : 0), 0);
  return { inFlight, refundedKobo, canRefund: payment.status === "success" && !inFlight && rows.length < 100 && refundedKobo < payment.amountKobo };
}

export type RefundFacts = {
  reference?: string; transactionId?: string; refundId?: string; state?: "processed" | "failed" | "pending" | "review";
  amountKobo?: number; currency?: string; merchantNote?: string; processedAt?: number;
};

export async function applyProviderRefund(ctx: MutationCtx, facts: RefundFacts, requestedRefund?: Id<"billingRefunds">) {
  if (!facts.refundId || !facts.state || !facts.amountKobo || facts.currency !== "NGN") return null;
  const payment = await paymentFromProvider(ctx, facts);
  if (!payment || facts.amountKobo > payment.amountKobo || payment.status === "refunded") return null;
  const refundId = facts.refundId;
  const byProvider = await ctx.db.query("billingRefunds").withIndex("by_provider_id", (index) => index.eq("providerRefundId", refundId)).unique();
  const noteKey = facts.merchantNote?.match(/^Pipelixr refund ([a-f0-9-]{36})$/)?.[1];
  const requested = requestedRefund ? await ctx.db.get(requestedRefund) : noteKey ?
    await ctx.db.query("billingRefunds").withIndex("by_request", (index) => index.eq("requestKey", noteKey)).unique() : null;
  if ((requestedRefund && !requested) || (byProvider && requested && byProvider._id !== requested._id)) return null;
  const existing = byProvider ?? requested;
  if (existing && (existing.paymentId !== payment._id || existing.amountKobo !== facts.amountKobo || (existing.providerRefundId && existing.providerRefundId !== refundId))) return null;
  if (existing?.status === "processed" || (existing?.status === "failed" && facts.state === "pending") || (existing?.status === "review" && facts.state === "pending" && byProvider)) return payment.businessId;
  const now = Date.now();
  const patch = { providerRefundId: refundId, status: facts.state, processedAt: facts.state === "processed" ? facts.processedAt ?? now : undefined, updatedAt: now };
  if (facts.state === "processed") {
    const rows = await refundRows(ctx, payment._id);
    if (rows.length > 100 || refundTotals(payment, rows).refundedKobo + facts.amountKobo > payment.amountKobo) return null;
  }
  if (existing) await ctx.db.patch(existing._id, patch);
  else await ctx.db.insert("billingRefunds", { ...patch, paymentId: payment._id, businessId: payment.businessId, amountKobo: facts.amountKobo });
  return payment.businessId;
}

export async function applyProviderDispute(ctx: MutationCtx, facts: { reference?: string; transactionId?: string; disputeId?: string; status?: string; amountKobo?: number; updatedAt?: number }, verified = false) {
  if (!facts.disputeId || !facts.status) return null;
  const payment = await paymentFromProvider(ctx, facts);
  if (!payment) return null;
  const disputeId = facts.disputeId;
  const existing = await ctx.db.query("billingDisputes").withIndex("by_provider_id", (index) => index.eq("providerDisputeId", disputeId)).unique();
  if (existing && existing.paymentId !== payment._id) return null;
  if (!verified && existing && ((facts.updatedAt !== undefined && facts.updatedAt < existing.updatedAt) || (existing.status === "resolved" && facts.status !== "resolved"))) return payment.businessId;
  const patch = { status: facts.status, amountKobo: facts.amountKobo ?? existing?.amountKobo, updatedAt: facts.updatedAt ?? Date.now() };
  if (existing) await ctx.db.patch(existing._id, patch);
  else await ctx.db.insert("billingDisputes", { ...patch, paymentId: payment._id, businessId: payment.businessId, providerDisputeId: disputeId });
  return payment.businessId;
}
