import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { amountFor, BILLING_INTERVALS, BILLING_PLAN_KEYS, BILLING_PLANS, DEFAULT_BILLING_POLICY, defaultPlanContent, MAX_BILLING_AMOUNT_KOBO, MIN_BILLING_AMOUNT_KOBO, type BillingInterval, type BillingPlan, type CheckoutPricing, type PlanBenefits, type PublicBillingCatalog } from "./billingCatalog";
import { planCodeFor, siteUrl } from "./billingPlans";
import { paystackConfigured } from "./paystack";

type ReadCtx = Pick<QueryCtx, "db">;
const dayMs = 86_400_000;

export const billingFailure = (code: string) => new ConvexError({ code });

export function billingInteger(value: number, minimum: number, maximum: number) {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) throw billingFailure("BILLING_INVALID_VALUE");
  return value;
}

export function billingAmount(amountKobo: number) {
  return billingInteger(amountKobo, MIN_BILLING_AMOUNT_KOBO, MAX_BILLING_AMOUNT_KOBO);
}

export function cleanCouponCode(value: string) {
  const code = value.trim().toUpperCase();
  return /^[A-Z0-9][A-Z0-9-]{2,31}$/.test(code) ? code : null;
}

export function billingProviderReady() {
  if (!paystackConfigured()) return false;
  try { siteUrl(); return true; } catch { return false; }
}

export function legacyBenefits(plan: BillingPlan): PlanBenefits {
  const { assistedConversationLimit, enabledGroupLimit, automation } = BILLING_PLANS[plan];
  return { assistedConversationLimit, enabledGroupLimit, automation };
}

export function policyRecord(ctx: ReadCtx) {
  return ctx.db.query("billingPolicies").withIndex("by_key", (index) => index.eq("key", "default")).unique();
}

export async function billingPolicyFor(ctx: ReadCtx) {
  return (await policyRecord(ctx))?.policy ?? DEFAULT_BILLING_POLICY;
}

export function benefitsRecord(ctx: ReadCtx, plan: BillingPlan) {
  return ctx.db.query("billingPlanBenefits").withIndex("by_plan", (index) => index.eq("plan", plan)).unique();
}

export async function benefitsFor(ctx: ReadCtx, plan: BillingPlan) {
  return (await benefitsRecord(ctx, plan))?.benefits ?? legacyBenefits(plan);
}

export function contentRecord(ctx: ReadCtx, plan: BillingPlan) {
  return ctx.db.query("billingPlanContent").withIndex("by_plan", (index) => index.eq("plan", plan)).unique();
}

export async function contentFor(ctx: ReadCtx, plan: BillingPlan) {
  const stored = await contentRecord(ctx, plan);
  return stored?.content ?? defaultPlanContent(plan, await benefitsFor(ctx, plan));
}

export function priceRecord(ctx: ReadCtx, plan: BillingPlan, interval: BillingInterval) {
  return ctx.db.query("billingPrices").withIndex("by_plan_interval", (index) => index.eq("plan", plan).eq("billingInterval", interval)).unique();
}

export async function priceFor(ctx: ReadCtx, plan: BillingPlan, interval: BillingInterval) {
  const stored = await priceRecord(ctx, plan, interval);
  if (stored) return stored;
  let providerPlanCode: string | undefined;
  if (plan !== "scale") {
    try { providerPlanCode = planCodeFor(plan, interval); } catch { providerPlanCode = undefined; }
  }
  return { amountKobo: amountFor(plan, interval), enabled: plan !== "scale", providerPlanCode, revision: 0 };
}

export async function catalogFor(ctx: ReadCtx): Promise<PublicBillingCatalog> {
  const policy = await billingPolicyFor(ctx);
  const canCheckout = billingProviderReady() && policy.checkoutEnabled;
  const plans = await Promise.all(BILLING_PLAN_KEYS.map(async (plan) => {
    const [benefits, storedContent, ...prices] = await Promise.all([benefitsFor(ctx, plan), contentRecord(ctx, plan), ...BILLING_INTERVALS.map(async (interval) => {
      const { amountKobo, enabled, providerPlanCode } = await priceFor(ctx, plan, interval);
      return { amountKobo, enabled, available: enabled && canCheckout && Boolean(providerPlanCode) };
    })] as const);
    const content = storedContent?.content ?? defaultPlanContent(plan, benefits);
    return [plan, { benefits, content, prices: { monthly: prices[0], annual: prices[1] } }] as const;
  }));
  return { policy, plans: { starter: plans[0][1], growth: plans[1][1], scale: plans[2][1] } };
}

export async function newTrial(ctx: ReadCtx, now: number) {
  const [policy, growth] = await Promise.all([billingPolicyFor(ctx), benefitsFor(ctx, "growth")]);
  // The trial clock starts when the seller connects WhatsApp or assists their
  // first customer chat. Until then, trialEndsAt is the setup deadline, so a
  // dormant signup cannot bank an unlimited free trial.
  const setupDeadline = now + policy.trialDays * dayMs;
  return {
    provider: "paystack" as const, plan: "growth" as const, billingInterval: "monthly" as const,
    status: policy.trialDays > 0 ? "trialing" as const : "expired" as const,
    currency: "NGN" as const, amountKobo: 0,
    trialEndsAt: policy.trialDays > 0 ? setupDeadline : undefined, currentPeriodStart: now, currentPeriodEnd: setupDeadline,
    benefits: { ...growth, assistedConversationLimit: policy.trialChatLimit }, cancelAtPeriodEnd: false, createdAt: now, updatedAt: now,
  };
}

export function couponByCode(ctx: ReadCtx, code: string) {
  return ctx.db.query("billingCoupons").withIndex("by_code", (index) => index.eq("code", code)).unique();
}

export async function checkoutOffer(ctx: ReadCtx, args: { businessId: Id<"businesses">; plan: BillingPlan; billingInterval: BillingInterval; couponCode?: string }, now: number) {
  const [policy, price] = await Promise.all([billingPolicyFor(ctx), priceFor(ctx, args.plan, args.billingInterval)]);
  if (!policy.checkoutEnabled || !price.enabled || !billingProviderReady()) throw billingFailure("BILLING_UNAVAILABLE");
  if (args.couponCode !== undefined) {
    const code = cleanCouponCode(args.couponCode);
    const coupon = code ? await couponByCode(ctx, code) : null;
    if (!coupon?.enabled || coupon.plan !== args.plan || coupon.billingInterval !== args.billingInterval || coupon.listAmountKobo !== price.amountKobo || (coupon.expiresAt ?? Infinity) <= now) throw billingFailure("COUPON_NOT_AVAILABLE");
    if (coupon.redeemed + coupon.reserved >= (coupon.maxRedemptions ?? Infinity)) throw billingFailure("COUPON_LIMIT_REACHED");
    const claim = await ctx.db.query("billingCouponClaims").withIndex("by_coupon_business", (index) => index.eq("couponId", coupon._id).eq("businessId", args.businessId)).unique();
    if (claim) throw billingFailure(claim.state === "redeemed" ? "COUPON_ALREADY_USED" : "CHECKOUT_IN_PROGRESS");
    if (coupon.mode === "recurring" && !coupon.providerPlanCode) throw billingFailure("BILLING_UNAVAILABLE");
    const pricing: CheckoutPricing = { listAmountKobo: coupon.listAmountKobo, amountKobo: coupon.amountKobo, renewalAmountKobo: coupon.mode === "recurring" ? coupon.amountKobo : null };
    return { pricing, providerPlanCode: coupon.providerPlanCode, billingMode: coupon.mode, coupon };
  }
  if (!price.providerPlanCode) throw billingFailure("BILLING_UNAVAILABLE");
  return { pricing: { listAmountKobo: price.amountKobo, amountKobo: price.amountKobo, renewalAmountKobo: price.amountKobo }, providerPlanCode: price.providerPlanCode, billingMode: "recurring" as const, coupon: null };
}

export async function settleCoupon(ctx: MutationCtx, intent: Pick<Doc<"billingCheckoutIntents">, "couponClaimId" | "reference">, redeemed: boolean) {
  if (!intent.couponClaimId) return;
  const claim = await ctx.db.get(intent.couponClaimId);
  if (!claim || claim.reference !== intent.reference) {
    if (redeemed) throw new Error("BILLING_PAYMENT_MISMATCH");
    return;
  }
  if (claim.state === "redeemed") return;
  const coupon = await ctx.db.get(claim.couponId);
  if (!coupon || coupon.reserved < 1) throw new Error("BILLING_COUPON_REVIEW_REQUIRED");
  await ctx.db.patch(coupon._id, { reserved: coupon.reserved - 1, redeemed: coupon.redeemed + Number(redeemed) });
  if (redeemed) await ctx.db.patch(claim._id, { state: "redeemed" });
  else await ctx.db.delete(claim._id);
}

export function recordBillingChange(ctx: MutationCtx, actor: string, label: string, detail: string, businessId?: Id<"businesses">) {
  return ctx.db.insert("billingAdminHistory", { actor, label, detail, businessId });
}
