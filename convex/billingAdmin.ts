import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { action, internalMutation, internalQuery, mutation, query, type ActionCtx } from "./_generated/server";
import { requireAdmin } from "./lib/adminAuthorization";
import { BILLING_INTERVALS, BILLING_PLAN_KEYS, BILLING_PLANS, defaultPlanContent, discountedAmount, type BillingInterval, type BillingPlan, type PlanContent } from "./lib/billingCatalog";
import { benefitsFor, benefitsRecord, billingAmount, billingFailure, billingInteger, billingPolicyFor, billingProviderReady, catalogFor, cleanCouponCode, contentRecord, couponByCode, policyRecord, priceFor, priceRecord, recordBillingChange } from "./lib/billingSettings";
import { billingBenefits, billingCouponMode, billingDiscountKind, billingInterval, billingPlan, billingPlanContent, billingPolicy } from "./lib/billingValidators";
import { paystackInterval, paystackPlanMatches, paystackRequest, paystackRequestTimeoutMs, providerObject } from "./lib/paystack";

const priceFields = { plan: billingPlan, billingInterval, amountKobo: v.number(), enabled: v.boolean(), revision: v.number() };
const couponRules = { expiresAt: v.optional(v.number()), maxRedemptions: v.optional(v.number()) };
const couponFields = { code: v.string(), plan: billingPlan, billingInterval, kind: billingDiscountKind, discount: v.number(), mode: billingCouponMode, ...couponRules };
const dayMs = 86_400_000;

const priceText = (amountKobo: number) => `NGN ${(amountKobo / 100).toFixed(2)}`;

export const settings = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const [catalog, policy, plans] = await Promise.all([
      catalogFor(ctx), policyRecord(ctx), Promise.all(BILLING_PLAN_KEYS.map(async (plan) => {
        const [benefits, content, ...prices] = await Promise.all([benefitsRecord(ctx, plan), contentRecord(ctx, plan), ...BILLING_INTERVALS.map(async (interval) => {
          const { amountKobo, enabled, revision, providerPlanCode } = await priceFor(ctx, plan, interval);
          return { billingInterval: interval, amountKobo, enabled, revision, connected: Boolean(providerPlanCode) };
        })] as const);
        return { plan, revision: benefits?.revision ?? 0, content: { ...(content?.content ?? defaultPlanContent(plan, benefits?.benefits ?? { assistedConversationLimit: BILLING_PLANS[plan].assistedConversationLimit, enabledGroupLimit: BILLING_PLANS[plan].enabledGroupLimit, automation: BILLING_PLANS[plan].automation })), revision: content?.revision ?? 0 }, prices };
      })),
    ]);
    return { catalog, policyRevision: policy?.revision ?? 0, plans, paymentConnectionReady: billingProviderReady(), paymentMode: process.env.PAYSTACK_SECRET_KEY?.startsWith("sk_live_") ? "live" as const : "test" as const };
  },
});

export const savePolicy = mutation({
  args: { policy: billingPolicy, revision: v.number() },
  handler: async (ctx, args) => {
    const actor = await requireAdmin(ctx);
    const previous = await policyRecord(ctx);
    if ((previous?.revision ?? 0) !== args.revision) throw billingFailure("BILLING_SETTINGS_CHANGED");
    const contactEmail = args.policy.contactEmail.trim().toLowerCase();
    if (contactEmail.length > 254 || !/^[a-z0-9.!#$&'*+/=_~-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(contactEmail)) throw billingFailure("BILLING_INVALID_EMAIL");
    const policy = {
      checkoutEnabled: args.policy.checkoutEnabled, trialDays: billingInteger(args.policy.trialDays, 0, 90),
      trialChatLimit: billingInteger(args.policy.trialChatLimit, 1, 10_000), graceDays: billingInteger(args.policy.graceDays, 0, 30), contactEmail,
    };
    const before = await billingPolicyFor(ctx);
    const changes = [
      before.checkoutEnabled !== policy.checkoutEnabled && `New online payments ${policy.checkoutEnabled ? "opened" : "paused"}`,
      before.trialDays !== policy.trialDays && `Trial: ${before.trialDays} → ${policy.trialDays} days`,
      before.trialChatLimit !== policy.trialChatLimit && `Trial chats: ${before.trialChatLimit} → ${policy.trialChatLimit}`,
      before.graceDays !== policy.graceDays && `Extra time after a failed renewal: ${before.graceDays} → ${policy.graceDays} days`,
      before.contactEmail !== policy.contactEmail && `Billing email: ${before.contactEmail} → ${policy.contactEmail}`,
    ].filter(Boolean);
    if (!changes.length) return null;
    if (previous) await ctx.db.patch(previous._id, { policy, revision: args.revision + 1 });
    else await ctx.db.insert("billingPolicies", { key: "default", policy, revision: 1 });
    await recordBillingChange(ctx, actor.subject, "Updated billing rules", changes.join(" · "));
    return null;
  },
});

export const saveBenefits = mutation({
  args: { plan: billingPlan, benefits: billingBenefits, revision: v.number() },
  handler: async (ctx, args) => {
    const actor = await requireAdmin(ctx);
    const previous = await benefitsRecord(ctx, args.plan);
    if ((previous?.revision ?? 0) !== args.revision) throw billingFailure("BILLING_SETTINGS_CHANGED");
    const benefits = {
      assistedConversationLimit: billingInteger(args.benefits.assistedConversationLimit, 1, 100_000),
      enabledGroupLimit: args.benefits.automation ? billingInteger(args.benefits.enabledGroupLimit, 0, 100) : 0,
      automation: args.benefits.automation,
    };
    const before = await benefitsFor(ctx, args.plan);
    if (before.assistedConversationLimit === benefits.assistedConversationLimit && before.enabledGroupLimit === benefits.enabledGroupLimit && before.automation === benefits.automation) return null;
    if (previous) await ctx.db.patch(previous._id, { benefits, revision: args.revision + 1 });
    else await ctx.db.insert("billingPlanBenefits", { plan: args.plan, benefits, revision: 1 });
    await recordBillingChange(ctx, actor.subject, "Updated plan benefits", `${BILLING_PLANS[args.plan].name}: ${before.assistedConversationLimit} → ${benefits.assistedConversationLimit} chats, ${before.enabledGroupLimit} → ${benefits.enabledGroupLimit} groups, automatic replies ${benefits.automation ? "on" : "off"}. New purchases only.`);
    return null;
  },
});

function cleanPlanContent(content: PlanContent): PlanContent {
  const description = content.description.trim().replace(/\s+/g, " ");
  if (description.length < 10 || description.length > 200) throw billingFailure("BILLING_INVALID_VALUE");
  if (content.highlights.length < 1 || content.highlights.length > 8) throw billingFailure("BILLING_INVALID_VALUE");
  const seen = new Set<string>();
  const highlights = content.highlights.map((raw) => {
    const value = raw.trim().replace(/\s+/g, " ");
    if (value.length < 3 || value.length > 120 || seen.has(value.toLowerCase())) throw billingFailure("BILLING_INVALID_VALUE");
    seen.add(value.toLowerCase());
    return value;
  });
  return { description, highlights };
}

export const savePlanContent = mutation({
  args: { plan: billingPlan, content: billingPlanContent, revision: v.number() },
  handler: async (ctx, args) => {
    const actor = await requireAdmin(ctx);
    const previous = await contentRecord(ctx, args.plan);
    if ((previous?.revision ?? 0) !== args.revision) throw billingFailure("BILLING_SETTINGS_CHANGED");
    const content = cleanPlanContent(args.content);
    const before = previous?.content ?? defaultPlanContent(args.plan, await benefitsFor(ctx, args.plan));
    if (before.description === content.description && before.highlights.length === content.highlights.length && before.highlights.every((line, index) => line === content.highlights[index])) return null;
    if (previous) await ctx.db.patch(previous._id, { content, revision: args.revision + 1 });
    else await ctx.db.insert("billingPlanContent", { plan: args.plan, content, revision: 1 });
    await recordBillingChange(ctx, actor.subject, "Updated plan presentation", `${BILLING_PLANS[args.plan].name}: "${content.description}" - ${content.highlights.length} highlight${content.highlights.length === 1 ? "" : "s"}. Live on the website and seller Billing. Entitlements unchanged.`);
    return null;
  },
});

export const claimProviderRate = internalMutation({
  args: { key: v.string(), attempt: v.string() },
  returns: v.union(v.object({ state: v.literal("saved"), providerPlanCode: v.string() }), v.object({ state: v.union(v.literal("busy"), v.literal("claimed")) })),
  handler: async (ctx, args) => {
    const rate = await ctx.db.query("billingProviderRates").withIndex("by_key", (index) => index.eq("key", args.key)).unique();
    if (rate?.providerPlanCode) return { state: "saved" as const, providerPlanCode: rate.providerPlanCode };
    if (rate && rate.retryAfter > Date.now()) return { state: "busy" as const };
    const patch = { attempt: args.attempt, retryAfter: Date.now() + 4 * paystackRequestTimeoutMs };
    if (rate) await ctx.db.patch(rate._id, patch);
    else await ctx.db.insert("billingProviderRates", { key: args.key, ...patch });
    return { state: "claimed" as const };
  },
});

export const finishProviderRate = internalMutation({
  args: { key: v.string(), attempt: v.string(), providerPlanCode: v.string() }, returns: v.boolean(),
  handler: async (ctx, args) => {
    const rate = await ctx.db.query("billingProviderRates").withIndex("by_key", (index) => index.eq("key", args.key)).unique();
    if (!rate || rate.attempt !== args.attempt) return false;
    await ctx.db.patch(rate._id, { providerPlanCode: args.providerPlanCode, retryAfter: 0 });
    return true;
  },
});

export const storeProviderRate = internalMutation({
  args: { key: v.string(), providerPlanCode: v.string() }, returns: v.null(),
  handler: async (ctx, args) => {
    const rate = await ctx.db.query("billingProviderRates").withIndex("by_key", (index) => index.eq("key", args.key)).unique();
    if (rate) await ctx.db.patch(rate._id, { providerPlanCode: args.providerPlanCode, retryAfter: 0 });
    else await ctx.db.insert("billingProviderRates", { key: args.key, providerPlanCode: args.providerPlanCode, attempt: "reconnected", retryAfter: 0 });
    return null;
  },
});

function providerRateKey(plan: BillingPlan, interval: BillingInterval, amountKobo: number) {
  return `${process.env.PAYSTACK_SECRET_KEY?.startsWith("sk_live_") ? "live" : "test"}:NGN:${plan}:${interval}:${amountKobo}`;
}

async function providerRate(ctx: ActionCtx, plan: BillingPlan, amountKobo: number, interval: BillingInterval): Promise<string> {
  if (!billingProviderReady()) throw billingFailure("BILLING_CONNECTION_UNAVAILABLE");
  const key = providerRateKey(plan, interval, amountKobo);
  const attempt = crypto.randomUUID();
  const rate = await ctx.runMutation(internal.billingAdmin.claimProviderRate, { key, attempt });
  if (rate.state === "saved") return rate.providerPlanCode;
  if (rate.state === "busy") throw billingFailure("BILLING_PRICE_PREPARING");
  try {
    const data = providerObject((await paystackRequest("/plan", { method: "POST", body: { name: `Pipelixr ${BILLING_PLANS[plan].name} ${interval} NGN ${amountKobo / 100}`, amount: amountKobo, currency: "NGN", interval: paystackInterval(interval) } })).data);
    const code = data.plan_code;
    if (typeof code !== "string" || !paystackPlanMatches(data, code, amountKobo, interval)) throw billingFailure("BILLING_PLAN_MISMATCH");
    if (!await ctx.runMutation(internal.billingAdmin.finishProviderRate, { key, attempt, providerPlanCode: code })) throw billingFailure("BILLING_PRICE_PREPARING");
    return code;
  } catch (error) {
    if (error instanceof Error && error.name === "ConvexError") throw error;
    throw billingFailure("BILLING_CONNECTION_UNAVAILABLE");
  }
}

export const commitPrice = internalMutation({
  args: { ...priceFields, providerPlanCode: v.optional(v.string()), reconnect: v.optional(v.boolean()) }, returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await requireAdmin(ctx);
    const previous = await priceFor(ctx, args.plan, args.billingInterval);
    if (previous.revision !== args.revision) throw billingFailure("BILLING_SETTINGS_CHANGED");
    const providerPlanCode = args.providerPlanCode ?? (previous.amountKobo === args.amountKobo ? previous.providerPlanCode : undefined);
    if (args.enabled && !providerPlanCode) throw billingFailure("BILLING_CONNECTION_UNAVAILABLE");
    if (previous.amountKobo === args.amountKobo && previous.enabled === args.enabled && previous.providerPlanCode === providerPlanCode && previous.revision > 0) return null;
    const stored = await priceRecord(ctx, args.plan, args.billingInterval);
    const patch = { amountKobo: args.amountKobo, enabled: args.enabled, providerPlanCode, revision: args.revision + 1 };
    if (stored) await ctx.db.patch(stored._id, patch);
    else await ctx.db.insert("billingPrices", { plan: args.plan, billingInterval: args.billingInterval, ...patch });
    const reconnect = args.reconnect === true;
    await recordBillingChange(ctx, actor.subject, reconnect ? "Reconnected Paystack price" : "Published a price", reconnect
      ? `${BILLING_PLANS[args.plan].name} ${args.billingInterval}: created a new Paystack plan for ${priceText(args.amountKobo)}. Existing subscriptions and checkouts are unchanged.`
      : `${BILLING_PLANS[args.plan].name} ${args.billingInterval}: ${priceText(previous.amountKobo)} → ${priceText(args.amountKobo)}. New online sales ${args.enabled ? "on" : "off"}.`);
    return null;
  },
});

export const publishPrice = action({
  args: priceFields, returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    await requireAdmin(ctx);
    billingAmount(args.amountKobo);
    const current = await ctx.runQuery(internal.billingAdmin.priceSnapshot, { plan: args.plan, billingInterval: args.billingInterval });
    if (current.revision !== args.revision) throw billingFailure("BILLING_SETTINGS_CHANGED");
    const providerPlanCode = args.enabled && (current.amountKobo !== args.amountKobo || !current.connected)
      ? await providerRate(ctx, args.plan, args.amountKobo, args.billingInterval) : undefined;
    return await ctx.runMutation(internal.billingAdmin.commitPrice, { ...args, providerPlanCode });
  },
});

export const reconnectPrice = action({
  args: { plan: billingPlan, billingInterval, revision: v.number() }, returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    await requireAdmin(ctx);
    const current = await ctx.runQuery(internal.billingAdmin.priceSnapshot, { plan: args.plan, billingInterval: args.billingInterval });
    if (current.revision !== args.revision) throw billingFailure("BILLING_SETTINGS_CHANGED");
    if (!current.enabled) throw billingFailure("BILLING_UNAVAILABLE");
    if (!billingProviderReady()) throw billingFailure("BILLING_CONNECTION_UNAVAILABLE");
    try {
      const data = providerObject((await paystackRequest("/plan", { method: "POST", body: { name: `Pipelixr ${BILLING_PLANS[args.plan].name} ${args.billingInterval} NGN ${current.amountKobo / 100}`, amount: current.amountKobo, currency: "NGN", interval: paystackInterval(args.billingInterval) } })).data);
      const code = data.plan_code;
      if (typeof code !== "string" || !paystackPlanMatches(data, code, current.amountKobo, args.billingInterval)) throw billingFailure("BILLING_PLAN_MISMATCH");
      await ctx.runMutation(internal.billingAdmin.commitPrice, { plan: args.plan, billingInterval: args.billingInterval, amountKobo: current.amountKobo, enabled: true, revision: current.revision, providerPlanCode: code, reconnect: true });
      await ctx.runMutation(internal.billingAdmin.storeProviderRate, { key: providerRateKey(args.plan, args.billingInterval, current.amountKobo), providerPlanCode: code });
      return null;
    } catch (error) {
      if (error instanceof Error && error.name === "ConvexError") throw error;
      throw billingFailure("BILLING_CONNECTION_UNAVAILABLE");
    }
  },
});

export const pricesForConnectionCheck = internalQuery({
  args: {},
  returns: v.array(v.object({ plan: billingPlan, billingInterval, amountKobo: v.number(), enabled: v.boolean(), providerPlanCode: v.optional(v.string()) })),
  handler: async (ctx) => {
    return await Promise.all(BILLING_PLAN_KEYS.flatMap((plan) => BILLING_INTERVALS.map(async (billingInterval) => {
      const price = await priceFor(ctx, plan, billingInterval);
      return { plan, billingInterval, amountKobo: price.amountKobo, enabled: price.enabled, providerPlanCode: price.providerPlanCode };
    })));
  },
});

export const priceSnapshot = internalQuery({
  args: { plan: billingPlan, billingInterval, code: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const price = await priceFor(ctx, args.plan, args.billingInterval);
    return { amountKobo: price.amountKobo, enabled: price.enabled, revision: price.revision, connected: Boolean(price.providerPlanCode), couponExists: args.code ? Boolean(await couponByCode(ctx, args.code)) : false };
  },
});

function validateCouponRules(args: { expiresAt?: number; maxRedemptions?: number }, minimum = 1) {
  if (args.expiresAt !== undefined) billingInteger(args.expiresAt, Date.now() + 1, Date.now() + 5 * 365 * dayMs);
  if (args.maxRedemptions !== undefined) billingInteger(args.maxRedemptions, minimum, 100_000);
}

function couponAmounts(args: { kind: "fixed" | "percent"; discount: number; listAmountKobo: number }) {
  billingInteger(args.discount, 1, args.kind === "percent" ? 99 : args.listAmountKobo - 1);
  return billingAmount(discountedAmount(args.listAmountKobo, args.kind, args.discount));
}

export const coupons = query({
  args: { paginationOpts: paginationOptsValidator, code: v.optional(v.string()) },
  returns: v.object({
    page: v.array(v.object({ _id: v.id("billingCoupons"), ...couponFields, enabled: v.boolean(), listAmountKobo: v.number(), amountKobo: v.number(), reserved: v.number(), redeemed: v.number() })),
    isDone: v.boolean(), continueCursor: v.string(), splitCursor: v.optional(v.union(v.string(), v.null())),
    pageStatus: v.optional(v.union(v.literal("SplitRecommended"), v.literal("SplitRequired"), v.null())),
  }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const code = args.code === undefined ? undefined : cleanCouponCode(args.code);
    if (code === null) return { page: [], isDone: true, continueCursor: "" };
    const coupons = ctx.db.query("billingCoupons");
    const results = await (code ? coupons.withIndex("by_code", (index) => index.eq("code", code)) : coupons).order("desc").paginate({ ...args.paginationOpts, numItems: Math.min(50, args.paginationOpts.numItems) });
    return { ...results, page: results.page.map(({ _id, code, plan, billingInterval, kind, discount, mode, enabled, expiresAt, maxRedemptions, listAmountKobo, amountKobo, reserved, redeemed }) => ({ _id, code, plan, billingInterval, kind, discount, mode, enabled, expiresAt, maxRedemptions, listAmountKobo, amountKobo, reserved, redeemed })) };
  },
});

export const commitCoupon = internalMutation({
  args: { ...couponFields, listAmountKobo: v.number(), providerPlanCode: v.optional(v.string()) }, returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await requireAdmin(ctx);
    const code = cleanCouponCode(args.code);
    if (!code) throw billingFailure("BILLING_INVALID_COUPON");
    if (await couponByCode(ctx, code)) throw billingFailure("BILLING_COUPON_EXISTS");
    const price = await priceFor(ctx, args.plan, args.billingInterval);
    if (!price.enabled || price.amountKobo !== args.listAmountKobo) throw billingFailure("BILLING_SETTINGS_CHANGED");
    validateCouponRules(args);
    const amountKobo = couponAmounts(args);
    if (args.mode === "recurring" && !args.providerPlanCode) throw billingFailure("BILLING_CONNECTION_UNAVAILABLE");
    await ctx.db.insert("billingCoupons", { ...args, code, amountKobo, enabled: true, reserved: 0, redeemed: 0, createdBy: actor.subject });
    await recordBillingChange(ctx, actor.subject, "Created a coupon", `${code} · ${BILLING_PLANS[args.plan].name} ${args.billingInterval} · ${priceText(amountKobo)} ${args.mode === "recurring" ? "with automatic renewal" : "one-time payment"}.`);
    return null;
  },
});

export const createCoupon = action({
  args: { ...couponFields, listAmountKobo: v.number() }, returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    await requireAdmin(ctx);
    const code = cleanCouponCode(args.code);
    if (!code) throw billingFailure("BILLING_INVALID_COUPON");
    validateCouponRules(args);
    const price = await ctx.runQuery(internal.billingAdmin.priceSnapshot, { plan: args.plan, billingInterval: args.billingInterval, code });
    if (price.couponExists) throw billingFailure("BILLING_COUPON_EXISTS");
    if (!price.enabled || price.amountKobo !== args.listAmountKobo) throw billingFailure("BILLING_SETTINGS_CHANGED");
    const amountKobo = couponAmounts(args);
    const providerPlanCode = args.mode === "recurring" ? await providerRate(ctx, args.plan, amountKobo, args.billingInterval) : undefined;
    return await ctx.runMutation(internal.billingAdmin.commitCoupon, { ...args, code, providerPlanCode });
  },
});

export const saveCouponRules = mutation({
  args: { id: v.id("billingCoupons"), enabled: v.boolean(), ...couponRules, expected: v.object({ enabled: v.boolean(), ...couponRules }) },
  handler: async (ctx, args) => {
    const actor = await requireAdmin(ctx);
    const coupon = await ctx.db.get(args.id);
    if (!coupon) throw billingFailure("BILLING_NOT_FOUND");
    if (coupon.enabled !== args.expected.enabled || coupon.expiresAt !== args.expected.expiresAt || coupon.maxRedemptions !== args.expected.maxRedemptions) throw billingFailure("BILLING_SETTINGS_CHANGED");
    if (args.enabled || args.expiresAt !== coupon.expiresAt || args.maxRedemptions !== coupon.maxRedemptions) {
      validateCouponRules({ ...args, expiresAt: args.expiresAt !== coupon.expiresAt || args.enabled && !coupon.enabled ? args.expiresAt : undefined }, Math.max(1, coupon.reserved + coupon.redeemed));
    }
    if (args.enabled === coupon.enabled && args.expiresAt === coupon.expiresAt && args.maxRedemptions === coupon.maxRedemptions) return null;
    await ctx.db.patch(coupon._id, { enabled: args.enabled, expiresAt: args.expiresAt, maxRedemptions: args.maxRedemptions });
    await recordBillingChange(ctx, actor.subject, args.enabled !== coupon.enabled ? args.enabled ? "Enabled a coupon" : "Paused a coupon" : "Updated coupon rules", `${coupon.code} · ${args.maxRedemptions ?? "No limit"} total uses · ${args.expiresAt ? `Ends ${new Date(args.expiresAt).toISOString()}` : "No expiry"}.`);
    return null;
  },
});

export const history = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const results = await ctx.db.query("billingAdminHistory").order("desc").paginate({ ...args.paginationOpts, numItems: Math.min(50, args.paginationOpts.numItems) });
    return { ...results, page: await Promise.all(results.page.map(async (entry) => ({ ...entry, businessName: entry.businessId ? (await ctx.db.get(entry.businessId))?.name ?? null : null }))) };
  },
});
