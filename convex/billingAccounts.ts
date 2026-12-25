import { v } from "convex/values";
import { internal } from "./_generated/api";
import { action, internalQuery, mutation, query } from "./_generated/server";
import { requireAdmin } from "./lib/adminAuthorization";
import { billingAccess, complimentaryAccess, openCheckout, subscriptionMayRenew } from "./lib/billingAccess";
import { BILLING_PLANS, type BillingInterval, type BillingPlan } from "./lib/billingCatalog";
import { benefitsFor, billingFailure, billingInteger, recordBillingChange } from "./lib/billingSettings";
import { billingInterval, billingPlan } from "./lib/billingValidators";
import { aiAssistantPatch } from "./lib/inboxAi";
import { paystackPlanMatches, paystackRequest, providerObject } from "./lib/paystack";

const dayMs = 86_400_000;
const businessArgs = { businessId: v.id("businesses") };

export const find = query({
  args: { name: v.string() },
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const name = args.name.trim().slice(0, 100);
    const businesses = name ? await ctx.db.query("businesses").withSearchIndex("search_billing_name", (index) => index.search("name", name).eq("foundationVersion", 1)).take(20) :
      await ctx.db.query("businesses").withIndex("by_foundation_version", (index) => index.eq("foundationVersion", 1)).order("desc").take(20);
    return businesses.map(({ _id, name }) => ({ id: _id, name }));
  },
});

export const details = query({
  args: businessArgs,
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const business = await ctx.db.get(args.businessId);
    if (!business || business.foundationVersion !== 1) return null;
    const now = Date.now();
    const [subscription, access, checkout] = await Promise.all([
      ctx.db.query("businessSubscriptions").withIndex("by_business", (index) => index.eq("businessId", business._id)).unique(),
      billingAccess(ctx, business, now), openCheckout(ctx, business._id, now),
    ]);
    const grant = complimentaryAccess(subscription, now);
    const renews = subscriptionMayRenew(subscription);
    return {
      id: business._id, name: business.name, plan: access.plan, status: access.status, readOnly: access.readOnly,
      aiAvailable: access.aiAvailable, aiAllowanceExhausted: access.aiAllowanceExhausted, trialPendingActivation: access.trialPendingActivation,
      assistedConversationLimit: access.assistedConversationLimit, assistedConversationsUsed: access.assistedConversationsUsed,
      currentPeriodEnd: subscription?.currentPeriodEnd ?? null, trialEndsAt: subscription?.trialEndsAt ?? null, graceEndsAt: subscription?.graceEndsAt ?? null,
      amountKobo: subscription?.amountKobo ?? 0, interval: subscription?.billingInterval ?? null, renews,
      scheduledChange: subscription?.scheduledChange ?? null,
      canStopRenewal: renews && Boolean(subscription?.providerSubscriptionCode && subscription.providerEmailTokenCiphertext),
      canEmailCardLink: renews && Boolean(subscription?.providerSubscriptionCode),
      canExtendTrial: Boolean(subscription && subscription.amountKobo === 0 && subscription.trialEndsAt !== undefined) && !grant && !checkout,
      canGrantAccess: !checkout && (access.readOnly || Boolean(grant)) && !renews,
      complimentary: grant ? { plan: grant.plan, endsAt: grant.endsAt } : null, pendingReference: checkout?.reference ?? null,
      subscriptionId: subscription?._id ?? null, updatedAt: subscription?.updatedAt ?? 0,
    };
  },
});

const accessChanges = { ...businessArgs, expectedUpdatedAt: v.number(), reason: v.string() };
const accessChange = v.union(v.literal("extend_trial"), v.literal("grant"), v.literal("remove_grant"), v.literal("extend_grace"));

export const changeAccess = mutation({
  args: { ...accessChanges, change: accessChange, days: v.optional(v.number()), plan: v.optional(billingPlan) }, returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await requireAdmin(ctx);
    const business = await ctx.db.get(args.businessId);
    if (!business || business.foundationVersion !== 1) throw billingFailure("BILLING_NOT_FOUND");
    const reason = args.reason.trim();
    if (reason.length < 3 || reason.length > 240) throw billingFailure("BILLING_REASON_REQUIRED");
    const subscription = await ctx.db.query("businessSubscriptions").withIndex("by_business", (index) => index.eq("businessId", business._id)).unique();
    if ((subscription?.updatedAt ?? 0) !== args.expectedUpdatedAt) throw billingFailure("BILLING_SETTINGS_CHANGED");
    const now = Date.now();
    const updatedAt = Math.max(now, (subscription?.updatedAt ?? 0) + 1);
    const grant = complimentaryAccess(subscription, now);
    const days = args.change === "remove_grant" ? 0 : billingInteger(args.days ?? 0, 1, args.change === "extend_grace" ? 30 : 90);
    let summary: string;
    let end = now;
    if (args.change === "extend_grace") {
      if (!subscriptionMayRenew(subscription) || !subscription?.graceEndsAt || !["past_due", "expired"].includes(subscription.status)) throw billingFailure("BILLING_ACCESS_CHANGE_UNAVAILABLE");
      end = Math.max(subscription.graceEndsAt, now) + days * dayMs;
      if (end > now + 30 * dayMs) throw billingFailure("BILLING_INVALID_VALUE");
      await ctx.db.patch(subscription._id, { status: "past_due", graceEndsAt: end, updatedAt });
      summary = "Extended time to pay";
    } else {
      if (await openCheckout(ctx, business._id, now)) throw billingFailure("CHECKOUT_IN_PROGRESS");
      if (args.change === "extend_trial") {
        if (!subscription || subscription.amountKobo > 0 || subscription.trialEndsAt === undefined || grant) throw billingFailure("BILLING_ACCESS_CHANGE_UNAVAILABLE");
        end = Math.max(subscription.trialEndsAt ?? now, now) + days * dayMs;
        if (end > now + 90 * dayMs) throw billingFailure("BILLING_INVALID_VALUE");
        await ctx.db.patch(subscription._id, { trialEndsAt: end, currentPeriodEnd: end, status: "trialing", updatedAt });
        summary = "Extended a trial";
      } else if (args.change === "remove_grant") {
        if (!subscription || !grant) throw billingFailure("BILLING_ACCESS_CHANGE_UNAVAILABLE");
        await ctx.db.patch(subscription._id, { complimentary: undefined, updatedAt });
        if ((await billingAccess(ctx, business, now)).readOnly) await ctx.db.patch(business._id, { ...aiAssistantPatch(business, false, now), killSwitch: true, customerAutoReplyEnabled: false, groupAutoReplyEnabled: false });
        summary = "Ended complimentary access";
      } else {
        const plan = args.plan;
        if (!plan || subscriptionMayRenew(subscription) || (grant ? grant.plan !== plan : !(await billingAccess(ctx, business, now)).readOnly)) throw billingFailure("BILLING_ACCESS_CHANGE_UNAVAILABLE");
        end = Math.max(now, grant?.endsAt ?? 0) + days * dayMs;
        if (end > now + 90 * dayMs) throw billingFailure("BILLING_INVALID_VALUE");
        const complimentary = { plan, benefits: grant?.benefits ?? await benefitsFor(ctx, plan), startsAt: grant?.startsAt ?? now, endsAt: end };
        if (subscription) await ctx.db.patch(subscription._id, { complimentary, updatedAt });
        else await ctx.db.insert("businessSubscriptions", { businessId: business._id, plan, billingInterval: "monthly", provider: "paystack", status: "expired", currency: "NGN", amountKobo: 0, cancelAtPeriodEnd: false, complimentary, createdAt: now, updatedAt });
        summary = `${grant ? "Extended" : "Granted"} complimentary ${BILLING_PLANS[plan].name} access`;
      }
    }
    await recordBillingChange(ctx, actor.subject, summary, `${days ? `+${days} days · Ends ${new Date(end).toISOString()} · ` : ""}${reason}`, business._id);
    return null;
  },
});

export const cardUpdateTarget = internalQuery({
  args: { ...businessArgs, subscriptionId: v.id("businessSubscriptions") },
  handler: async (ctx, args) => {
    const actor = await requireAdmin(ctx);
    const [business, subscription] = await Promise.all([ctx.db.get(args.businessId), ctx.db.get(args.subscriptionId)]);
    if (!business || business.foundationVersion !== 1 || !subscription || subscription.businessId !== business._id || !subscriptionMayRenew(subscription) || !subscription.providerSubscriptionCode || !/^SUB_[A-Za-z0-9_]+$/.test(subscription.providerSubscriptionCode)) throw billingFailure("BILLING_NOT_FOUND");
    return { subscriptionCode: subscription.providerSubscriptionCode, actor: actor.subject };
  },
});

export const emailCardUpdate = action({
  args: { ...businessArgs, subscriptionId: v.id("businessSubscriptions") }, returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const target = await ctx.runQuery(internal.billingAccounts.cardUpdateTarget, args);
    await paystackRequest(`/subscription/${target.subscriptionCode}/manage/email`, { method: "POST" });
    await ctx.runMutation(internal.billingMoney.logChange, { businessId: args.businessId, actor: target.actor, label: "Sent a card update email", detail: "Paystack sent the link to the subscription email address." });
    return null;
  },
});

export const checkPaymentConnection = action({
  args: {}, returns: v.object({ checkoutMinutes: v.number(), issues: v.array(v.object({ plan: billingPlan, billingInterval, code: v.union(v.literal("BILLING_PLAN_NOT_CONNECTED"), v.literal("BILLING_PLAN_MISMATCH")) })) }),
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const data = providerObject((await paystackRequest("/integration/payment_session_timeout")).data);
    const seconds = data.payment_session_timeout;
    if (typeof seconds !== "number" || !Number.isSafeInteger(seconds) || seconds < 1 || seconds > 86_400) throw billingFailure("BILLING_TIMEOUT_NOT_CONFIGURED");
    const prices = await ctx.runQuery(internal.billingAdmin.pricesForConnectionCheck, {});
    const issues: Array<{ plan: BillingPlan; billingInterval: BillingInterval; code: "BILLING_PLAN_NOT_CONNECTED" | "BILLING_PLAN_MISMATCH" }> = [];
    for (const price of prices) {
      if (!price.enabled) continue;
      if (!price.providerPlanCode) { issues.push({ plan: price.plan, billingInterval: price.billingInterval, code: "BILLING_PLAN_NOT_CONNECTED" }); continue; }
      try {
        const plan = providerObject((await paystackRequest(`/plan/${encodeURIComponent(price.providerPlanCode)}`)).data);
        if (!paystackPlanMatches(plan, price.providerPlanCode, price.amountKobo, price.billingInterval)) issues.push({ plan: price.plan, billingInterval: price.billingInterval, code: "BILLING_PLAN_MISMATCH" });
      } catch {
        issues.push({ plan: price.plan, billingInterval: price.billingInterval, code: "BILLING_PLAN_MISMATCH" });
      }
    }
    return { checkoutMinutes: Math.ceil(seconds / 60), issues };
  },
});
