import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { annualUsageWindow, BILLING_PLANS, TRIAL_ASSISTED_CONVERSATIONS, monthWindow, type BillingPlan } from "./billingPlans";

type DbCtx = Pick<QueryCtx, "db"> | Pick<MutationCtx, "db">;

export async function openCheckout(ctx: DbCtx, businessId: Id<"businesses">, now: number) {
  const pending = await ctx.db.query("billingCheckoutIntents").withIndex("by_business_state_expiry", (index) => index.eq("businessId", businessId).eq("state", "pending")).first();
  return pending ?? await ctx.db.query("billingCheckoutIntents").withIndex("by_business_state_expiry", (index) => index.eq("businessId", businessId).eq("state", "initializing").gt("expiresAt", now)).first();
}

export function subscriptionMayRenew(subscription: Doc<"businessSubscriptions"> | null) {
  return Boolean(subscription && subscription.provider === "paystack" && subscription.amountKobo > 0 && subscription.billingMode !== "prepaid" && !subscription.cancelAtPeriodEnd);
}

export function complimentaryAccess(subscription: Doc<"businessSubscriptions"> | null, now: number) {
  const grant = subscription?.complimentary;
  return grant && grant.startsAt <= now && grant.endsAt > now ? grant : null;
}

export type BillingAccess = {
  plan: BillingPlan | "trial" | "none";
  status: string;
  canUsePaidFeatures: boolean;
  readOnly: boolean;
  assistedConversationLimit: number;
  assistedConversationsUsed: number;
  enabledGroupLimit: number;
  automation: boolean;
  periodStart: number;
  periodEnd: number;
  trialEndsAt: number | null;
  graceEndsAt: number | null;
};

function usageWindow(subscription: Doc<"businessSubscriptions"> | null, now: number) {
  const grant = complimentaryAccess(subscription, now);
  if (grant) return annualUsageWindow(grant.startsAt, now);
  // Annual billing still includes a monthly conversation allowance, reset on
  // the purchase-day anniversary rather than granting one quota for the year.
  if (subscription?.billingInterval === "annual" && subscription.currentPeriodStart) return annualUsageWindow(subscription.currentPeriodStart, now);
  if (subscription?.currentPeriodStart && subscription.currentPeriodEnd && subscription.currentPeriodEnd > subscription.currentPeriodStart) {
    return { start: subscription.currentPeriodStart, end: subscription.currentPeriodEnd };
  }
  return monthWindow(now);
}

function subscriptionAccess(subscription: Doc<"businessSubscriptions"> | null, now: number) {
  const trialActive = subscription?.status === "trialing" && (subscription.trialEndsAt ?? 0) > now;
  const paidActive = subscription && (subscription.status === "active" || subscription.status === "cancel_at_period_end") && (subscription.currentPeriodEnd ?? 0) > now;
  const inGrace = subscription?.status === "past_due" && (subscription.graceEndsAt ?? 0) > now;
  return { trialActive, readOnly: !trialActive && !paidActive && !inGrace && !complimentaryAccess(subscription, now) };
}

export async function workspaceIsReadOnly(ctx: DbCtx, businessId: Id<"businesses">) {
  const subscription = await ctx.db.query("businessSubscriptions").withIndex("by_business", (index) => index.eq("businessId", businessId)).unique();
  return subscriptionAccess(subscription, Date.now()).readOnly;
}

export async function billingAccess(ctx: DbCtx, business: Doc<"businesses">, now = Date.now()): Promise<BillingAccess> {
  const subscription = await ctx.db.query("businessSubscriptions").withIndex("by_business", (q) => q.eq("businessId", business._id)).unique();
  const window = usageWindow(subscription, now);
  const usage = await ctx.db.query("billingUsagePeriods").withIndex("by_business_metric_period", (q) => q.eq("businessId", business._id).eq("metric", "assisted_conversation").eq("periodStart", window.start)).unique();
  const used = usage?.quantity ?? 0;
  if (!subscription) return { plan: "none", status: "inactive", canUsePaidFeatures: false, readOnly: true, assistedConversationLimit: 0, assistedConversationsUsed: used, enabledGroupLimit: 0, automation: false, periodStart: window.start, periodEnd: window.end, trialEndsAt: null, graceEndsAt: null };

  const { trialActive, readOnly } = subscriptionAccess(subscription, now);
  const grant = complimentaryAccess(subscription, now);
  const entitlement = grant?.benefits ?? subscription.benefits ?? BILLING_PLANS[subscription.plan];
  const limit = trialActive && !grant && !subscription.benefits ? TRIAL_ASSISTED_CONVERSATIONS : entitlement.assistedConversationLimit;
  const canUsePaidFeatures = !readOnly && used < limit;
  return {
    plan: grant?.plan ?? (trialActive ? "trial" : subscription.plan),
    status: grant ? "complimentary" : subscription.status,
    canUsePaidFeatures,
    readOnly,
    assistedConversationLimit: limit,
    assistedConversationsUsed: used,
    enabledGroupLimit: entitlement.enabledGroupLimit,
    automation: entitlement.automation,
    periodStart: window.start,
    periodEnd: window.end,
    trialEndsAt: trialActive && !grant ? subscription.trialEndsAt ?? null : null,
    graceEndsAt: subscription.graceEndsAt ?? null,
  };
}

export async function reserveAssistedConversation(ctx: MutationCtx, args: { business: Doc<"businesses">; conversationId: Id<"conversations">; now?: number }): Promise<boolean> {
  const now = args.now ?? Date.now();
  const access = await billingAccess(ctx, args.business, now);
  if (!access.canUsePaidFeatures) return false;
  const existing = await ctx.db.query("billingUsageConversations").withIndex("by_business_period_conversation", (q) => q.eq("businessId", args.business._id).eq("periodStart", access.periodStart).eq("conversationId", args.conversationId)).unique();
  if (existing) return true;
  if (access.assistedConversationsUsed >= access.assistedConversationLimit) return false;
  const usage = await ctx.db.query("billingUsagePeriods").withIndex("by_business_metric_period", (q) => q.eq("businessId", args.business._id).eq("metric", "assisted_conversation").eq("periodStart", access.periodStart)).unique();
  await ctx.db.insert("billingUsageConversations", { businessId: args.business._id, conversationId: args.conversationId, periodStart: access.periodStart, firstAssistedAt: now });
  if (usage) await ctx.db.patch(usage._id, { quantity: usage.quantity + 1, updatedAt: now });
  else await ctx.db.insert("billingUsagePeriods", { businessId: args.business._id, periodStart: access.periodStart, periodEnd: access.periodEnd, metric: "assisted_conversation", quantity: 1, updatedAt: now });
  return true;
}
