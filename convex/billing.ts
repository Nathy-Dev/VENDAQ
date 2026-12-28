import { ConvexError, v } from "convex/values";
import { action, internalAction, internalMutation, internalQuery, query, type ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { requireIdentity } from "./lib/authorization";
import { billingAccess, complimentaryAccess, openCheckout, subscriptionMayRenew } from "./lib/billingAccess";
import { periodEndFrom, siteUrl } from "./lib/billingPlans";
import { BILLING_INTERVALS, BILLING_PLAN_KEYS, type BillingInterval, type BillingPlan, type CheckoutPricing } from "./lib/billingCatalog";
import { benefitsFor, billingFailure, billingPolicyFor, billingProviderReady, catalogFor, checkoutOffer, priceFor, recordBillingChange, settleCoupon } from "./lib/billingSettings";
import { billingInterval, billingPlan, checkoutPricing } from "./lib/billingValidators";
import { requireAdmin, requireRecentBillingAdmin } from "./lib/adminAuthorization";
import { decryptSecret, encryptSecret, identityDigest, sha256 } from "./lib/crypto";
import { paystackCheckoutUrl, paystackConfigured, paystackErrorStatus, paystackFacts, paystackPlanMatches, paystackReferenceNotFound, paystackRequest, paystackRequestTimeoutMs, providerObject } from "./lib/paystack";
import { hasCurrentLegalAcceptance } from "./lib/compliance";
import { aiAssistantPatch } from "./lib/inboxAi";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";

const checkoutState = v.union(v.literal("initializing"), v.literal("pending"), v.literal("completed"), v.literal("failed"), v.literal("expired"));
const checkoutOption = { plan: billingPlan, billingInterval };
const checkoutResult = v.object({ active: v.boolean(), state: v.union(v.literal("confirmed"), v.literal("pending"), v.literal("closed")) });
const checkoutHoldMs = 2 * 60_000;
const bindingWindowMs = 10 * 60_000;
const bindingRetentionMs = 7 * 86_400_000;
const providerBindingFacts = {
  providerCustomerCode: v.optional(v.string()), providerSubscriptionCode: v.optional(v.string()),
  providerEmailToken: v.optional(v.string()), providerAuthorizationHash: v.optional(v.string()),
};

function validCheckoutTimeout(seconds: unknown): seconds is number {
  return typeof seconds === "number" && Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 86_400;
}

async function fetchCheckoutTimeout(): Promise<number> {
  const payload = await paystackRequest("/integration/payment_session_timeout");
  const timeout = providerObject(payload.data).payment_session_timeout;
  if (!validCheckoutTimeout(timeout)) throw new ConvexError({ code: "BILLING_TIMEOUT_NOT_CONFIGURED" });
  return timeout;
}

function requiresPlanChangeSupport(subscription: Doc<"businessSubscriptions"> | null, now: number) {
  return Boolean(subscription && subscription.amountKobo > 0 && (
    subscriptionMayRenew(subscription) ||
    (subscription.currentPeriodEnd ?? 0) > now || subscription.status === "past_due" && (subscription.graceEndsAt ?? 0) > now
  ));
}

function planChangeUnavailable(subscription: Doc<"businessSubscriptions">, now: number) {
  return subscription.amountKobo <= 0 || !["active", "cancel_at_period_end"].includes(subscription.status) || (subscription.currentPeriodEnd ?? 0) <= now;
}

async function planChangeTarget(ctx: QueryCtx | MutationCtx, plan: BillingPlan, billingInterval: BillingInterval) {
  const [policy, price] = await Promise.all([billingPolicyFor(ctx), priceFor(ctx, plan, billingInterval)]);
  if (!policy.checkoutEnabled || !price.enabled || !price.providerPlanCode || !billingProviderReady()) throw billingFailure("BILLING_UNAVAILABLE");
  return price;
}

function cleanEmail(identity: { email?: string }): string {
  const email = identity.email?.trim().toLowerCase();
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ConvexError({ code: "BILLING_EMAIL_REQUIRED" });
  return email;
}

type ProviderBinding = { providerCustomerCode?: string; providerSubscriptionCode?: string; providerEmailToken?: string; providerAuthorizationHash?: string };

async function subscriptionBindingKey(facts: ProviderBinding, planCode?: string) {
  if (!facts.providerCustomerCode || !facts.providerAuthorizationHash || !planCode) return undefined;
  return await sha256(JSON.stringify([facts.providerCustomerCode, planCode, facts.providerAuthorizationHash]));
}

function subscriptionByCode(ctx: QueryCtx | MutationCtx, code: string) {
  return ctx.db.query("businessSubscriptions").withIndex("by_provider_subscription", (index) => index.eq("provider", "paystack").eq("providerSubscriptionCode", code)).unique();
}

export const catalog = query({ args: {}, handler: async (ctx) => await catalogFor(ctx) });

export const previewCheckout = query({
  args: { ...checkoutOption, couponCode: v.string() },
  returns: v.union(v.object({ pricing: checkoutPricing }), v.object({ code: v.string() })),
  handler: async (ctx, args) => {
    const identity = await requireIdentity(ctx);
    const business = await ctx.db.query("businesses").withIndex("by_owner", (index) => index.eq("ownerId", identity.subject)).unique();
    if (!business || business.foundationVersion !== 1) return { code: "BUSINESS_REQUIRED" };
    try {
      const { pricing } = await checkoutOffer(ctx, { ...args, businessId: business._id }, Date.now());
      return { pricing };
    } catch (error) {
      if (error instanceof ConvexError && typeof error.data.code === "string") return { code: error.data.code };
      throw error;
    }
  },
});

export const overview = query({
  args: { now: v.number() },
  handler: async (ctx, args) => {
    const identity = await requireIdentity(ctx);
    const business = await ctx.db.query("businesses").withIndex("by_owner", (q) => q.eq("ownerId", identity.subject)).unique();
    if (!business || business.foundationVersion !== 1) return null;
    const subscription = await ctx.db.query("businessSubscriptions").withIndex("by_business", (q) => q.eq("businessId", business._id)).unique();
    // This timestamp only controls the reactive display. All mutations,
    // dispatches, quotas, and sweeps independently use trusted server time.
    const displayNow = Number.isFinite(args.now) && args.now > 0 ? args.now : 0;
    const now = displayNow || Date.now();
    const [access, intent, publicCatalog] = await Promise.all([billingAccess(ctx, business, displayNow), openCheckout(ctx, business._id, now), catalogFor(ctx)]);
    const grant = complimentaryAccess(subscription, now);
    const prepaid = subscription?.billingMode === "prepaid";
    const canSchedulePlanChange = Boolean(subscription && !planChangeUnavailable(subscription, now));
    return {
      businessId: business._id, plan: access.plan, status: access.status, billingInterval: subscription?.billingInterval ?? null, amountKobo: subscription?.amountKobo ?? 0,
      readOnly: access.readOnly, canUsePaidFeatures: access.canUsePaidFeatures, aiAvailable: access.aiAvailable, aiAllowanceExhausted: access.aiAllowanceExhausted,
      trialPendingActivation: access.trialPendingActivation, automation: access.automation, assistedConversationsUsed: access.assistedConversationsUsed,
      assistedConversationLimit: access.assistedConversationLimit, enabledGroupLimit: access.enabledGroupLimit, currentPeriodEnd: grant?.endsAt ?? subscription?.currentPeriodEnd ?? null,
      trialEndsAt: access.trialEndsAt, graceEndsAt: access.graceEndsAt, usagePeriodEnd: access.readOnly ? null : access.periodEnd, cancelAtPeriodEnd: subscription?.cancelAtPeriodEnd ?? false,
      scheduledChange: subscription?.scheduledChange ?? null, canSchedulePlanChange,
      canCancel: Boolean(subscriptionMayRenew(subscription) && subscription?.providerSubscriptionCode && subscription.providerEmailTokenCiphertext),
      renewalSyncPending: subscriptionMayRenew(subscription) && (!subscription?.providerSubscriptionCode || !subscription.providerEmailTokenCiphertext),
      requiresPlanChangeSupport: requiresPlanChangeSupport(subscription, now), prepaid, catalog: publicCatalog,
      checkoutOptions: BILLING_PLAN_KEYS.flatMap((plan) => BILLING_INTERVALS.filter((interval) => publicCatalog.plans[plan].prices[interval].available).map((billingInterval) => ({ plan, billingInterval }))),
      checkout: intent && (intent.state === "initializing" || intent.state === "pending") ? { reference: intent.reference, plan: intent.plan, billingInterval: intent.billingInterval, amountKobo: intent.amountKobo, prepaid: intent.billingMode === "prepaid", state: intent.state, authorizationUrl: paystackCheckoutUrl(intent.authorizationUrl), expiresAt: intent.expiresAt } : null,
    };
  },
});

export const prepareCheckout = internalMutation({
  args: { ownerId: v.string(), reference: v.string(), ...checkoutOption, couponCode: v.optional(v.string()), expectedPricing: v.optional(checkoutPricing), payerKey: v.optional(v.string()) },
  returns: v.union(v.object({ ready: v.literal(true), pricing: checkoutPricing, providerPlanCode: v.optional(v.string()) }), v.object({ ready: v.literal(false), code: v.string() })),
  handler: async (ctx, args) => {
    const business = await ctx.db.query("businesses").withIndex("by_owner", (q) => q.eq("ownerId", args.ownerId)).unique();
    if (!business || business.foundationVersion !== 1) return { ready: false as const, code: "BUSINESS_REQUIRED" as const };
    const current = await ctx.db.query("businessSubscriptions").withIndex("by_business", (q) => q.eq("businessId", business._id)).unique();
    const now = Date.now();
    if (requiresPlanChangeSupport(current, now)) return { ready: false as const, code: "PLAN_CHANGE_REQUIRES_SUPPORT" as const };
    if (await openCheckout(ctx, business._id, now)) return { ready: false as const, code: "CHECKOUT_IN_PROGRESS" as const };
    if (args.payerKey) {
      const payerKey = args.payerKey;
      const pending = await ctx.db.query("billingCheckoutIntents").withIndex("by_payer_state_expiry", (index) => index.eq("payerKey", payerKey).eq("state", "pending")).first();
      const initializing = pending ?? await ctx.db.query("billingCheckoutIntents").withIndex("by_payer_state_expiry", (index) => index.eq("payerKey", payerKey).eq("state", "initializing").gt("expiresAt", now)).first();
      if (initializing) return { ready: false as const, code: "CHECKOUT_IN_PROGRESS" as const };
    }
    const existingReference = await ctx.db.query("billingCheckoutIntents").withIndex("by_reference", (index) => index.eq("reference", args.reference)).unique();
    if (existingReference) return { ready: false as const, code: "CHECKOUT_REFERENCE_CONFLICT" as const };
    const offer = await checkoutOffer(ctx, { ...args, businessId: business._id }, now);
    const { pricing, providerPlanCode, coupon, billingMode } = offer;
    if (args.expectedPricing && !samePricing(args.expectedPricing, pricing)) return { ready: false as const, code: "BILLING_REVIEW_PRICE" };
    const benefits = await benefitsFor(ctx, args.plan);
    let couponClaimId: Id<"billingCouponClaims"> | undefined;
    if (coupon) {
      await ctx.db.patch(coupon._id, { reserved: coupon.reserved + 1 });
      couponClaimId = await ctx.db.insert("billingCouponClaims", { couponId: coupon._id, businessId: business._id, reference: args.reference, state: "reserved" });
    }
    await ctx.db.insert("billingCheckoutIntents", {
      ownerId: args.ownerId, reference: args.reference, plan: args.plan, billingInterval: args.billingInterval, payerKey: args.payerKey,
      businessId: business._id, currency: "NGN", providerPlanCode, amountKobo: pricing.amountKobo, benefits, billingMode,
      couponCode: coupon?.code, couponClaimId, state: "initializing", createdAt: now, expiresAt: now + checkoutHoldMs,
    });
    return { ready: true as const, pricing, providerPlanCode };
  },
});

function samePricing(left: CheckoutPricing, right: CheckoutPricing) {
  return left.listAmountKobo === right.listAmountKobo && left.amountKobo === right.amountKobo && left.renewalAmountKobo === right.renewalAmountKobo;
}

export const updateCheckout = internalMutation({
  args: { reference: v.string(), state: v.union(v.literal("pending"), v.literal("failed")), authorizationUrl: v.optional(v.string()), timeoutSeconds: v.optional(v.number()), providerRejected: v.optional(v.boolean()) },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const intent = await ctx.db.query("billingCheckoutIntents").withIndex("by_reference", (q) => q.eq("reference", args.reference)).unique();
    const now = Date.now();
    if (!intent || intent.expiresAt <= now) return false;
    if ((intent.state === "initializing" || (intent.state === "pending" && !intent.authorizationUrl && args.providerRejected === true)) && args.state === "failed") {
      await settleCoupon(ctx, intent, false);
      await ctx.db.patch(intent._id, { state: "failed", authorizationUrl: undefined, accessCode: undefined, nextReviewAt: undefined });
    } else if (intent.state === "initializing" && args.state === "pending" && validCheckoutTimeout(args.timeoutSeconds)) {
      const expiresAt = now + args.timeoutSeconds * 1_000 + paystackRequestTimeoutMs;
      await ctx.db.patch(intent._id, { state: "pending", expiresAt, nextReviewAt: expiresAt });
    } else if (intent.state === "pending" && args.state === "pending" && !intent.authorizationUrl && validCheckoutTimeout(args.timeoutSeconds)) {
      const authorizationUrl = paystackCheckoutUrl(args.authorizationUrl);
      if (!authorizationUrl) return false;
      const expiresAt = now + args.timeoutSeconds * 1_000;
      await ctx.db.patch(intent._id, { authorizationUrl, expiresAt, nextReviewAt: expiresAt });
    } else return false;
    return true;
  },
});

export const closeCheckout = internalMutation({
  args: { reference: v.string() }, returns: v.boolean(),
  handler: async (ctx, args) => {
    const intent = await ctx.db.query("billingCheckoutIntents").withIndex("by_reference", (index) => index.eq("reference", args.reference)).unique();
    if (!intent || intent.state === "completed") return false;
    if (intent.state === "failed" || intent.state === "expired") return true;
    if (intent.state !== "pending") return false;
    await settleCoupon(ctx, intent, false);
    await ctx.db.patch(intent._id, { state: "expired", authorizationUrl: undefined, accessCode: undefined, nextReviewAt: undefined });
    return true;
  },
});

export const checkoutForOwner = internalQuery({
  args: { ownerId: v.string(), reference: v.string() },
  returns: v.union(v.null(), v.object({ state: checkoutState, createdAt: v.number(), expiresAt: v.number() })),
  handler: async (ctx, args) => {
    const intent = await ctx.db.query("billingCheckoutIntents").withIndex("by_reference", (q) => q.eq("reference", args.reference)).unique();
    return intent?.ownerId === args.ownerId ? { state: intent.state, createdAt: intent.createdAt, expiresAt: intent.expiresAt } : null;
  },
});

export const checkoutForReview = internalQuery({
  args: { reference: v.string() },
  handler: async (ctx, args) => {
    const intent = await ctx.db.query("billingCheckoutIntents").withIndex("by_reference", (index) => index.eq("reference", args.reference)).unique();
    return intent ? { state: intent.state, createdAt: intent.createdAt, expiresAt: intent.expiresAt } : null;
  },
});

export const checkoutLegalAccepted = internalQuery({
  args: { ownerId: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => await hasCurrentLegalAcceptance(ctx, args.ownerId, "billing"),
});

export const accessForOwner = internalQuery({
  args: { ownerId: v.string() },
  returns: v.union(v.null(), v.object({ canUsePaidFeatures: v.boolean(), aiAvailable: v.boolean(), automation: v.boolean() })),
  handler: async (ctx, args) => {
    const business = await ctx.db.query("businesses").withIndex("by_owner", (q) => q.eq("ownerId", args.ownerId)).unique();
    if (!business || business.foundationVersion !== 1) return null;
    const access = await billingAccess(ctx, business);
    return { canUsePaidFeatures: access.canUsePaidFeatures, aiAvailable: access.aiAvailable, automation: access.automation };
  },
});

async function isNewPayment(ctx: MutationCtx, businessId: Id<"businesses">, facts: { reference: string; transactionId?: string; amountKobo: number; paidAt: number }) {
  const [reference, transaction] = await Promise.all([
    ctx.db.query("billingPayments").withIndex("by_provider_reference", (index) => index.eq("provider", "paystack").eq("reference", facts.reference)).unique(),
    facts.transactionId ? ctx.db.query("billingPayments").withIndex("by_provider_transaction", (index) => index.eq("provider", "paystack").eq("providerTransactionId", facts.transactionId)).first() : null,
  ]);
  if (transaction && transaction.reference !== facts.reference || reference && (reference.businessId !== businessId || reference.amountKobo !== facts.amountKobo || reference.status !== "success" || reference.providerTransactionId && facts.transactionId && reference.providerTransactionId !== facts.transactionId)) throw new Error("BILLING_PAYMENT_MISMATCH");
  return !reference && !transaction;
}

type SuccessfulPayment = ProviderBinding & { reference: string; amountKobo: number; currency: string; transactionId?: string; channel?: string; paidAt: number; providerPlanCode?: string };

async function deferredBindingForPayment(ctx: MutationCtx, bindingKey: string, intent: Doc<"billingCheckoutIntents">, paidAt: number, subscriptionCode?: string) {
  const candidates = await ctx.db.query("billingWebhookEvents").withIndex("by_binding_key_created", (index) => index.eq("bindingKey", bindingKey).gte("bindingCreatedAt", Math.max(intent.createdAt - bindingWindowMs, paidAt - bindingWindowMs)).lte("bindingCreatedAt", paidAt + bindingWindowMs)).take(6);
  if (candidates.length > 5) return null;
  const eligible = candidates.filter((event) => event.binding && event.binding.amountKobo === intent.amountKobo && (event.bindingExpiresAt ?? 0) > Date.now() && (!event.reference || event.reference === intent.reference) && (!subscriptionCode || subscriptionCode === event.binding.subscriptionCode));
  return eligible.length === 1 ? eligible[0] : null;
}

async function applySuccessfulPayment(ctx: MutationCtx, intent: Doc<"billingCheckoutIntents">, facts: SuccessfulPayment) {
  const prepaid = intent.billingMode === "prepaid";
  if (facts.reference !== intent.reference || facts.amountKobo !== intent.amountKobo || facts.currency !== intent.currency || facts.paidAt < intent.createdAt - 5 * 60_000 || facts.paidAt > Date.now() + 5 * 60_000 || (facts.providerPlanCode && facts.providerPlanCode !== intent.providerPlanCode) || (prepaid && facts.providerSubscriptionCode)) throw new Error("BILLING_PAYMENT_MISMATCH");
  const business = await ctx.db.get(intent.businessId);
  if (!business || business.foundationVersion !== 1 || business.ownerId !== intent.ownerId) throw new Error("BILLING_PAYMENT_MISMATCH");
  if (intent.state === "completed" || !await isNewPayment(ctx, business._id, facts)) return;
  const existing = await ctx.db.query("businessSubscriptions").withIndex("by_business", (q) => q.eq("businessId", intent.businessId)).unique();
  if (requiresPlanChangeSupport(existing, Date.now()) || (existing?.lastPaymentAt ?? 0) >= facts.paidAt) throw new Error("BILLING_PAYMENT_MISMATCH");
  const providerBindingKey = await subscriptionBindingKey(facts, intent.providerPlanCode);
  const deferred = providerBindingKey && !facts.providerEmailToken ? await deferredBindingForPayment(ctx, providerBindingKey, intent, facts.paidAt, facts.providerSubscriptionCode) : null;
  const providerSubscriptionCode = facts.providerSubscriptionCode ?? deferred?.binding?.subscriptionCode;
  if (providerSubscriptionCode && await subscriptionByCode(ctx, providerSubscriptionCode)) throw new Error("BILLING_PAYMENT_MISMATCH");
  const emailToken = facts.providerEmailToken ?? (deferred?.binding ? await decryptSecret(deferred.binding.emailTokenCiphertext, `billing:paystack-deferred:${deferred.binding.subscriptionCode}`) : undefined);
  const emailTokenCiphertext = providerSubscriptionCode && emailToken ? await encryptSecret(emailToken, `billing:${intent.businessId}:paystack-email-token`) : undefined;
  await settleCoupon(ctx, intent, true);
  await ctx.db.insert("billingPayments", { businessId: intent.businessId, provider: "paystack", reference: facts.reference, providerTransactionId: facts.transactionId, amountKobo: facts.amountKobo, currency: "NGN", status: "success", channel: facts.channel, couponCode: intent.couponCode, paidAt: facts.paidAt, createdAt: Date.now() });
  const periodStart = facts.paidAt;
  const patch = { provider: "paystack" as const, plan: intent.plan, billingInterval: intent.billingInterval, status: "active" as const, providerPlanCode: intent.providerPlanCode, providerCustomerCode: facts.providerCustomerCode, providerSubscriptionCode, providerEmailTokenCiphertext: emailTokenCiphertext, providerBindingKey, currency: "NGN" as const, amountKobo: intent.amountKobo, benefits: intent.benefits, billingMode: intent.billingMode, complimentary: undefined, scheduledChange: undefined, trialStartedAt: undefined, trialEndsAt: undefined, currentPeriodStart: periodStart, currentPeriodEnd: periodEndFrom(periodStart, intent.billingInterval), graceEndsAt: undefined, cancelAtPeriodEnd: false, cancelledAt: undefined, lastPaymentAt: facts.paidAt, updatedAt: Date.now() };
  if (existing) await ctx.db.patch(existing._id, patch);
  else await ctx.db.insert("businessSubscriptions", { businessId: intent.businessId, ...patch, createdAt: Date.now() });
  if (deferred) await finishDeferredBinding(ctx, deferred, { businessId: intent.businessId });
  await ctx.db.patch(intent._id, { state: "completed", authorizationUrl: undefined, accessCode: undefined, nextReviewAt: undefined, completedAt: Date.now() });
}

async function finishDeferredBinding(ctx: MutationCtx, event: Doc<"billingWebhookEvents">, outcome: { businessId: Id<"businesses"> } | { code: string }) {
  const processed = "businessId" in outcome;
  await ctx.db.patch(event._id, { ...outcome, state: processed ? "processed" : "failed", processedAt: Date.now(), binding: undefined, bindingKey: undefined, bindingCreatedAt: undefined, bindingExpiresAt: undefined });
}

export const reconcileVerifiedPayment = internalMutation({
  args: { reference: v.string(), amountKobo: v.number(), currency: v.string(), transactionId: v.optional(v.string()), channel: v.optional(v.string()), paidAt: v.number(), providerPlanCode: v.optional(v.string()), ...providerBindingFacts },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const intent = await ctx.db.query("billingCheckoutIntents").withIndex("by_reference", (q) => q.eq("reference", args.reference)).unique();
    if (!intent) return false;
    await applySuccessfulPayment(ctx, intent, args);
    return true;
  },
});

export const createCheckout = action({
  args: { ...checkoutOption, couponCode: v.optional(v.string()), expectedPricing: checkoutPricing },
  returns: v.object({ reference: v.string(), authorizationUrl: v.string() }),
  handler: async (ctx, args) => {
    const identity = await requireIdentity(ctx);
    if (!await ctx.runQuery(internal.billing.checkoutLegalAccepted, { ownerId: identity.subject })) {
      throw new ConvexError({ code: "LEGAL_ACCEPTANCE_REQUIRED", document: "billing" });
    }
    const email = cleanEmail(identity);
    const reference = `px-${Date.now().toString(36)}-${crypto.randomUUID().replaceAll("-", "")}`;
    const payerKey = await identityDigest("paystack-payer", email);
    const prepared = await ctx.runMutation(internal.billing.prepareCheckout, { ...args, ownerId: identity.subject, reference, payerKey });
    if (!prepared.ready) throw new ConvexError({ code: prepared.code });
    const { providerPlanCode, pricing: { amountKobo } } = prepared;
    try {
      // Check the processor-wide timeout first so a missing configuration fails
      // fast without leaving a second provider request in flight.
      const timeoutSeconds = await fetchCheckoutTimeout();
      let planPayload: Awaited<ReturnType<typeof paystackRequest>> | null = null;
      if (providerPlanCode) {
        try { planPayload = await paystackRequest(`/plan/${encodeURIComponent(providerPlanCode)}`); }
        catch (error) {
          // Paystack returns 400/404 when the plan code does not exist in the
          // current mode (for example a test-mode code with a live key).
          if (error instanceof Error && /^PAYSTACK_REQUEST_FAILED:(400|404)(:|$)/.test(error.message)) throw new ConvexError({ code: "BILLING_PLAN_MISMATCH" });
          throw error;
        }
      }
      if (providerPlanCode && !paystackPlanMatches(providerObject(planPayload?.data), providerPlanCode, amountKobo, args.billingInterval)) throw new ConvexError({ code: "BILLING_PLAN_MISMATCH" });
      if (!await ctx.runMutation(internal.billing.updateCheckout, { reference, state: "pending", timeoutSeconds })) throw new ConvexError({ code: "BILLING_UNAVAILABLE" });
      // Leave channels unset so Paystack shows every payment channel enabled for
      // the integration (card, bank transfer, USSD, Apple Pay, Payattitude, ...).
      const payload = await paystackRequest("/transaction/initialize", { method: "POST", body: { email, amount: amountKobo, currency: "NGN", ...(providerPlanCode ? { plan: providerPlanCode } : {}), reference, callback_url: `${siteUrl()}/billing?reference=${encodeURIComponent(reference)}`, metadata: { product: "pipelixr", checkout_reference: reference } } });
      const providerData = providerObject(payload.data);
      const authorizationUrl = paystackCheckoutUrl(providerData.authorization_url);
      if (!authorizationUrl || providerData.reference !== reference) throw new ConvexError({ code: "BILLING_UNAVAILABLE" });
      if (!await ctx.runMutation(internal.billing.updateCheckout, { reference, state: "pending", authorizationUrl, timeoutSeconds })) throw new ConvexError({ code: "BILLING_UNAVAILABLE" });
      return { reference, authorizationUrl };
    } catch (error) {
      const status = paystackErrorStatus(error);
      // A 4xx from initialization is a definitive rejection: no checkout exists
      // at Paystack, so release the hold. Timeouts and 5xx responses stay
      // pending so a possibly created transaction can still be verified.
      await ctx.runMutation(internal.billing.updateCheckout, { reference, state: "failed", providerRejected: status !== undefined && status >= 400 && status < 500 });
      throw error;
    }
  },
});

export const verifyCheckout = action({
  args: { reference: v.string() },
  returns: checkoutResult,
  handler: async (ctx, args): Promise<{ active: boolean; state: "confirmed" | "pending" | "closed" }> => {
    const identity = await requireIdentity(ctx);
    if (!/^px[-_][A-Za-z0-9_-]{1,116}$/.test(args.reference)) throw new ConvexError({ code: "INVALID_REFERENCE" });
    const intent = await ctx.runQuery(internal.billing.checkoutForOwner, { ownerId: identity.subject, reference: args.reference });
    if (!intent) throw new ConvexError({ code: "CHECKOUT_NOT_FOUND" });
    return await verifyExistingCheckout(ctx, args.reference, intent);
  },
});

async function verifyExistingCheckout(ctx: ActionCtx, reference: string, intent: { state: string; createdAt: number; expiresAt: number }): Promise<{ active: boolean; state: "confirmed" | "pending" | "closed" }> {
    if (intent.state === "completed") return { active: true, state: "confirmed" };
    if (intent.state === "failed" || intent.state === "expired") return { active: false, state: "closed" };
    if (intent.state === "initializing") return { active: false, state: "pending" };
    let payload;
    try { payload = await paystackRequest(`/transaction/verify/${encodeURIComponent(reference)}`); }
    catch (error) {
      // An expired intent whose reference Paystack never received (for example
      // initialization was rejected before a checkout URL was issued) cannot
      // be paid; close it instead of leaving the seller stuck on review.
      if (paystackReferenceNotFound(error) && Date.now() >= intent.expiresAt) {
        if (await ctx.runMutation(internal.billing.closeCheckout, { reference })) return { active: false, state: "closed" };
      }
      throw error;
    }
    const { status, ...facts } = await paystackFacts(providerObject(payload.data));
    if (facts.reference !== reference) throw new ConvexError({ code: "PAYMENT_REVIEW_REQUIRED" });
    if (status !== "success") {
      const now = Date.now();
      const terminal = status === "reversed" || (status === "failed" || status === "abandoned") && now >= intent.expiresAt && now >= intent.createdAt + await fetchCheckoutTimeout() * 1_000;
      if (terminal) {
        if (await ctx.runMutation(internal.billing.closeCheckout, { reference })) return { active: false, state: "closed" };
      }
      return { active: false, state: "pending" };
    }
    if (facts.amountKobo === undefined || !facts.currency || facts.paidAt === undefined) throw new ConvexError({ code: "PAYMENT_REVIEW_REQUIRED" });
    const active: boolean = await ctx.runMutation(internal.billing.reconcileVerifiedPayment, { ...facts, reference, amountKobo: facts.amountKobo, currency: facts.currency, paidAt: facts.paidAt });
    return { active, state: active ? "confirmed" : "pending" };
}

export const reviewExpiredCheckout = internalAction({
  args: { reference: v.string() }, returns: v.null(),
  handler: async (ctx, args) => {
    const intent = await ctx.runQuery(internal.billing.checkoutForReview, args);
    if (intent?.state === "pending") {
      try { await verifyExistingCheckout(ctx, args.reference, intent); }
      catch { return null; }
    }
    return null;
  },
});

export const recheckPayment = action({
  args: { reference: v.string() }, returns: checkoutResult,
  handler: async (ctx, args): Promise<{ active: boolean; state: "confirmed" | "pending" | "closed" }> => {
    const actor = await requireAdmin(ctx);
    const reference = args.reference.trim();
    if (!/^[A-Za-z0-9._=-]{1,120}$/.test(reference)) throw billingFailure("INVALID_REFERENCE");
    const intent = await ctx.runQuery(internal.billing.checkoutForReview, { reference });
    const result = intent ? await verifyExistingCheckout(ctx, reference, intent) : await verifyUnmatchedPayment(ctx, reference);
    await ctx.runMutation(internal.billing.logPaymentReview, { actor: actor.subject, reference, state: result.state });
    return result;
  },
});

async function verifyUnmatchedPayment(ctx: ActionCtx, reference: string) {
  const payload = await paystackRequest(`/transaction/verify/${encodeURIComponent(reference)}`);
  const facts = await paystackFacts(providerObject(payload.data));
  if (facts.reference !== reference) throw billingFailure("PAYMENT_REVIEW_REQUIRED");
  if (facts.status !== "success") return { active: false, state: "pending" as const };
  const result = await ctx.runMutation(internal.billing.processWebhook, { ...facts, eventType: "charge.success", eventDigest: `manual:${await sha256(JSON.stringify([reference, Date.now()]))}` });
  return { active: result.processed, state: result.processed ? "confirmed" as const : "pending" as const };
}

export const logPaymentReview = internalMutation({
  args: { actor: v.string(), reference: v.string(), state: v.string() }, returns: v.null(),
  handler: async (ctx, args) => {
    await recordBillingChange(ctx, args.actor, "Checked a payment", `Reference ${args.reference} · ${args.state}`);
    return null;
  },
});

export const cancellationDetails = internalQuery({
  args: { ownerId: v.string() },
  returns: v.union(v.null(), v.object({ subscriptionId: v.id("businessSubscriptions"), businessId: v.id("businesses"), subscriptionCode: v.string(), emailTokenCiphertext: v.string(), alreadyCancelled: v.boolean() })),
  handler: async (ctx, args) => {
    const business = await ctx.db.query("businesses").withIndex("by_owner", (q) => q.eq("ownerId", args.ownerId)).unique();
    if (!business || business.foundationVersion !== 1) return null;
    const subscription = await ctx.db.query("businessSubscriptions").withIndex("by_business", (q) => q.eq("businessId", business._id)).unique();
    return subscription?.providerSubscriptionCode && subscription.providerEmailTokenCiphertext ? { subscriptionId: subscription._id, businessId: business._id, subscriptionCode: subscription.providerSubscriptionCode, emailTokenCiphertext: subscription.providerEmailTokenCiphertext, alreadyCancelled: subscription.cancelAtPeriodEnd === true } : null;
  },
});

export const markCancellation = internalMutation({
  args: { subscriptionId: v.id("businessSubscriptions"), subscriptionCode: v.string(), actor: v.optional(v.string()), clearScheduledChange: v.optional(v.boolean()) },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const subscription = await ctx.db.get(args.subscriptionId);
    if (subscription?.providerSubscriptionCode !== args.subscriptionCode) return false;
    const now = Date.now();
    const patch: Partial<Doc<"businessSubscriptions">> = { updatedAt: now };
    let changed = false;
    let clearedSchedule = false;
    if (!subscription.cancelAtPeriodEnd) {
      patch.status = (subscription.currentPeriodEnd ?? 0) > now ? "cancel_at_period_end" : "cancelled";
      patch.cancelAtPeriodEnd = true;
      patch.cancelledAt = now;
      changed = true;
    }
    if (args.clearScheduledChange && subscription.scheduledChange) {
      patch.scheduledChange = undefined;
      clearedSchedule = true;
      changed = true;
    }
    if (changed) await ctx.db.patch(subscription._id, patch);
    if (args.actor) await recordBillingChange(ctx, args.actor, clearedSchedule ? "Stopped automatic renewal and cleared a scheduled plan change" : "Stopped automatic renewal", "The current paid period was not refunded or shortened.", subscription.businessId);
    return true;
  },
});

export const clearScheduledChangeForOwner = internalMutation({
  args: { ownerId: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const business = await ctx.db.query("businesses").withIndex("by_owner", (q) => q.eq("ownerId", args.ownerId)).unique();
    if (!business || business.foundationVersion !== 1) return false;
    const subscription = await ctx.db.query("businessSubscriptions").withIndex("by_business", (q) => q.eq("businessId", business._id)).unique();
    if (!subscription?.scheduledChange) return false;
    await ctx.db.patch(subscription._id, { scheduledChange: undefined, updatedAt: Date.now() });
    return true;
  },
});

export const cancelPaystackRenewal = internalAction({
  args: { subscriptionId: v.id("businessSubscriptions"), businessId: v.id("businesses"), subscriptionCode: v.string(), emailTokenCiphertext: v.string(), actor: v.optional(v.string()), clearScheduledChange: v.optional(v.boolean()) },
  returns: v.null(),
  handler: async (ctx, details) => {
    const emailToken = await decryptSecret(details.emailTokenCiphertext, `billing:${details.businessId}:paystack-email-token`);
    try {
      await paystackRequest("/subscription/disable", { method: "POST", body: { code: details.subscriptionCode, token: emailToken } });
    } catch (error) {
      try {
        const remote = providerObject((await paystackRequest(`/subscription/${encodeURIComponent(details.subscriptionCode)}`)).data);
        if (remote.subscription_code !== details.subscriptionCode || !["non-renewing", "cancelled", "completed"].includes(String(remote.status))) throw error;
      } catch { throw error; }
    }
    if (!await ctx.runMutation(internal.billing.markCancellation, { subscriptionId: details.subscriptionId, subscriptionCode: details.subscriptionCode, actor: details.actor, clearScheduledChange: details.clearScheduledChange })) throw new ConvexError({ code: "BILLING_PROVIDER_SYNC_PENDING" });
    return null;
  },
});

export const cancelSubscription = action({
  args: {},
  returns: v.object({ cancelAtPeriodEnd: v.boolean() }),
  handler: async (ctx) => {
    const identity = await requireIdentity(ctx);
    const details: { subscriptionId: Id<"businessSubscriptions">; businessId: Id<"businesses">; subscriptionCode: string; emailTokenCiphertext: string; alreadyCancelled: boolean } | null = await ctx.runQuery(internal.billing.cancellationDetails, { ownerId: identity.subject });
    if (!details) throw new ConvexError({ code: "BILLING_PROVIDER_SYNC_PENDING" });
    const { alreadyCancelled, ...target } = details;
    if (!alreadyCancelled) await ctx.runAction(internal.billing.cancelPaystackRenewal, target);
    await ctx.runMutation(internal.billing.clearScheduledChangeForOwner, { ownerId: identity.subject });
    return { cancelAtPeriodEnd: true };
  },
});

export const planChangeDetails = internalQuery({
  args: { ownerId: v.string(), ...checkoutOption },
  returns: v.union(v.null(), v.object({
    subscriptionId: v.id("businessSubscriptions"), businessId: v.id("businesses"),
    subscriptionCode: v.optional(v.string()), emailTokenCiphertext: v.optional(v.string()),
    requiresRenewalDisable: v.boolean(), alreadyScheduled: v.boolean(),
  })),
  handler: async (ctx, args) => {
    const business = await ctx.db.query("businesses").withIndex("by_owner", (q) => q.eq("ownerId", args.ownerId)).unique();
    if (!business || business.foundationVersion !== 1) return null;
    const subscription = await ctx.db.query("businessSubscriptions").withIndex("by_business", (q) => q.eq("businessId", business._id)).unique();
    const now = Date.now();
    if (!subscription || planChangeUnavailable(subscription, now)) throw billingFailure("PLAN_CHANGE_UNAVAILABLE");
    await planChangeTarget(ctx, args.plan, args.billingInterval);
    const samePlan = subscription.plan === args.plan && subscription.billingInterval === args.billingInterval;
    if (samePlan && subscriptionMayRenew(subscription) && !subscription.scheduledChange) throw billingFailure("PLAN_CHANGE_SAME_PLAN");
    const alreadyScheduled = subscription.scheduledChange?.plan === args.plan && subscription.scheduledChange.billingInterval === args.billingInterval;
    const requiresRenewalDisable = subscriptionMayRenew(subscription);
    if (requiresRenewalDisable && (!subscription.providerSubscriptionCode || !subscription.providerEmailTokenCiphertext)) throw billingFailure("BILLING_PROVIDER_SYNC_PENDING");
    return {
      subscriptionId: subscription._id, businessId: business._id,
      subscriptionCode: subscription.providerSubscriptionCode, emailTokenCiphertext: subscription.providerEmailTokenCiphertext,
      requiresRenewalDisable, alreadyScheduled,
    };
  },
});

export const commitScheduledChange = internalMutation({
  args: { ownerId: v.string(), ...checkoutOption },
  returns: v.null(),
  handler: async (ctx, args) => {
    const business = await ctx.db.query("businesses").withIndex("by_owner", (q) => q.eq("ownerId", args.ownerId)).unique();
    if (!business || business.foundationVersion !== 1) throw billingFailure("BUSINESS_REQUIRED");
    const subscription = await ctx.db.query("businessSubscriptions").withIndex("by_business", (q) => q.eq("businessId", business._id)).unique();
    const now = Date.now();
    if (!subscription || planChangeUnavailable(subscription, now)) throw billingFailure("PLAN_CHANGE_UNAVAILABLE");
    await planChangeTarget(ctx, args.plan, args.billingInterval);
    if (subscription.plan === args.plan && subscription.billingInterval === args.billingInterval && subscriptionMayRenew(subscription) && !subscription.scheduledChange) throw billingFailure("PLAN_CHANGE_SAME_PLAN");
    if (subscription.scheduledChange?.plan === args.plan && subscription.scheduledChange.billingInterval === args.billingInterval) return null;
    await ctx.db.patch(subscription._id, { scheduledChange: { plan: args.plan, billingInterval: args.billingInterval, requestedAt: now }, updatedAt: now });
    return null;
  },
});

export const schedulePlanChange = action({
  args: checkoutOption,
  returns: v.null(),
  handler: async (ctx, args) => {
    const identity = await requireIdentity(ctx);
    const details = await ctx.runQuery(internal.billing.planChangeDetails, { ownerId: identity.subject, ...args });
    if (!details) throw billingFailure("BUSINESS_REQUIRED");
    if (details.alreadyScheduled) return null;
    if (details.requiresRenewalDisable) {
      if (!details.subscriptionCode || !details.emailTokenCiphertext) throw billingFailure("BILLING_PROVIDER_SYNC_PENDING");
      await ctx.runAction(internal.billing.cancelPaystackRenewal, {
        subscriptionId: details.subscriptionId, businessId: details.businessId,
        subscriptionCode: details.subscriptionCode, emailTokenCiphertext: details.emailTokenCiphertext,
      });
    }
    await ctx.runMutation(internal.billing.commitScheduledChange, { ownerId: identity.subject, ...args });
    return null;
  },
});

export const stopBusinessRenewal = action({
  args: { businessId: v.id("businesses"), subscriptionId: v.id("businessSubscriptions"), expectedUpdatedAt: v.number() }, returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const actor = await requireRecentBillingAdmin(ctx);
    const target = await ctx.runQuery(internal.billing.adminCancellationDetails, args);
    if (target) await ctx.runAction(internal.billing.cancelPaystackRenewal, { ...target, actor: actor.subject });
    return null;
  },
});

export const adminCancellationDetails = internalQuery({
  args: { businessId: v.id("businesses"), subscriptionId: v.id("businessSubscriptions"), expectedUpdatedAt: v.number() },
  handler: async (ctx, args) => {
    await requireRecentBillingAdmin(ctx);
    const [business, subscription] = await Promise.all([ctx.db.get(args.businessId), ctx.db.get(args.subscriptionId)]);
    if (!business || business.foundationVersion !== 1 || !subscription || subscription.businessId !== business._id) throw billingFailure("BILLING_NOT_FOUND");
    if (!subscriptionMayRenew(subscription)) return null;
    if (subscription.updatedAt !== args.expectedUpdatedAt) throw billingFailure("BILLING_SETTINGS_CHANGED");
    if (!subscription.providerSubscriptionCode || !subscription.providerEmailTokenCiphertext) throw billingFailure("BILLING_PROVIDER_SYNC_PENDING");
    return { businessId: business._id, subscriptionId: subscription._id, subscriptionCode: subscription.providerSubscriptionCode, emailTokenCiphertext: subscription.providerEmailTokenCiphertext };
  },
});

export const processWebhook = internalMutation({
  args: { eventDigest: v.string(), eventType: v.string(), reference: v.optional(v.string()), status: v.optional(v.string()), amountKobo: v.optional(v.number()), currency: v.optional(v.string()), transactionId: v.optional(v.string()), channel: v.optional(v.string()), paidAt: v.optional(v.number()), providerPlanCode: v.optional(v.string()), ...providerBindingFacts, subscriptionCreatedAt: v.optional(v.number()) },
  returns: v.object({ processed: v.boolean() }),
  handler: async (ctx, args) => {
    const duplicate = await ctx.db.query("billingWebhookEvents").withIndex("by_provider_digest", (q) => q.eq("provider", "paystack").eq("eventDigest", args.eventDigest)).unique();
    if (duplicate) return { processed: duplicate.state === "processed" };
    const now = Date.now();
    const intent = args.reference ? await ctx.db.query("billingCheckoutIntents").withIndex("by_reference", (q) => q.eq("reference", args.reference!)).unique() : null;
    const byCode = args.providerSubscriptionCode ? await subscriptionByCode(ctx, args.providerSubscriptionCode) : null;
    const createdAt = args.subscriptionCreatedAt;
    const isCreation = args.eventType === "subscription.create";
    const bindingKey = await subscriptionBindingKey(args, args.providerPlanCode);
    const canDefer = isCreation && bindingKey !== undefined && args.providerSubscriptionCode !== undefined && args.providerEmailToken !== undefined && args.amountKobo !== undefined && args.amountKobo > 0 && Number.isSafeInteger(args.amountKobo) && createdAt !== undefined && createdAt >= now - bindingRetentionMs && createdAt <= now + bindingWindowMs;
    let subscription = byCode;
    if (!subscription && bindingKey && (!args.providerSubscriptionCode || canDefer)) {
      const candidates = await ctx.db.query("businessSubscriptions").withIndex("by_provider_binding", (index) => index.eq("providerBindingKey", bindingKey)).take(2);
      const candidate = candidates.length === 1 ? candidates[0] : null;
      if (candidate && (isCreation
        ? canDefer && !candidate.providerSubscriptionCode && candidate.amountKobo === args.amountKobo && candidate.currentPeriodStart !== undefined && createdAt !== undefined && Math.abs(candidate.currentPeriodStart - createdAt) <= bindingWindowMs
        : !args.providerSubscriptionCode && candidate.providerSubscriptionCode)) subscription = candidate;
    }
    if (subscription && (args.providerCustomerCode && subscription.providerCustomerCode && args.providerCustomerCode !== subscription.providerCustomerCode || args.providerPlanCode && args.providerPlanCode !== subscription.providerPlanCode || intent && intent.businessId !== subscription.businessId || (await ctx.db.get(subscription.businessId))?.foundationVersion !== 1)) subscription = null;
    let processed = false;
    let reviewCode: string | undefined;
    let deferred: Pick<Doc<"billingWebhookEvents">, "binding" | "bindingKey" | "bindingCreatedAt" | "bindingExpiresAt"> | undefined;
    try {
      if (args.eventType === "charge.success" && args.status === "success" && intent && args.reference && args.amountKobo !== undefined && args.currency && args.paidAt) {
        await applySuccessfulPayment(ctx, intent, { ...args, reference: args.reference, amountKobo: args.amountKobo, currency: args.currency, paidAt: args.paidAt });
        processed = true;
      } else if (args.eventType === "charge.success" && args.status === "success" && !intent && subscription && subscription.billingMode !== "prepaid" && args.reference && args.amountKobo === subscription.amountKobo && args.amountKobo > 0 && args.currency === subscription.currency && args.paidAt && args.paidAt <= now + 5 * 60_000 && subscription.lastPaymentAt !== undefined) {
        if (await isNewPayment(ctx, subscription.businessId, { reference: args.reference, transactionId: args.transactionId, amountKobo: args.amountKobo, paidAt: args.paidAt })) {
          if (args.paidAt <= subscription.lastPaymentAt || subscription.cancelAtPeriodEnd || subscription.status === "cancelled" || args.paidAt < (subscription.currentPeriodEnd ?? 0) - 3 * 86_400_000) throw new Error("BILLING_PAYMENT_MISMATCH");
          await ctx.db.insert("billingPayments", { businessId: subscription.businessId, provider: "paystack", reference: args.reference, providerTransactionId: args.transactionId, amountKobo: args.amountKobo, currency: "NGN", status: "success", channel: args.channel, paidAt: args.paidAt, createdAt: now });
          const start = Math.max(subscription.currentPeriodEnd ?? 0, args.paidAt);
          await ctx.db.patch(subscription._id, { status: "active", currentPeriodStart: start, currentPeriodEnd: periodEndFrom(start, subscription.billingInterval), graceEndsAt: undefined, lastPaymentAt: args.paidAt, updatedAt: now });
        }
        processed = true;
      } else if ((isCreation || args.eventType === "subscription.enable") && subscription && args.providerSubscriptionCode) {
        await ctx.db.patch(subscription._id, { providerCustomerCode: args.providerCustomerCode ?? subscription.providerCustomerCode, providerSubscriptionCode: args.providerSubscriptionCode ?? subscription.providerSubscriptionCode, ...(args.providerEmailToken ? { providerEmailTokenCiphertext: await encryptSecret(args.providerEmailToken, `billing:${subscription.businessId}:paystack-email-token`) } : {}), updatedAt: now });
        const previous = await ctx.db.query("billingWebhookEvents").withIndex("by_binding_subscription", (index) => index.eq("binding.subscriptionCode", args.providerSubscriptionCode)).first();
        if (previous && previous.bindingKey === subscription.providerBindingKey) await finishDeferredBinding(ctx, previous, { businessId: subscription.businessId });
        processed = true;
      } else if (isCreation) {
        if (canDefer && !byCode && bindingKey && args.providerSubscriptionCode && args.providerEmailToken && args.amountKobo !== undefined && createdAt !== undefined) {
          const previous = await ctx.db.query("billingWebhookEvents").withIndex("by_binding_subscription", (index) => index.eq("binding.subscriptionCode", args.providerSubscriptionCode)).first();
          if (!previous) deferred = { bindingKey, bindingCreatedAt: createdAt, bindingExpiresAt: now + bindingRetentionMs, binding: { subscriptionCode: args.providerSubscriptionCode, amountKobo: args.amountKobo, emailTokenCiphertext: await encryptSecret(args.providerEmailToken, `billing:paystack-deferred:${args.providerSubscriptionCode}`) } };
        } else reviewCode = "BILLING_SUBSCRIPTION_BINDING_REVIEW_REQUIRED";
      } else if ((args.eventType === "invoice.payment_failed" || args.eventType === "charge.failed" && !intent) && subscriptionMayRenew(subscription) && subscription && ["active", "past_due"].includes(subscription.status) && (args.paidAt === undefined || args.paidAt > (subscription.lastPaymentAt ?? 0))) {
        const graceEndsAt = subscription.status === "past_due" && subscription.graceEndsAt
          ? subscription.graceEndsAt
          : now + (await billingPolicyFor(ctx)).graceDays * 86_400_000;
        await ctx.db.patch(subscription._id, { status: "past_due", graceEndsAt, updatedAt: now });
        processed = true;
      } else if ((args.eventType === "subscription.disable" || args.eventType === "subscription.not_renew") && subscription) {
        await ctx.db.patch(subscription._id, { status: (subscription.currentPeriodEnd ?? 0) > now ? "cancel_at_period_end" : "cancelled", cancelAtPeriodEnd: true, cancelledAt: now, updatedAt: now });
        processed = true;
      }
      if (!processed && !deferred && !reviewCode && args.eventType === "charge.success" && args.status === "success") reviewCode = "BILLING_PAYMENT_UNMATCHED";
      await ctx.db.insert("billingWebhookEvents", { provider: "paystack", eventDigest: args.eventDigest, eventType: args.eventType.slice(0, 120), state: processed ? "processed" : deferred ? "deferred" : reviewCode ? "failed" : "ignored", receivedAt: now, processedAt: Date.now(), businessId: intent?.businessId ?? subscription?.businessId, reference: args.reference, code: reviewCode, ...deferred });
      return { processed };
    } catch (error) {
      const code = error instanceof Error ? error.message.slice(0, 120) : "PROCESSING_FAILED";
      // A verified but commercially invalid charge will never become valid on
      // provider retry. Persist the rejection and acknowledge it once. Other
      // failures roll back so Paystack receives a non-2xx and retries later.
      if (code === "BILLING_PAYMENT_MISMATCH") {
        await ctx.db.insert("billingWebhookEvents", { provider: "paystack", eventDigest: args.eventDigest, eventType: args.eventType.slice(0, 120), state: "failed", receivedAt: now, processedAt: Date.now(), businessId: intent?.businessId ?? subscription?.businessId, reference: args.reference, code });
        return { processed: false };
      }
      throw error;
    }
  },
});

export const sweep = internalMutation({
  args: {}, returns: v.null(),
  handler: async (ctx) => {
    const now = Date.now();
    for (const status of ["trialing", "active", "cancel_at_period_end", "past_due"] as const) {
      const expired = status === "past_due"
        ? await ctx.db.query("businessSubscriptions").withIndex("by_status_grace_end", (index) => index.eq("status", status).lte("graceEndsAt", now)).take(100)
        : await ctx.db.query("businessSubscriptions").withIndex("by_status_period_end", (index) => index.eq("status", status).lte("currentPeriodEnd", now)).take(100);
      for (const subscription of expired) {
        const nextStatus = subscription.cancelAtPeriodEnd ? "cancelled" : "expired";
        await ctx.db.patch(subscription._id, { status: nextStatus, updatedAt: now });
        const business = await ctx.db.get(subscription.businessId);
        if (business && !complimentaryAccess(subscription, now)) await ctx.db.patch(business._id, { ...aiAssistantPatch(business, false, now), killSwitch: true, customerAutoReplyEnabled: false, groupAutoReplyEnabled: false });
      }
    }
    const grants = await ctx.db.query("businessSubscriptions").withIndex("by_complimentary_end", (index) => index.gt("complimentary.endsAt", 0).lte("complimentary.endsAt", now)).take(100);
    for (const subscription of grants) {
      await ctx.db.patch(subscription._id, { complimentary: undefined, updatedAt: now });
      const business = await ctx.db.get(subscription.businessId);
      if (business && (await billingAccess(ctx, business, now)).readOnly) await ctx.db.patch(business._id, { ...aiAssistantPatch(business, false, now), killSwitch: true, customerAutoReplyEnabled: false, groupAutoReplyEnabled: false });
    }
    const checkoutIntents = await ctx.db.query("billingCheckoutIntents").withIndex("by_state_expiry", (q) => q.eq("state", "initializing").lte("expiresAt", now)).take(100);
    for (const intent of checkoutIntents) {
      await settleCoupon(ctx, intent, false);
      await ctx.db.patch(intent._id, { state: "expired" });
    }
    if (paystackConfigured()) {
      const pending = await ctx.db.query("billingCheckoutIntents").withIndex("by_state_review", (index) => index.eq("state", "pending").gt("nextReviewAt", 0).lte("nextReviewAt", now)).take(20);
      for (const intent of pending) {
        await ctx.db.patch(intent._id, { nextReviewAt: now + (now - intent.createdAt > 86_400_000 ? 24 : 1) * 3_600_000 });
        await ctx.scheduler.runAfter(0, internal.billing.reviewExpiredCheckout, { reference: intent.reference });
      }
    }
    const deferred = await ctx.db.query("billingWebhookEvents").withIndex("by_state_binding_expiry", (index) => index.eq("state", "deferred").lte("bindingExpiresAt", now)).take(100);
    for (const event of deferred) await finishDeferredBinding(ctx, event, { code: "BILLING_SUBSCRIPTION_BINDING_UNMATCHED" });
    return null;
  },
});
