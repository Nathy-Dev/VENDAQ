import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import { api, internal } from "../convex/_generated/api";
import { createHarness, registeredGoogle, tenant, type Harness } from "./harness";
import { annualUsageWindow, BILLING_PLANS, PAYMENT_GRACE_DAYS, TRIAL_ASSISTED_CONVERSATIONS, periodEndFrom } from "../convex/lib/billingPlans";
import { billingAccess, reserveAssistedConversation } from "../convex/lib/billingAccess";
import { decryptSecret } from "../convex/lib/crypto";

const starterAmount = BILLING_PLANS.starter.monthlyAmountKobo;
const starterCheckout = { plan: "starter", billingInterval: "monthly", expectedPricing: { listAmountKobo: starterAmount, amountKobo: starterAmount, renewalAmountKobo: starterAmount } } as const;

async function conversation(harness: ReturnType<typeof createHarness>, businessId: any, suffix: string) {
  return await harness.run(async (ctx) => {
    const now = Date.now();
    const customerId = await ctx.db.insert("customers", { businessId, phone: `2348000${suffix}@s.whatsapp.net`, identityKey: `billing-${suffix}`, totalValue: 0, lastInteraction: now, tags: [] });
    return await ctx.db.insert("conversations", { businessId, customerId, identityKey: `billing-${suffix}`, revision: 1, lastEventAt: now, messageCount: 1 });
  });
}

function mockCheckout(options: { amount?: number; url?: string; loseResponse?: boolean } = {}) {
  vi.stubEnv("SITE_URL", "https://pipelixr.example.test");
  vi.stubEnv("PAYSTACK_PLAN_STARTER_MONTHLY", "PLN_starter");
  const request = vi.mocked(fetch);
  request.mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (path === "/plan/PLN_starter") return Response.json({ status: true, data: { plan_code: "PLN_starter", amount: options.amount ?? BILLING_PLANS.starter.monthlyAmountKobo, currency: "NGN", interval: "monthly" } });
    if (path === "/integration/payment_session_timeout") return Response.json({ status: true, data: { payment_session_timeout: 1800 } });
    if (path === "/transaction/initialize") {
      if (options.loseResponse) throw new Error("CONNECTION_LOST_AFTER_INITIALIZATION");
      const body = JSON.parse(String(init?.body));
      return Response.json({ status: true, data: { reference: body.reference, authorization_url: options.url ?? "https://checkout.paystack.com/synthetic-session" } });
    }
    throw new Error("UNEXPECTED_PROVIDER_REQUEST");
  });
  return request;
}

function sendSignedWebhook(harness: Harness, event: string, data: Record<string, unknown>) {
  const body = JSON.stringify({ event, data });
  const signature = createHmac("sha512", process.env.PAYSTACK_SECRET_KEY!).update(body).digest("hex");
  return harness.fetch("/api/webhook/paystack", { method: "POST", headers: { "content-type": "application/json", "x-paystack-signature": signature }, body });
}

describe("production billing", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-21T12:00:00Z"));
    process.env.AUTH_JWT_ISSUER = "https://auth.example.test";
    process.env.SESSION_ENCRYPTION_KEY_VERSION = "v1";
    process.env.SESSION_ENCRYPTION_KEYS = JSON.stringify({ v1: Buffer.alloc(32, 9).toString("base64") });
    vi.stubEnv("PAYSTACK_SECRET_KEY", "sk_test_billingwebhooksecret");
    vi.stubEnv("SITE_URL", "https://pipelixr.example.test");
    vi.stubEnv("PAYSTACK_PLAN_STARTER_MONTHLY", "PLN_starter");
    vi.stubEnv("PAYSTACK_PLAN_GROWTH_MONTHLY", "PLN_growth");
    vi.stubEnv("PAYSTACK_PLAN_GROWTH_ANNUAL", "PLN_growthannual");
  });

  it("starts each new business on one bounded Growth trial", async () => {
    const harness = createHarness();
    const source = await tenant(harness, "trial-created");
    const overview = await source.owner.query(api.billing.overview, { now: Date.now() });
    expect(overview).toMatchObject({ businessId: source.businessId, plan: "trial", status: "trialing", automation: true, assistedConversationLimit: TRIAL_ASSISTED_CONVERSATIONS, readOnly: false, trialPendingActivation: true, aiAvailable: true, aiAllowanceExhausted: false });
    expect(overview?.trialEndsAt).toBe(Date.now() + 14 * 86_400_000);
    expect(await harness.run((ctx) => ctx.db.query("businessSubscriptions").collect())).toHaveLength(1);
  });

  it("starts the trial clock on first activation and expires dormant trials at the setup deadline", async () => {
    const harness = createHarness();
    const source = await tenant(harness, "trial-activation");
    const initial = await source.owner.query(api.billing.overview, { now: Date.now() });
    expect(initial).toMatchObject({ status: "trialing", trialPendingActivation: true, readOnly: false, aiAvailable: true });
    expect(initial?.trialEndsAt).toBe(Date.now() + 14 * 86_400_000);
    vi.advanceTimersByTime(3 * 86_400_000);
    expect(await source.owner.query(api.billing.overview, { now: Date.now() })).toMatchObject({ trialPendingActivation: true, trialEndsAt: initial?.trialEndsAt });
    const chat = await conversation(harness, source.businessId, "activate");
    const business = await harness.run((ctx) => ctx.db.get(source.businessId));
    expect(await harness.run((ctx) => reserveAssistedConversation(ctx, { business: business!, conversationId: chat }))).toBe(true);
    const startedAt = Date.now();
    expect(await source.owner.query(api.billing.overview, { now: startedAt })).toMatchObject({ trialPendingActivation: false, trialEndsAt: startedAt + 14 * 86_400_000, currentPeriodEnd: startedAt + 14 * 86_400_000, assistedConversationsUsed: 1, aiAvailable: true });
    const dormant = await tenant(harness, "trial-dormant");
    vi.setSystemTime(startedAt + 14 * 86_400_000);
    const dormantOwner = await registeredGoogle(harness, "trial-dormant");
    expect(await dormantOwner.query(api.billing.overview, { now: Date.now() })).toMatchObject({ businessId: dormant.businessId, readOnly: true, trialPendingActivation: false, aiAvailable: false, aiAllowanceExhausted: false });
  });

  it("starts the trial clock once when WhatsApp connects", async () => {
    const harness = createHarness();
    const source = await tenant(harness, "trial-connect");
    const initial = await source.owner.query(api.billing.overview, { now: Date.now() });
    expect(initial).toMatchObject({ trialPendingActivation: true, trialEndsAt: Date.now() + 14 * 86_400_000 });
    await harness.run((ctx) => ctx.db.patch(source.sessionId, { state: "pending" }));
    vi.advanceTimersByTime(2 * 86_400_000);
    const connectedAt = Date.now();
    await harness.mutation(internal.foundation.updateSession, { sessionId: source.sessionId, generation: 1, state: "connected", health: true });
    const started = await source.owner.query(api.billing.overview, { now: connectedAt });
    expect(started).toMatchObject({ trialPendingActivation: false, trialEndsAt: connectedAt + 14 * 86_400_000, currentPeriodEnd: connectedAt + 14 * 86_400_000, aiAvailable: true });
    vi.advanceTimersByTime(4 * 86_400_000);
    await harness.mutation(internal.foundation.updateSession, { sessionId: source.sessionId, generation: 1, state: "connected", health: true });
    expect(await source.owner.query(api.billing.overview, { now: Date.now() })).toMatchObject({ trialEndsAt: connectedAt + 14 * 86_400_000, currentPeriodEnd: connectedAt + 14 * 86_400_000 });
  });

  it("keeps paid features active when the AI allowance is exhausted", async () => {
    const harness = createHarness();
    const source = await tenant(harness, "allowance-separation");
    await harness.mutation(internal.billing.prepareCheckout, { ownerId: "google:allowance-separation", reference: "px_allowance", plan: "growth", billingInterval: "monthly" });
    await harness.mutation(internal.billing.reconcileVerifiedPayment, { reference: "px_allowance", amountKobo: BILLING_PLANS.growth.monthlyAmountKobo, currency: "NGN", paidAt: Date.now() });
    const business = await harness.run((ctx) => ctx.db.get(source.businessId));
    const access = await harness.run((ctx) => billingAccess(ctx, business!));
    await harness.run((ctx) => ctx.db.insert("billingUsagePeriods", { businessId: source.businessId, periodStart: access.periodStart, periodEnd: access.periodEnd, metric: "assisted_conversation", quantity: access.assistedConversationLimit, updatedAt: Date.now() }));
    expect(await harness.run((ctx) => billingAccess(ctx, business!))).toMatchObject({ canUsePaidFeatures: true, readOnly: false, aiAvailable: false, aiAllowanceExhausted: true, automation: true, assistedConversationsUsed: 1500, assistedConversationLimit: 1500 });
    const chat = await conversation(harness, source.businessId, "exhausted");
    expect(await harness.run((ctx) => reserveAssistedConversation(ctx, { business: business!, conversationId: chat }))).toBe(false);
    expect(await source.owner.query(api.billing.overview, { now: Date.now() })).toMatchObject({ canUsePaidFeatures: true, aiAvailable: false, aiAllowanceExhausted: true, readOnly: false, automation: true });
  });

  it("schedules a self-serve plan change at period end without charging or shortening access", async () => {
    const harness = createHarness();
    const source = await tenant(harness, "scheduled-change");
    const amountKobo = BILLING_PLANS.starter.monthlyAmountKobo;
    await harness.mutation(internal.billing.prepareCheckout, { ownerId: "google:scheduled-change", reference: "px_scheduled", ...starterCheckout });
    await harness.mutation(internal.billing.reconcileVerifiedPayment, { reference: "px_scheduled", amountKobo, currency: "NGN", paidAt: Date.now(), providerSubscriptionCode: "SUB_scheduled", providerEmailToken: "scheduled-token" });
    const disable = vi.mocked(fetch).mockResolvedValue(Response.json({ status: true, data: {} }));
    const before = await source.owner.query(api.billing.overview, { now: Date.now() });
    expect(before).toMatchObject({ plan: "starter", status: "active", canSchedulePlanChange: true, scheduledChange: null, requiresPlanChangeSupport: true });
    await source.owner.action(api.billing.schedulePlanChange, { plan: "growth", billingInterval: "monthly" });
    expect(disable).toHaveBeenCalledTimes(1);
    expect(disable).toHaveBeenCalledWith("https://api.paystack.co/subscription/disable", expect.objectContaining({ method: "POST", body: JSON.stringify({ code: "SUB_scheduled", token: "scheduled-token" }) }));
    expect(await source.owner.query(api.billing.overview, { now: Date.now() })).toMatchObject({ plan: "starter", status: "cancel_at_period_end", cancelAtPeriodEnd: true, readOnly: false, aiAvailable: true, canSchedulePlanChange: true, scheduledChange: { plan: "growth", billingInterval: "monthly", requestedAt: Date.now() } });
    await source.owner.action(api.billing.schedulePlanChange, { plan: "growth", billingInterval: "monthly" });
    expect(disable).toHaveBeenCalledTimes(1);
    await source.owner.action(api.billing.cancelSubscription, {});
    expect(disable).toHaveBeenCalledTimes(1);
    expect(await source.owner.query(api.billing.overview, { now: Date.now() })).toMatchObject({ scheduledChange: null, cancelAtPeriodEnd: true, status: "cancel_at_period_end" });
    await source.owner.action(api.billing.schedulePlanChange, { plan: "growth", billingInterval: "monthly" });
    expect(disable).toHaveBeenCalledTimes(1);
    vi.setSystemTime(before!.currentPeriodEnd! + 1);
    const growthAmount = BILLING_PLANS.growth.monthlyAmountKobo;
    expect(await harness.mutation(internal.billing.prepareCheckout, { ownerId: "google:scheduled-change", reference: "px_scheduled_growth", plan: "growth", billingInterval: "monthly" })).toEqual({ ready: true, providerPlanCode: "PLN_growth", pricing: { listAmountKobo: growthAmount, amountKobo: growthAmount, renewalAmountKobo: growthAmount } });
    await harness.mutation(internal.billing.reconcileVerifiedPayment, { reference: "px_scheduled_growth", amountKobo: growthAmount, currency: "NGN", paidAt: Date.now(), providerPlanCode: "PLN_growth", providerSubscriptionCode: "SUB_scheduled_growth", providerEmailToken: "growth-token" });
    const refreshed = await registeredGoogle(harness, "scheduled-change");
    expect(await refreshed.query(api.billing.overview, { now: Date.now() })).toMatchObject({ plan: "growth", status: "active", scheduledChange: null, cancelAtPeriodEnd: false, amountKobo: growthAmount });
  });

  it("requires current billing terms before checkout eligibility", async () => {
    const harness = createHarness();
    const source = await tenant(harness, "checkout-terms");
    expect(await harness.query(internal.billing.checkoutLegalAccepted, { ownerId: "google:checkout-terms" })).toBe(false);
    await source.owner.mutation(api.compliance.acceptLegal, { documents: ["billing"], method: "checkout_gate" });
    expect(await harness.query(internal.billing.checkoutLegalAccepted, { ownerId: "google:checkout-terms" })).toBe(true);
  });

  it("opens one resumable checkout for parallel requests and returns it only to the seller", async () => {
    const harness = createHarness();
    const seller = await tenant(harness, "checkout-lock-owner");
    const other = await tenant(harness, "checkout-lock-other");
    await seller.owner.mutation(api.compliance.acceptLegal, { documents: ["billing"], method: "checkout_gate" });
    const request = mockCheckout();
    const args = starterCheckout;
    const outcomes = await Promise.allSettled([seller.owner.action(api.billing.createCheckout, args), seller.owner.action(api.billing.createCheckout, args)]);
    const rejected = outcomes.filter((outcome) => outcome.status === "rejected");
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason.message).toContain("CHECKOUT_IN_PROGRESS");
    const opened = outcomes.find((outcome) => outcome.status === "fulfilled");
    if (!opened) throw new Error("Expected one checkout to open");
    expect(opened.value.reference).toMatch(/^px-[a-z0-9]+-[a-f0-9]{32}$/);
    const initializationCalls = request.mock.calls.filter(([input]) => String(input).endsWith("/transaction/initialize"));
    expect(initializationCalls).toHaveLength(1);
    const initializationBody = JSON.parse(String(initializationCalls[0][1]?.body));
    expect(initializationBody).toMatchObject({ amount: BILLING_PLANS.starter.monthlyAmountKobo, callback_url: `https://pipelixr.example.test/billing?reference=${opened.value.reference}` });
    expect(initializationBody).not.toHaveProperty("channels");
    expect(await seller.owner.query(api.billing.overview, { now: Date.now() })).toMatchObject({ checkout: { ...opened.value, state: "pending" }, checkoutOptions: expect.arrayContaining([{ plan: args.plan, billingInterval: args.billingInterval }]) });
    expect(await other.owner.query(api.billing.overview, { now: Date.now() })).toMatchObject({ checkout: null });
    await expect(other.owner.action(api.billing.verifyCheckout, { reference: opened.value.reference })).rejects.toThrow("CHECKOUT_NOT_FOUND");
    await expect(harness.action(api.billing.verifyCheckout, { reference: opened.value.reference })).rejects.toThrow("UNAUTHENTICATED");
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("refuses a Paystack plan price mismatch without opening a payment", async () => {
    const seller = await tenant(createHarness(), "checkout-price-mismatch");
    await seller.owner.mutation(api.compliance.acceptLegal, { documents: ["billing"], method: "checkout_gate" });
    const request = mockCheckout({ amount: BILLING_PLANS.starter.monthlyAmountKobo + 100 });
    await expect(seller.owner.action(api.billing.createCheckout, starterCheckout)).rejects.toThrow("BILLING_PLAN_MISMATCH");
    expect(request.mock.calls.some(([input]) => String(input).endsWith("/transaction/initialize"))).toBe(false);
    expect(await seller.owner.query(api.billing.overview, { now: Date.now() })).toMatchObject({ plan: "trial", checkout: null });
  });

  it("treats a missing Paystack plan in the current mode as a plan mismatch", async () => {
    const seller = await tenant(createHarness(), "checkout-plan-missing");
    await seller.owner.mutation(api.compliance.acceptLegal, { documents: ["billing"], method: "checkout_gate" });
    const request = vi.mocked(fetch);
    request.mockImplementation(async (input) => {
      const path = new URL(String(input)).pathname;
      if (path === "/integration/payment_session_timeout") return Response.json({ status: true, data: { payment_session_timeout: 1800 } });
      if (path === "/plan/PLN_starter") return Response.json({ status: false, message: "Plan not found" }, { status: 400 });
      throw new Error("UNEXPECTED_PROVIDER_REQUEST");
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(seller.owner.action(api.billing.createCheckout, starterCheckout)).rejects.toThrow("BILLING_PLAN_MISMATCH");
    expect(request.mock.calls.some(([input]) => String(input).endsWith("/transaction/initialize"))).toBe(false);
    expect(logged).toHaveBeenCalledWith("paystack_request_failed", expect.objectContaining({ path: "/plan/PLN_starter", status: 400, message: "Plan not found" }));
    logged.mockRestore();
  });

  it("requires a configured Paystack checkout timeout before opening a payment", async () => {
    const seller = await tenant(createHarness(), "checkout-timeout-missing");
    await seller.owner.mutation(api.compliance.acceptLegal, { documents: ["billing"], method: "checkout_gate" });
    const request = vi.mocked(fetch);
    request.mockImplementation(async (input) => {
      const path = new URL(String(input)).pathname;
      if (path === "/integration/payment_session_timeout") return Response.json({ status: true, data: { payment_session_timeout: 0 } });
      throw new Error("UNEXPECTED_PROVIDER_REQUEST");
    });
    await expect(seller.owner.action(api.billing.createCheckout, starterCheckout)).rejects.toThrow("BILLING_TIMEOUT_NOT_CONFIGURED");
    expect(request).toHaveBeenCalledTimes(1);
    expect(await seller.owner.query(api.billing.overview, { now: Date.now() })).toMatchObject({ plan: "trial", checkout: null });
  });

  it("does not return an unexpected checkout URL to the browser", async () => {
    const seller = await tenant(createHarness(), "checkout-invalid-url");
    await seller.owner.mutation(api.compliance.acceptLegal, { documents: ["billing"], method: "checkout_gate" });
    mockCheckout({ url: "https://payments.example.test/synthetic-session" });
    await expect(seller.owner.action(api.billing.createCheckout, starterCheckout)).rejects.toThrow("BILLING_UNAVAILABLE");
    expect(await seller.owner.query(api.billing.overview, { now: Date.now() })).toMatchObject({ checkout: { state: "pending", authorizationUrl: null } });
  });

  it("keeps an uncertain initialization locked and can still verify its payment", async () => {
    const harness = createHarness();
    const seller = await tenant(harness, "lost-checkout-response");
    await seller.owner.mutation(api.compliance.acceptLegal, { documents: ["billing"], method: "checkout_gate" });
    const request = mockCheckout({ loseResponse: true });
    const options = starterCheckout;
    await expect(seller.owner.action(api.billing.createCheckout, options)).rejects.toThrow("CONNECTION_LOST_AFTER_INITIALIZATION");
    const checkout = (await seller.owner.query(api.billing.overview, { now: Date.now() }))?.checkout;
    expect(checkout).toMatchObject({ state: "pending", authorizationUrl: null });
    await expect(seller.owner.action(api.billing.createCheckout, options)).rejects.toThrow("CHECKOUT_IN_PROGRESS");
    expect(request.mock.calls.filter(([url]) => String(url).endsWith("/transaction/initialize"))).toHaveLength(1);
    request.mockResolvedValueOnce(Response.json({ status: true, data: { reference: checkout?.reference, status: "success", amount: BILLING_PLANS.starter.monthlyAmountKobo, currency: "NGN", paid_at: new Date().toISOString(), plan_object: { plan_code: "PLN_starter" } } }));
    expect(await seller.owner.action(api.billing.verifyCheckout, { reference: checkout!.reference })).toMatchObject({ state: "confirmed" });
  });

  it("releases the checkout hold when Paystack definitively rejects initialization", async () => {
    const harness = createHarness();
    const seller = await tenant(harness, "checkout-provider-rejected");
    await seller.owner.mutation(api.compliance.acceptLegal, { documents: ["billing"], method: "checkout_gate" });
    const request = vi.mocked(fetch);
    let reject = true;
    request.mockImplementation(async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path === "/integration/payment_session_timeout") return Response.json({ status: true, data: { payment_session_timeout: 1800 } });
      if (path === "/plan/PLN_starter") return Response.json({ status: true, data: { plan_code: "PLN_starter", amount: starterAmount, currency: "NGN", interval: "monthly" } });
      if (path === "/transaction/initialize") {
        if (reject) return Response.json({ status: false, message: "Account not activated" }, { status: 400 });
        const body = JSON.parse(String(init?.body));
        return Response.json({ status: true, data: { reference: body.reference, authorization_url: "https://checkout.paystack.com/synthetic-session" } });
      }
      throw new Error("UNEXPECTED_PROVIDER_REQUEST");
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(seller.owner.action(api.billing.createCheckout, starterCheckout)).rejects.toThrow("PAYSTACK_REQUEST_FAILED:400:Account not activated");
    logged.mockRestore();
    expect(await seller.owner.query(api.billing.overview, { now: Date.now() })).toMatchObject({ checkout: null });
    reject = false;
    const retry = await seller.owner.action(api.billing.createCheckout, starterCheckout);
    expect(retry.authorizationUrl).toBe("https://checkout.paystack.com/synthetic-session");
  });

  it("closes an expired checkout whose reference Paystack never received", async () => {
    const harness = createHarness();
    const seller = await tenant(harness, "checkout-unknown-reference");
    await seller.owner.mutation(api.compliance.acceptLegal, { documents: ["billing"], method: "checkout_gate" });
    const request = mockCheckout();
    const opened = await seller.owner.action(api.billing.createCheckout, starterCheckout);
    vi.setSystemTime(Date.now() + 30 * 60_000 + 1);
    request.mockResolvedValueOnce(Response.json({ status: false, message: "Transaction reference not found" }, { status: 400 }));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await seller.owner.action(api.billing.verifyCheckout, { reference: opened.reference })).toEqual({ active: false, state: "closed" });
    logged.mockRestore();
    expect(await seller.owner.query(api.billing.overview, { now: Date.now() })).toMatchObject({ checkout: null });
  });

  it("does not open overlapping checkouts for the same payer in different workspaces", async () => {
    const harness = createHarness();
    await tenant(harness, "payer-first");
    const other = await tenant(harness, "payer-other");
    const args = { ownerId: "google:payer-first", reference: "px-payer-first", ...starterCheckout, payerKey: "same-verified-payer" } as const;
    expect(await harness.mutation(internal.billing.prepareCheckout, args)).toEqual({ ready: true, providerPlanCode: "PLN_starter", pricing: starterCheckout.expectedPricing });
    expect(await harness.mutation(internal.billing.prepareCheckout, { ...args, ownerId: "google:payer-other", reference: "px-payer-other" })).toEqual({ ready: false, code: "CHECKOUT_IN_PROGRESS" });
    expect(await other.owner.query(api.billing.overview, { now: Date.now() })).toMatchObject({ checkout: null });
  });

  it("holds an abandoned checkout until the provider timeout and confirms late payments", async () => {
    const harness = createHarness();
    const seller = await tenant(harness, "checkout-late-status");
    await seller.owner.mutation(api.compliance.acceptLegal, { documents: ["billing"], method: "checkout_gate" });
    const request = mockCheckout();
    const args = starterCheckout;
    const first = await seller.owner.action(api.billing.createCheckout, args);
    const abandoned = () => Response.json({ status: true, data: { status: "abandoned", reference: first.reference } });
    request.mockResolvedValueOnce(abandoned());
    expect(await seller.owner.action(api.billing.verifyCheckout, { reference: first.reference })).toMatchObject({ state: "pending" });
    vi.setSystemTime(Date.now() + 30 * 60_000 + 1);
    await harness.mutation(internal.billing.sweep, {});
    await expect(seller.owner.action(api.billing.createCheckout, args)).rejects.toThrow("CHECKOUT_IN_PROGRESS");
    request.mockResolvedValueOnce(abandoned());
    expect(await seller.owner.action(api.billing.verifyCheckout, { reference: first.reference })).toMatchObject({ state: "closed" });
    const second = await seller.owner.action(api.billing.createCheckout, args);
    vi.setSystemTime(Date.now() + 31 * 60_000);
    request.mockResolvedValueOnce(Response.json({ status: true, data: { status: "success", reference: second.reference, amount: BILLING_PLANS.starter.monthlyAmountKobo, currency: "NGN", paid_at: new Date().toISOString() } }));
    expect(await seller.owner.action(api.billing.verifyCheckout, { reference: second.reference })).toMatchObject({ state: "confirmed" });
    expect(await seller.owner.query(api.billing.overview, { now: Date.now() })).toMatchObject({ plan: "starter", status: "active", checkout: null });
  });

  it("blocks a replacement subscription until Paystack renewal and paid access end", async () => {
    const harness = createHarness();
    const seller = await tenant(harness, "checkout-replacement");
    const intent = { ownerId: "google:checkout-replacement", reference: "px-original", ...starterCheckout } as const;
    await harness.mutation(internal.billing.prepareCheckout, intent);
    await harness.mutation(internal.billing.reconcileVerifiedPayment, { reference: intent.reference, amountKobo: starterAmount, currency: "NGN", paidAt: Date.now(), providerSubscriptionCode: "SUB_original", providerEmailToken: "email-token" });
    const subscriptionId = await harness.run(async (ctx) => (await ctx.db.query("businessSubscriptions").withIndex("by_business", (index) => index.eq("businessId", seller.businessId)).unique())!._id);
    expect(await harness.mutation(internal.billing.markCancellation, { subscriptionId, subscriptionCode: "SUB_different" })).toBe(false);
    expect(await harness.mutation(internal.billing.prepareCheckout, { ...intent, reference: "px-replacement" })).toEqual({ ready: false, code: "PLAN_CHANGE_REQUIRES_SUPPORT" });
    expect(await harness.mutation(internal.billing.markCancellation, { subscriptionId, subscriptionCode: "SUB_original" })).toBe(true);
    expect(await harness.mutation(internal.billing.prepareCheckout, { ...intent, reference: "px-replacement" })).toEqual({ ready: false, code: "PLAN_CHANGE_REQUIRES_SUPPORT" });
    await harness.run(async (ctx) => { await ctx.db.patch(subscriptionId, { currentPeriodEnd: Date.now() - 60_000 }); });
    expect(await seller.owner.query(api.foundation.workspace, {})).toMatchObject({ readOnly: true, launchReady: false });
    expect(await harness.mutation(internal.billing.prepareCheckout, { ...intent, reference: "px-replacement" })).toEqual({ ready: true, providerPlanCode: "PLN_starter", pricing: starterCheckout.expectedPricing });
  });

  it("does not delete a workspace while checkout can still create a subscription", async () => {
    const harness = createHarness();
    const seller = await tenant(harness, "deletion-open-checkout");
    const args = { businessId: seller.businessId, confirmation: "deletion-open-checkout" };
    const reference = "px-open-at-deletion";
    await harness.mutation(internal.billing.prepareCheckout, { ownerId: "google:deletion-open-checkout", reference, ...starterCheckout });
    await harness.mutation(internal.billing.updateCheckout, { reference, state: "pending", timeoutSeconds: 1_800 });
    await expect(seller.owner.action(api.compliance.requestAccountDeletion, args)).rejects.toThrow("BILLING_CHECKOUT_REVIEW_REQUIRED");
    expect(await harness.run((ctx) => ctx.db.get(seller.businessId))).toMatchObject({ foundationVersion: 1 });
  });

  it("confirms Paystack renewal is off before deleting an expired paid workspace", async () => {
    const harness = createHarness();
    const seller = await tenant(harness, "deletion-expired-renewal");
    const reference = "px-renewing-at-deletion";
    const amountKobo = BILLING_PLANS.starter.monthlyAmountKobo;
    await harness.mutation(internal.billing.prepareCheckout, { ownerId: "google:deletion-expired-renewal", reference, ...starterCheckout });
    await harness.mutation(internal.billing.reconcileVerifiedPayment, { reference, amountKobo, currency: "NGN", paidAt: Date.now(), providerSubscriptionCode: "SUB_delete", providerEmailToken: "synthetic-token" });
    await harness.run(async (ctx) => {
      const subscription = await ctx.db.query("businessSubscriptions").withIndex("by_business", (index) => index.eq("businessId", seller.businessId)).unique();
      await ctx.db.patch(subscription!._id, { currentPeriodEnd: Date.now() - 1 });
    });
    await harness.mutation(internal.billing.sweep, {});
    const args = { businessId: seller.businessId, confirmation: "deletion-expired-renewal" };
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ status: false }, { status: 503 }));
    await expect(seller.owner.action(api.compliance.requestAccountDeletion, args)).rejects.toThrow("PAYSTACK_REQUEST_FAILED");
    expect(await harness.run((ctx) => ctx.db.get(seller.businessId))).toMatchObject({ foundationVersion: 1 });
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ status: true }));
    await seller.owner.action(api.compliance.requestAccountDeletion, args);
    expect(await harness.run((ctx) => ctx.db.get(seller.businessId))).toMatchObject({ foundationVersion: 0 });
    expect(fetch).toHaveBeenLastCalledWith("https://api.paystack.co/subscription/disable", expect.objectContaining({ method: "POST", body: JSON.stringify({ code: "SUB_delete", token: "synthetic-token" }) }));
  });

  it("counts an AI-assisted customer chat once and stops at the trial limit", async () => {
    const harness = createHarness();
    const source = await tenant(harness, "usage-metering");
    const first = await conversation(harness, source.businessId, "001");
    const business = await harness.run((ctx) => ctx.db.get(source.businessId));
    expect(business).not.toBeNull();
    await harness.run(async (ctx) => {
      expect(await reserveAssistedConversation(ctx, { business: business!, conversationId: first })).toBe(true);
      expect(await reserveAssistedConversation(ctx, { business: business!, conversationId: first })).toBe(true);
    });
    const subscription = await harness.run((ctx) => ctx.db.query("businessSubscriptions").withIndex("by_business", (q) => q.eq("businessId", source.businessId)).unique());
    await harness.run(async (ctx) => {
      const usage = await ctx.db.query("billingUsagePeriods").withIndex("by_business_metric_period", (q) => q.eq("businessId", source.businessId).eq("metric", "assisted_conversation").eq("periodStart", subscription!.currentPeriodStart!)).unique();
      expect(usage?.quantity).toBe(1);
      await ctx.db.patch(usage!._id, { quantity: TRIAL_ASSISTED_CONVERSATIONS });
    });
    const second = await conversation(harness, source.businessId, "002");
    expect(await harness.run((ctx) => reserveAssistedConversation(ctx, { business: business!, conversationId: second }))).toBe(false);
  });

  it("allows Starter AI drafts while keeping automated replies disabled", async () => {
    const harness = createHarness();
    const source = await tenant(harness, "starter-drafts");
    await harness.mutation(internal.billing.prepareCheckout, { ownerId: "google:starter-drafts", reference: "px_starter_drafts", ...starterCheckout });
    await harness.mutation(internal.billing.reconcileVerifiedPayment, { reference: "px_starter_drafts", amountKobo: BILLING_PLANS.starter.monthlyAmountKobo, currency: "NGN", paidAt: Date.now() });
    const chat = await conversation(harness, source.businessId, "starter");
    const business = await harness.run((ctx) => ctx.db.get(source.businessId));
    expect(await harness.run((ctx) => reserveAssistedConversation(ctx, { business: business!, conversationId: chat }))).toBe(true);
    expect(await source.owner.query(api.billing.overview, { now: Date.now() })).toMatchObject({ plan: "starter", automation: false, assistedConversationsUsed: 1, assistedConversationLimit: 300 });
  });

  it("rejects a verified payment when the amount is tampered with", async () => {
    const harness = createHarness();
    const source = await tenant(harness, "amount-mismatch");
    await harness.mutation(internal.billing.prepareCheckout, { ownerId: "google:amount-mismatch", reference: "px_amount_test", ...starterCheckout });
    await expect(harness.mutation(internal.billing.reconcileVerifiedPayment, { reference: "px_amount_test", amountKobo: 100, currency: "NGN", paidAt: Date.now() })).rejects.toThrow("BILLING_PAYMENT_MISMATCH");
    expect((await source.owner.query(api.billing.overview, { now: Date.now() }))?.plan).toBe("trial");
  });

  it("activates the purchased plan idempotently and keeps another tenant isolated", async () => {
    const harness = createHarness();
    const source = await tenant(harness, "paid-owner");
    const other = await tenant(harness, "other-owner");
    await harness.mutation(internal.billing.prepareCheckout, { ownerId: "google:paid-owner", reference: "px_paid_test", plan: "growth", billingInterval: "annual" });
    const payment = { reference: "px_paid_test", amountKobo: BILLING_PLANS.growth.annualAmountKobo, currency: "NGN", paidAt: Date.now(), transactionId: "txn_1", providerPlanCode: "PLN_growthannual", providerCustomerCode: "CUS_1", providerSubscriptionCode: "SUB_1", providerEmailToken: "email-token" };
    expect(await harness.mutation(internal.billing.reconcileVerifiedPayment, payment)).toBe(true);
    expect(await harness.mutation(internal.billing.reconcileVerifiedPayment, payment)).toBe(true);
    expect(await harness.run((ctx) => ctx.db.query("billingPayments").collect())).toHaveLength(1);
    expect(await source.owner.query(api.billing.overview, { now: Date.now() })).toMatchObject({ plan: "growth", status: "active", billingInterval: "annual", amountKobo: BILLING_PLANS.growth.annualAmountKobo });
    expect((await other.owner.query(api.billing.overview, { now: Date.now() }))?.plan).toBe("trial");
  });

  it("deduplicates webhook events and enters a seven-day grace period on renewal failure", async () => {
    const harness = createHarness();
    const source = await tenant(harness, "grace-period");
    await harness.mutation(internal.billing.prepareCheckout, { ownerId: "google:grace-period", reference: "px_grace_test", ...starterCheckout });
    await harness.mutation(internal.billing.reconcileVerifiedPayment, { reference: "px_grace_test", amountKobo: BILLING_PLANS.starter.monthlyAmountKobo, currency: "NGN", paidAt: Date.now(), providerCustomerCode: "CUS_GRACE", providerSubscriptionCode: "SUB_GRACE" });
    const event = { eventDigest: "digest-failure", eventType: "invoice.payment_failed", providerSubscriptionCode: "SUB_GRACE" };
    expect(await harness.mutation(internal.billing.processWebhook, event)).toEqual({ processed: true });
    expect(await harness.mutation(internal.billing.processWebhook, event)).toEqual({ processed: true });
    const overview = await source.owner.query(api.billing.overview, { now: Date.now() });
    expect(overview?.status).toBe("past_due");
    expect(overview?.readOnly).toBe(false);
    expect(await harness.run((ctx) => ctx.db.query("billingWebhookEvents").collect())).toHaveLength(1);
  });

  it("does not extend grace when Paystack sends a later failure event", async () => {
    const harness = createHarness();
    await tenant(harness, "fixed-grace");
    await harness.mutation(internal.billing.prepareCheckout, { ownerId: "google:fixed-grace", reference: "px_fixed_grace", plan: "growth", billingInterval: "monthly" });
    await harness.mutation(internal.billing.reconcileVerifiedPayment, { reference: "px_fixed_grace", amountKobo: BILLING_PLANS.growth.monthlyAmountKobo, currency: "NGN", paidAt: Date.now(), providerSubscriptionCode: "SUB_FIXED_GRACE" });
    await harness.mutation(internal.billing.processWebhook, { eventDigest: "failure-one", eventType: "invoice.payment_failed", providerSubscriptionCode: "SUB_FIXED_GRACE" });
    const firstGrace = Date.now() + PAYMENT_GRACE_DAYS * 86_400_000;
    vi.advanceTimersByTime(3 * 86_400_000);
    await harness.mutation(internal.billing.processWebhook, { eventDigest: "failure-two", eventType: "invoice.payment_failed", providerSubscriptionCode: "SUB_FIXED_GRACE" });
    const subscription = await harness.run((ctx) => ctx.db.query("businessSubscriptions").withIndex("by_provider_subscription", (q) => q.eq("provider", "paystack").eq("providerSubscriptionCode", "SUB_FIXED_GRACE")).unique());
    expect(subscription?.graceEndsAt).toBe(firstGrace);
  });

  it("resets annual-plan usage monthly and clamps calendar renewals", async () => {
    const harness = createHarness();
    const source = await tenant(harness, "annual-window");
    await harness.mutation(internal.billing.prepareCheckout, { ownerId: "google:annual-window", reference: "px_annual_window", plan: "growth", billingInterval: "annual" });
    await harness.mutation(internal.billing.reconcileVerifiedPayment, { reference: "px_annual_window", amountKobo: BILLING_PLANS.growth.annualAmountKobo, currency: "NGN", paidAt: Date.now() });
    const business = await harness.run((ctx) => ctx.db.get(source.businessId));
    const access = await harness.run((ctx) => billingAccess(ctx, business!));
    expect(access.assistedConversationsUsed).toBe(0);
    expect(access.periodStart).toBe(Date.now());
    expect(access.periodEnd).toBe(periodEndFrom(Date.now(), "monthly"));
    expect(annualUsageWindow(Date.UTC(2027, 0, 31, 12), Date.UTC(2027, 2, 30, 12))).toEqual({ start: Date.UTC(2027, 1, 28, 12), end: Date.UTC(2027, 2, 31, 12) });
    expect(periodEndFrom(Date.UTC(2027, 0, 31, 12), "monthly")).toBe(Date.UTC(2027, 1, 28, 12));
    expect(periodEndFrom(Date.UTC(2028, 1, 29, 12), "annual")).toBe(Date.UTC(2029, 1, 28, 12));
  });

  it("rejects unsigned and oversized Paystack webhooks", async () => {
    const harness = createHarness();
    const body = JSON.stringify({ event: "charge.success", data: {} });
    const unsigned = await harness.fetch("/api/webhook/paystack", { method: "POST", body });
    expect(unsigned.status).toBe(401);
    const oversized = await harness.fetch("/api/webhook/paystack", { method: "POST", headers: { "content-type": "application/json", "content-length": "256001", "x-paystack-signature": "0".repeat(128) }, body });
    expect(oversized.status).toBe(413);
  });

  it("accepts a valid signed Paystack event exactly once", async () => {
    const harness = createHarness();
    await tenant(harness, "signed-webhook");
    await harness.mutation(internal.billing.prepareCheckout, { ownerId: "google:signed-webhook", reference: "px_signed_webhook", ...starterCheckout });
    const body = JSON.stringify({ event: "charge.success", data: { reference: "px_signed_webhook", status: "success", amount: BILLING_PLANS.starter.monthlyAmountKobo, currency: "NGN", paid_at: new Date().toISOString(), plan: { plan_code: "PLN_starter" }, customer: { customer_code: "CUS_SIGNED" }, subscription: { subscription_code: "SUB_SIGNED", email_token: "signed-token" } } });
    const signature = createHmac("sha512", process.env.PAYSTACK_SECRET_KEY!).update(body).digest("hex");
    const request = () => harness.fetch("/api/webhook/paystack", { method: "POST", headers: { "content-type": "application/json", "x-paystack-signature": signature }, body });
    expect((await request()).status).toBe(200);
    expect((await request()).status).toBe(200);
    expect(await harness.run((ctx) => ctx.db.query("billingPayments").collect())).toHaveLength(1);
    expect(await harness.run((ctx) => ctx.db.query("billingWebhookEvents").collect())).toHaveLength(1);
  });

  it.each([true, false])("binds the signed subscription and payment in either order (subscription first: %s)", async (subscriptionFirst) => {
    const harness = createHarness();
    const seller = await tenant(harness, "binding-owner");
    const other = await tenant(harness, "binding-other");
    const reference = "px-binding-reference";
    const providerPlanCode = "PLN_starter";
    const amountKobo = BILLING_PLANS.starter.monthlyAmountKobo;
    const emailToken = "synthetic-cancellation-token";
    const bindingFields = { customer: { customer_code: "CUS_binding" }, authorization: { authorization_code: "AUTH_binding" } };
    const subscription = { ...bindingFields, subscription_code: "SUB_binding", email_token: emailToken, amount: amountKobo, plan: { plan_code: providerPlanCode }, createdAt: new Date().toISOString() };
    const payment = { ...bindingFields, reference, status: "success", amount: amountKobo, currency: "NGN", paid_at: new Date().toISOString(), plan_object: { plan_code: providerPlanCode } };
    await harness.mutation(internal.billing.prepareCheckout, { ownerId: "google:binding-owner", reference, ...starterCheckout });
    if (subscriptionFirst) {
      expect((await sendSignedWebhook(harness, "subscription.create", subscription)).status).toBe(200);
      const events = await harness.run((ctx) => ctx.db.query("billingWebhookEvents").collect());
      expect(events).toEqual([expect.objectContaining({ state: "deferred", binding: expect.objectContaining({ subscriptionCode: "SUB_binding" }) })]);
      expect(JSON.stringify(events)).not.toContain(emailToken);
      expect(JSON.stringify(events)).not.toContain("AUTH_binding");
      expect(await seller.owner.query(api.billing.overview, { now: Date.now() })).toMatchObject({ plan: "trial", canCancel: false });
      expect(await harness.run((ctx) => ctx.db.query("billingPayments").collect())).toHaveLength(0);
    }
    expect((await sendSignedWebhook(harness, "charge.success", payment)).status).toBe(200);
    if (!subscriptionFirst) {
      expect(await seller.owner.query(api.billing.overview, { now: Date.now() })).toMatchObject({ plan: "starter", canCancel: false, renewalSyncPending: true });
      expect((await sendSignedWebhook(harness, "subscription.create", subscription)).status).toBe(200);
    }
    expect((await sendSignedWebhook(harness, "subscription.create", subscription)).status).toBe(200);
    expect(await seller.owner.query(api.billing.overview, { now: Date.now() })).toMatchObject({ plan: "starter", canCancel: true, renewalSyncPending: false });
    expect(await other.owner.query(api.billing.overview, { now: Date.now() })).toMatchObject({ plan: "trial", canCancel: false });
    const stored = await harness.query(internal.billing.cancellationDetails, { ownerId: "google:binding-owner" });
    expect(stored).toMatchObject({ subscriptionCode: "SUB_binding", businessId: seller.businessId });
    expect(await decryptSecret(stored!.emailTokenCiphertext, `billing:${seller.businessId}:paystack-email-token`)).toBe(emailToken);
    expect(await harness.run((ctx) => ctx.db.query("billingPayments").collect())).toHaveLength(1);
    expect(await harness.run((ctx) => ctx.db.query("billingWebhookEvents").collect())).toEqual(expect.arrayContaining([expect.objectContaining({ eventType: "subscription.create", state: "processed", businessId: seller.businessId })]));
  });

  it("never binds another authorization and clears expired encrypted webhook details", async () => {
    const harness = createHarness();
    const seller = await tenant(harness, "nonmatching-binding");
    const reference = "px-no-binding";
    const providerPlanCode = "PLN_starter";
    const amountKobo = BILLING_PLANS.starter.monthlyAmountKobo;
    const plan = { plan_code: providerPlanCode };
    const customer = { customer_code: "CUS_shared" };
    await harness.mutation(internal.billing.prepareCheckout, { ownerId: "google:nonmatching-binding", reference, ...starterCheckout });
    await sendSignedWebhook(harness, "subscription.create", { customer, plan, amount: amountKobo, authorization: { authorization_code: "AUTH_wrong" }, subscription_code: "SUB_wrong", email_token: "wrong-token", createdAt: new Date().toISOString() });
    await sendSignedWebhook(harness, "charge.success", { reference, customer, plan, amount: amountKobo, authorization: { authorization_code: "AUTH_right" }, status: "success", currency: "NGN", paid_at: new Date().toISOString() });
    expect(await seller.owner.query(api.billing.overview, { now: Date.now() })).toMatchObject({ plan: "starter", canCancel: false, renewalSyncPending: true });
    vi.setSystemTime(Date.now() + 7 * 86_400_000 + 1);
    await harness.mutation(internal.billing.sweep, {});
    const [event] = await harness.run((ctx) => ctx.db.query("billingWebhookEvents").withIndex("by_state_received", (index) => index.eq("state", "failed")).collect());
    expect(event).toMatchObject({ code: "BILLING_SUBSCRIPTION_BINDING_UNMATCHED" });
    expect(event.binding).toBeUndefined();
    expect(event.businessId).toBeUndefined();
  });

  it("records a signed payment mismatch once without applying access", async () => {
    const harness = createHarness();
    const source = await tenant(harness, "webhook-mismatch");
    await harness.mutation(internal.billing.prepareCheckout, { ownerId: "google:webhook-mismatch", reference: "px_webhook_mismatch", ...starterCheckout });
    const event = { eventDigest: "mismatch-digest", eventType: "charge.success", status: "success", reference: "px_webhook_mismatch", currency: "NGN", paidAt: Date.now(), providerPlanCode: "PLN_starter", amountKobo: 100 };
    expect(await harness.mutation(internal.billing.processWebhook, event)).toEqual({ processed: false });
    expect(await harness.mutation(internal.billing.processWebhook, event)).toEqual({ processed: false });
    const events = await harness.run((ctx) => ctx.db.query("billingWebhookEvents").collect());
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ state: "failed", code: "BILLING_PAYMENT_MISMATCH" });
    expect((await source.owner.query(api.billing.overview, { now: Date.now() }))?.plan).toBe("trial");
  });

  it("extends access exactly once for a new renewal bound to the right subscription", async () => {
    const harness = createHarness();
    const source = await tenant(harness, "renewal-check");
    const amountKobo = BILLING_PLANS.starter.monthlyAmountKobo;
    const providerPlanCode = "PLN_starter";
    const providerSubscriptionCode = "SUB_renewal_check";
    const providerCustomerCode = "CUS_renewal_check";
    const reference = "px_initial_renewal_check";
    await harness.mutation(internal.billing.prepareCheckout, { ownerId: "google:renewal-check", reference, ...starterCheckout });
    await harness.mutation(internal.billing.reconcileVerifiedPayment, { reference, amountKobo, currency: "NGN", paidAt: Date.now(), providerPlanCode, providerSubscriptionCode, providerCustomerCode });
    const initialEnd = periodEndFrom(Date.now(), "monthly");
    vi.setSystemTime(initialEnd);
    const renewal = { eventType: "charge.success", status: "success", reference: "px_renewal_check", transactionId: "renewal-transaction", amountKobo, currency: "NGN", paidAt: Date.now(), providerPlanCode, providerSubscriptionCode, providerCustomerCode };
    const currentSubscription = () => harness.run((ctx) => ctx.db.query("businessSubscriptions").withIndex("by_business", (index) => index.eq("businessId", source.businessId)).unique());
    expect(await harness.mutation(internal.billing.processWebhook, { ...renewal, eventDigest: "different-customer", providerCustomerCode: "CUS_unrelated" })).toEqual({ processed: false });
    expect((await currentSubscription())?.currentPeriodEnd).toBe(initialEnd);
    expect(await harness.mutation(internal.billing.processWebhook, { ...renewal, eventDigest: "renewal-first" })).toEqual({ processed: true });
    expect(await harness.mutation(internal.billing.processWebhook, { ...renewal, eventDigest: "renewal-redelivery" })).toEqual({ processed: true });
    expect((await currentSubscription())?.currentPeriodEnd).toBe(periodEndFrom(initialEnd, "monthly"));
    expect(await harness.run((ctx) => ctx.db.query("billingPayments").collect())).toHaveLength(2);
  });

  it("expires access and disables automation after the period and grace end", async () => {
    const harness = createHarness();
    const source = await tenant(harness, "expired-access");
    await harness.run(async (ctx) => {
      const subscription = await ctx.db.query("businessSubscriptions").withIndex("by_business", (q) => q.eq("businessId", source.businessId)).unique();
      await ctx.db.patch(subscription!._id, { status: "past_due", currentPeriodEnd: Date.now() - 10_000, graceEndsAt: Date.now() - 1 });
      await ctx.db.patch(source.businessId, { customerAutoReplyEnabled: true, groupAutoReplyEnabled: true, aiEnabled: true, killSwitch: false });
    });
    const other = await tenant(harness, "grace-still-active");
    await harness.run(async (ctx) => {
      const subscription = await ctx.db.query("businessSubscriptions").withIndex("by_business", (index) => index.eq("businessId", other.businessId)).unique();
      await ctx.db.patch(subscription!._id, { status: "past_due", currentPeriodEnd: Date.now() - 60_000, graceEndsAt: Date.now() + 60_000 });
    });
    await harness.mutation(internal.billing.sweep, {});
    const business = await harness.run((ctx) => ctx.db.get(source.businessId));
    expect(business).toMatchObject({ customerAutoReplyEnabled: false, groupAutoReplyEnabled: false, aiEnabled: false, killSwitch: true });
    expect((await source.owner.query(api.billing.overview, { now: Date.now() }))?.readOnly).toBe(true);
    expect(await other.owner.query(api.billing.overview, { now: Date.now() })).toMatchObject({ status: "past_due", readOnly: false });
  });
});
