import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { BILLING_PLANS } from "../convex/lib/billingCatalog";
import { periodEndFrom } from "../convex/lib/billingPlans";
import { adminCode, createHarness, registeredGoogle, syntheticAdminSecret, tenant, type Harness } from "./harness";

const monthly = { plan: "starter", billingInterval: "monthly" } as const;
const regularAmount = BILLING_PLANS.starter.monthlyAmountKobo;
const standardPrice = { listAmountKobo: regularAmount, amountKobo: regularAmount, renewalAmountKobo: regularAmount };
const day = 86_400_000;
const page = { cursor: null, numItems: 10 };

async function admin(harness: Harness) {
  const operator = await registeredGoogle(harness, "billing-admin");
  expect(await operator.action(api.auth.verifyAdmin, { code: adminCode() })).toBe(true);
  return operator;
}

async function acceptBilling(seller: Awaited<ReturnType<typeof tenant>>) {
  await seller.owner.mutation(api.compliance.acceptLegal, { documents: ["billing"], method: "checkout_gate" });
}

function providerMock(options: { loseInitialization?: boolean } = {}) {
  const provider = vi.mocked(fetch);
  provider.mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname;
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const ok = (data: unknown) => Response.json({ status: true, data });
    if (path === "/plan") return ok({ ...body, plan_code: `PLN_${body.amount}`, invoice_limit: 0 });
    if (path.startsWith("/plan/")) {
      const code = path.slice("/plan/".length);
      return ok({ plan_code: code, currency: "NGN", interval: "monthly", amount: code === "PLN_old" ? regularAmount : Number(code.slice(4)), invoice_limit: 0 });
    }
    if (path === "/integration/payment_session_timeout") return ok({ payment_session_timeout: 1800 });
    if (path === "/transaction/initialize") {
      if (options.loseInitialization) throw new Error("PROVIDER_UNCERTAIN");
      return ok({ reference: body.reference, authorization_url: "https://checkout.paystack.com/synthetic-checkout" });
    }
    if (path === "/subscription/disable") return ok({});
    throw new Error(`UNEXPECTED_PROVIDER_CALL:${path}`);
  });
  return provider;
}

function webhook(harness: Harness, event: string, data: unknown) {
  const body = JSON.stringify({ event, data });
  const signature = createHmac("sha512", process.env.PAYSTACK_SECRET_KEY!).update(body).digest("hex");
  return harness.fetch("/api/webhook/paystack", { method: "POST", headers: { "Content-Type": "application/json", "x-paystack-signature": signature }, body });
}

describe("admin billing controls", () => {
  beforeEach(() => {
    vi.stubEnv("ADMIN_USER_IDS", "google:billing-admin");
    vi.stubEnv("ADMIN_TOTP_SECRETS", JSON.stringify({ "google:billing-admin": syntheticAdminSecret }));
    vi.stubEnv("PAYSTACK_SECRET_KEY", "sk_test_syntheticbilling");
    vi.stubEnv("PAYSTACK_PLAN_STARTER_MONTHLY", "PLN_old");
    vi.stubEnv("SITE_URL", "https://workspace.example.test");
  });

  it("reports stale Paystack plan codes and reconnects a price in the current mode", async () => {
    vi.stubEnv("PAYSTACK_PLAN_STARTER_ANNUAL", "PLN_starterannual");
    vi.stubEnv("PAYSTACK_PLAN_GROWTH_MONTHLY", "PLN_growth");
    vi.stubEnv("PAYSTACK_PLAN_GROWTH_ANNUAL", "PLN_growthannual");
    const harness = createHarness();
    const operator = await admin(harness);
    const seller = await tenant(harness, "reconnect-price");
    await acceptBilling(seller);
    const provider = vi.mocked(fetch);
    provider.mockImplementation(async (input, init) => {
      const path = new URL(String(input)).pathname;
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      const ok = (data: unknown) => Response.json({ status: true, data });
      if (path === "/integration/payment_session_timeout") return ok({ payment_session_timeout: 1800 });
      if (path === "/plan" && init?.method === "POST") return ok({ ...body, plan_code: "PLN_fresh", invoice_limit: 0 });
      if (path.startsWith("/plan/")) {
        const code = path.slice("/plan/".length);
        if (code === "PLN_old") return Response.json({ status: false, message: "Plan not found" }, { status: 400 });
        if (code === "PLN_fresh") return ok({ plan_code: code, amount: regularAmount, currency: "NGN", interval: "monthly", invoice_limit: 0 });
        if (code === "PLN_starterannual") return ok({ plan_code: code, amount: BILLING_PLANS.starter.annualAmountKobo, currency: "NGN", interval: "annually", invoice_limit: 0 });
        if (code === "PLN_growth") return ok({ plan_code: code, amount: BILLING_PLANS.growth.monthlyAmountKobo, currency: "NGN", interval: "monthly", invoice_limit: 0 });
        if (code === "PLN_growthannual") return ok({ plan_code: code, amount: BILLING_PLANS.growth.annualAmountKobo, currency: "NGN", interval: "annually", invoice_limit: 0 });
      }
      if (path === "/transaction/initialize") return ok({ reference: body.reference, authorization_url: "https://checkout.paystack.com/synthetic-checkout" });
      throw new Error(`UNEXPECTED_PROVIDER_CALL:${path}`);
    });
    expect(await operator.action(api.billingAccounts.checkPaymentConnection, {})).toEqual({
      checkoutMinutes: 30,
      issues: [{ plan: "starter", billingInterval: "monthly", code: "BILLING_PLAN_MISMATCH" }],
    });
    await expect(seller.owner.action(api.billing.createCheckout, { ...monthly, expectedPricing: standardPrice })).rejects.toThrow("BILLING_PLAN_MISMATCH");
    await expect(seller.owner.action(api.billingAdmin.reconnectPrice, { ...monthly, revision: 0 })).rejects.toThrow("ADMIN_FORBIDDEN");
    await expect(operator.action(api.billingAdmin.reconnectPrice, { ...monthly, revision: 1 })).rejects.toThrow("BILLING_SETTINGS_CHANGED");
    await operator.action(api.billingAdmin.reconnectPrice, { ...monthly, revision: 0 });
    expect(await operator.action(api.billingAccounts.checkPaymentConnection, {})).toEqual({ checkoutMinutes: 30, issues: [] });
    const history = await operator.query(api.billingAdmin.history, { paginationOpts: page });
    expect(history.page[0]).toMatchObject({ label: "Reconnected Paystack price" });
    expect(history.page[0].detail).toContain("Existing subscriptions and checkouts are unchanged");
    expect(await harness.run((ctx) => ctx.db.query("billingProviderRates").collect())).toEqual([
      expect.objectContaining({ key: `test:NGN:starter:monthly:${regularAmount}`, providerPlanCode: "PLN_fresh" }),
    ]);
    const checkout = await seller.owner.action(api.billing.createCheckout, { ...monthly, expectedPricing: standardPrice });
    expect(checkout.authorizationUrl).toBe("https://checkout.paystack.com/synthetic-checkout");
  });

  it("lets an operator update plan presentation without changing entitlements", async () => {
    const harness = createHarness();
    const operator = await admin(harness);
    const seller = await tenant(harness, "plan-content");
    const before = await operator.query(api.billingAdmin.settings, {});
    expect(before.plans.find((row) => row.plan === "starter")?.content).toMatchObject({ revision: 0, description: "For sellers getting their inbox and follow-ups organized." });
    await expect(seller.owner.mutation(api.billingAdmin.savePlanContent, { plan: "starter", revision: 0, content: { description: "Custom wording for starter sellers.", highlights: ["One connected WhatsApp number"] } })).rejects.toThrow("ADMIN_FORBIDDEN");
    await expect(operator.mutation(api.billingAdmin.savePlanContent, { plan: "starter", revision: 0, content: { description: "short", highlights: ["One connected WhatsApp number"] } })).rejects.toThrow("BILLING_INVALID_VALUE");
    await expect(operator.mutation(api.billingAdmin.savePlanContent, { plan: "starter", revision: 0, content: { description: "Valid custom wording for starter sellers.", highlights: ["Same line", "same line"] } })).rejects.toThrow("BILLING_INVALID_VALUE");
    await operator.mutation(api.billingAdmin.savePlanContent, { plan: "starter", revision: 0, content: { description: "  Custom   wording for starter sellers.  ", highlights: [" One connected WhatsApp number ", "Lead capture and recorded orders"] } });
    const catalog = await harness.query(api.billing.catalog, {});
    expect(catalog.plans.starter.content).toEqual({ description: "Custom wording for starter sellers.", highlights: ["One connected WhatsApp number", "Lead capture and recorded orders"] });
    expect(catalog.plans.starter.benefits).toMatchObject({ assistedConversationLimit: 300, automation: false, enabledGroupLimit: 0 });
    const after = await operator.query(api.billingAdmin.settings, {});
    expect(after.plans.find((row) => row.plan === "starter")?.content).toEqual({ description: "Custom wording for starter sellers.", highlights: ["One connected WhatsApp number", "Lead capture and recorded orders"], revision: 1 });
    await expect(operator.mutation(api.billingAdmin.savePlanContent, { plan: "starter", revision: 0, content: { description: "Another custom wording for starter sellers.", highlights: ["One connected WhatsApp number"] } })).rejects.toThrow("BILLING_SETTINGS_CHANGED");
    await operator.mutation(api.billingAdmin.savePlanContent, { plan: "starter", revision: 1, content: { description: "Custom wording for starter sellers.", highlights: ["One connected WhatsApp number", "Lead capture and recorded orders"] } });
    expect((await operator.query(api.billingAdmin.settings, {})).plans.find((row) => row.plan === "starter")?.content.revision).toBe(1);
    const history = await operator.query(api.billingAdmin.history, { paginationOpts: page });
    expect(history.page[0]).toMatchObject({ label: "Updated plan presentation" });
    expect(history.page[0].detail).toContain("Entitlements unchanged");
  });

  it("publishes new prices and benefits without repricing existing checkout or renewing customers", async () => {
    const harness = createHarness();
    const seller = await tenant(harness, "published-old");
    const newcomer = await tenant(harness, "published-new");
    const operator = await admin(harness);
    const provider = providerMock();
    await acceptBilling(seller); await acceptBilling(newcomer);
    const existing = await seller.owner.action(api.billing.createCheckout, { ...monthly, expectedPricing: standardPrice });
    const price = { ...monthly, amountKobo: 1_025_050, enabled: true, revision: 0 };
    await expect(seller.owner.action(api.billingAdmin.publishPrice, price)).rejects.toThrow("ADMIN_FORBIDDEN");
    await operator.action(api.billingAdmin.publishPrice, price);
    await expect(operator.action(api.billingAdmin.publishPrice, price)).rejects.toThrow("BILLING_SETTINGS_CHANGED");
    await operator.mutation(api.billingAdmin.saveBenefits, { plan: "starter", revision: 0, benefits: { assistedConversationLimit: 450, automation: true, enabledGroupLimit: 2 } });
    const catalog = await harness.query(api.billing.catalog, {});
    expect(catalog.plans.starter.prices.monthly).toEqual({ amountKobo: price.amountKobo, enabled: true, available: true });
    expect(JSON.stringify(catalog)).not.toMatch(/PLN_|sk_test_/);
    const charge = { reference: existing.reference, status: "success", amount: regularAmount, currency: "NGN", paid_at: new Date().toISOString(), subscription: { subscription_code: "SUB_existing" }, plan: "PLN_old" };
    expect(await (await webhook(harness, "charge.success", charge)).json()).toMatchObject({ processed: true });
    expect(await seller.owner.query(api.billing.overview, { now: Date.now() })).toMatchObject({ amountKobo: regularAmount, assistedConversationLimit: 300, automation: false });
    await expect(newcomer.owner.action(api.billing.createCheckout, { ...monthly, expectedPricing: standardPrice })).rejects.toThrow("BILLING_REVIEW_PRICE");
    const newPrice = { listAmountKobo: price.amountKobo, amountKobo: price.amountKobo, renewalAmountKobo: price.amountKobo };
    await newcomer.owner.action(api.billing.createCheckout, { ...monthly, expectedPricing: newPrice });
    expect(provider.mock.calls.filter(([input]) => new URL(String(input)).pathname === "/plan")).toHaveLength(1);
    const history = await operator.query(api.billingAdmin.history, { paginationOpts: page });
    expect(history.page.map((row) => row.label)).toEqual(["Updated plan benefits", "Published a price"]);
    await expect(harness.query(api.billingAdmin.history, { paginationOpts: page })).rejects.toThrow("ADMIN_FORBIDDEN");
    vi.setSystemTime(periodEndFrom(Date.now(), "monthly"));
    expect(await (await webhook(harness, "charge.success", { ...charge, reference: "renewal-existing", paid_at: new Date().toISOString() })).json()).toMatchObject({ processed: true });
    const returningSeller = await registeredGoogle(harness, "published-old");
    expect(await returningSeller.query(api.billing.overview, { now: Date.now() })).toMatchObject({ amountKobo: regularAmount, currentPeriodEnd: periodEndFrom(Date.now(), "monthly") });
  });

  it("snapshots new trial settings, pauses new checkouts, and grants scoped access without creating charges", async () => {
    const harness = createHarness();
    const prior = await tenant(harness, "original-trial");
    const operator = await admin(harness);
    const settings = await operator.query(api.billingAdmin.settings, {});
    const policy = { ...settings.catalog.policy, trialDays: 0, trialChatLimit: 50, graceDays: 2, checkoutEnabled: false };
    await operator.mutation(api.billingAdmin.savePolicy, { policy, revision: 0 });
    const seller = await tenant(harness, "new-trial-disabled");
    await acceptBilling(seller);
    expect(await prior.owner.query(api.billing.overview, { now: Date.now() })).toMatchObject({ plan: "trial", assistedConversationLimit: 100, readOnly: false });
    expect(await seller.owner.query(api.billing.overview, { now: Date.now() })).toMatchObject({ readOnly: true, checkoutOptions: [] });
    await expect(seller.owner.action(api.billing.createCheckout, { ...monthly, expectedPricing: standardPrice })).rejects.toThrow("BILLING_UNAVAILABLE");
    const account = await operator.query(api.billingAccounts.details, { businessId: seller.businessId });
    expect(await operator.query(api.billingAccounts.find, { name: "new-trial" })).toEqual([{ id: seller.businessId, name: "new-trial-disabled" }]);
    const grant = { businessId: seller.businessId, expectedUpdatedAt: account!.updatedAt, change: "grant", plan: "scale", days: 3, reason: "Agreed evaluation period" } as const;
    await expect(prior.owner.mutation(api.billingAccounts.changeAccess, grant)).rejects.toThrow("ADMIN_FORBIDDEN");
    await operator.mutation(api.billingAccounts.changeAccess, grant);
    await expect(operator.mutation(api.billingAccounts.changeAccess, grant)).rejects.toThrow("BILLING_SETTINGS_CHANGED");
    expect(await seller.owner.query(api.billing.overview, { now: Date.now() })).toMatchObject({ status: "complimentary", plan: "scale", currentPeriodEnd: Date.now() + 3 * day, readOnly: false, canCancel: false });
    expect(await harness.run((ctx) => ctx.db.query("billingPayments").collect())).toHaveLength(0);
    vi.setSystemTime(Date.now() + 3 * day + 1);
    await harness.mutation(internal.billing.sweep, {});
    expect(await seller.owner.query(api.billing.overview, { now: Date.now() })).toMatchObject({ readOnly: true });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("holds the last coupon use during uncertain checkout and releases it only on provider-confirmed closure", async () => {
    const harness = createHarness();
    const seller = await tenant(harness, "coupon-first");
    const next = await tenant(harness, "coupon-second");
    const operator = await admin(harness);
    await acceptBilling(seller); await acceptBilling(next);
    const code = "ONE-USE";
    await operator.action(api.billingAdmin.createCoupon, { ...monthly, code, kind: "percent", discount: 25, mode: "prepaid", listAmountKobo: regularAmount, maxRedemptions: 1 });
    const amountKobo = regularAmount * 0.75;
    const expectedPricing = { listAmountKobo: regularAmount, amountKobo, renewalAmountKobo: null };
    expect(await seller.owner.query(api.billing.previewCheckout, { ...monthly, couponCode: "one-use" })).toEqual({ pricing: expectedPricing });
    const provider = providerMock({ loseInitialization: true });
    const args = { ...monthly, couponCode: code, expectedPricing };
    const race = await Promise.allSettled([seller.owner.action(api.billing.createCheckout, args), next.owner.action(api.billing.createCheckout, args)]);
    expect(race.map((item) => item.status === "rejected" && item.reason.message).join(" ")).toMatch(/COUPON_LIMIT_REACHED/);
    expect(race.map((item) => item.status === "rejected" && item.reason.message).join(" ")).toMatch(/PROVIDER_UNCERTAIN/);
    const initializations = provider.mock.calls.filter(([input]) => String(input).endsWith("/transaction/initialize"));
    expect(initializations).toHaveLength(1);
    expect(JSON.parse(String(initializations[0][1]?.body))).not.toHaveProperty("plan");
    const locked = (await harness.run((ctx) => ctx.db.query("billingCheckoutIntents").collect()))[0];
    expect(locked.state).toBe("pending");
    vi.setSystemTime(locked.expiresAt + 1);
    const otherOwner = locked.businessId === seller.businessId ? next.owner : seller.owner;
    expect(await otherOwner.query(api.billing.previewCheckout, { ...monthly, couponCode: code })).toEqual({ code: "COUPON_LIMIT_REACHED" });
    provider.mockResolvedValueOnce(Response.json({ status: true, data: { reference: locked.reference, status: "abandoned" } }));
    expect(await operator.action(api.billing.recheckPayment, { reference: locked.reference })).toMatchObject({ state: "closed" });
    providerMock();
    const newCheckout = await otherOwner.action(api.billing.createCheckout, args);
    const paid = { reference: newCheckout.reference, status: "success", amount: amountKobo, currency: "NGN", paid_at: new Date().toISOString() };
    expect(await (await webhook(harness, "charge.success", paid)).json()).toMatchObject({ processed: true });
    expect(await (await webhook(harness, "charge.success", paid)).json()).toMatchObject({ processed: true });
    expect(await otherOwner.query(api.billing.overview, { now: Date.now() })).toMatchObject({ prepaid: true, canCancel: false, renewalSyncPending: false });
    expect((await operator.query(api.billingAdmin.coupons, { paginationOpts: page })).page).toEqual([expect.objectContaining({ reserved: 0, redeemed: 1 })]);
    expect((await operator.query(api.admin.billing, { rangeDays: 7 })).summary.mrrKobo).toBe(0);
    expect(await harness.run((ctx) => ctx.db.query("billingPayments").collect())).toHaveLength(1);
  });

  it("uses the recurring coupon rate, honours existing sessions after pause, and requires recent admin verification to stop renewal", async () => {
    const harness = createHarness();
    const seller = await tenant(harness, "renewing-coupon");
    const another = await tenant(harness, "no-paused-code");
    const operator = await admin(harness);
    const provider = providerMock();
    await acceptBilling(seller);
    const code = "EVERY-MONTH";
    const amountKobo = regularAmount - 50_125;
    await operator.action(api.billingAdmin.createCoupon, { ...monthly, code, kind: "fixed", discount: 50_125, mode: "recurring", listAmountKobo: regularAmount });
    const [coupon] = (await operator.query(api.billingAdmin.coupons, { paginationOpts: page })).page;
    expect((await operator.query(api.billingAdmin.coupons, { paginationOpts: page, code: ` ${code.toLowerCase()} ` })).page).toEqual([coupon]);
    expect((await operator.query(api.billingAdmin.coupons, { paginationOpts: page, code: "UNKNOWN" })).page).toEqual([]);
    await expect(another.owner.query(api.billingAdmin.coupons, { paginationOpts: page, code })).rejects.toThrow("ADMIN_FORBIDDEN");
    const expectedPricing = { listAmountKobo: regularAmount, amountKobo, renewalAmountKobo: amountKobo };
    const checkout = await seller.owner.action(api.billing.createCheckout, { ...monthly, couponCode: code, expectedPricing });
    const initCall = provider.mock.calls.find(([input]) => String(input).endsWith("/transaction/initialize"));
    expect(JSON.parse(String(initCall?.[1]?.body))).toMatchObject({ plan: `PLN_${amountKobo}`, amount: amountKobo });
    await operator.mutation(api.billingAdmin.saveCouponRules, { id: coupon._id, enabled: false, expected: { enabled: true } });
    expect(await another.owner.query(api.billing.previewCheckout, { ...monthly, couponCode: code })).toEqual({ code: "COUPON_NOT_AVAILABLE" });
    const charge = { reference: checkout.reference, status: "success", amount: amountKobo, currency: "NGN", paid_at: new Date().toISOString(), plan: `PLN_${amountKobo}`, subscription: { subscription_code: "SUB_coupon", email_token: "synthetic-email-token" } };
    expect(await (await webhook(harness, "charge.success", charge)).json()).toMatchObject({ processed: true });
    const account = await operator.query(api.billingAccounts.details, { businessId: seller.businessId });
    expect(account).toMatchObject({ canStopRenewal: true, renews: true, amountKobo });
    const stop = { businessId: seller.businessId, subscriptionId: account!.subscriptionId!, expectedUpdatedAt: account!.updatedAt };
    await expect(another.owner.action(api.billing.stopBusinessRenewal, stop)).rejects.toThrow("ADMIN_FORBIDDEN");
    vi.setSystemTime(Date.now() + 5 * 60_000 + 1);
    await expect(operator.action(api.billing.stopBusinessRenewal, stop)).rejects.toThrow("ADMIN_REVERIFY_REQUIRED");
    expect(await operator.action(api.auth.verifyAdmin, { code: adminCode() })).toBe(true);
    await operator.action(api.billing.stopBusinessRenewal, stop);
    await operator.action(api.billing.stopBusinessRenewal, stop);
    expect(provider.mock.calls.filter(([input]) => String(input).endsWith("/subscription/disable"))).toHaveLength(1);
    expect(await seller.owner.query(api.billing.overview, { now: Date.now() })).toMatchObject({ cancelAtPeriodEnd: true, readOnly: false });
  });

  it("does not resubmit an uncertain refund and reconciles the original request without changing access", async () => {
    const harness = createHarness();
    const seller = await tenant(harness, "refund-owner");
    const other = await tenant(harness, "refund-other");
    const operator = await admin(harness);
    const reference = "px-refund-original";
    await harness.mutation(internal.billing.prepareCheckout, { ...monthly, ownerId: "google:refund-owner", reference });
    await harness.mutation(internal.billing.reconcileVerifiedPayment, { reference, amountKobo: regularAmount, currency: "NGN", paidAt: Date.now(), transactionId: "1234" });
    const [payment] = (await seller.owner.query(api.billingMoney.payments, { paginationOpts: page })).page;
    expect((await other.owner.query(api.billingMoney.payments, { paginationOpts: page })).page).toEqual([]);
    await expect(other.owner.query(api.billingMoney.payments, { paginationOpts: page, reference })).rejects.toThrow("ADMIN_FORBIDDEN");
    const requestKey = crypto.randomUUID();
    const refund = { paymentId: payment.id, amountKobo: 22_590, reason: "Partial goodwill refund", requestKey };
    await expect(other.owner.action(api.billingMoney.requestRefund, refund)).rejects.toThrow("ADMIN_FORBIDDEN");
    vi.mocked(fetch).mockRejectedValueOnce(new Error("RESPONSE_LOST"));
    expect(await operator.action(api.billingMoney.requestRefund, refund)).toBe(false);
    expect(await operator.action(api.billingMoney.requestRefund, refund)).toBe(false);
    await expect(operator.action(api.billingMoney.requestRefund, { ...refund, requestKey: crypto.randomUUID() })).rejects.toThrow("BILLING_REFUND_UNAVAILABLE");
    expect(fetch).toHaveBeenCalledTimes(1);
    const facts = { id: 4545, transaction: 1234, amount: refund.amountKobo, currency: "NGN", merchant_note: `Pipelixr refund ${requestKey}`, status: "processed", refunded_at: new Date().toISOString() };
    expect(await (await webhook(harness, "refund.processed", facts)).json()).toMatchObject({ processed: true });
    expect(await (await webhook(harness, "refund.pending", { ...facts, status: "pending" })).json()).toMatchObject({ processed: true });
    expect((await seller.owner.query(api.billingMoney.payments, { paginationOpts: page })).page[0]).toMatchObject({ refundedKobo: refund.amountKobo, inFlight: false, refunds: [{ status: "processed" }] });
    expect((await operator.query(api.admin.billing, { rangeDays: 7 })).summary).toMatchObject({ grossKobo: regularAmount, netKobo: regularAmount - refund.amountKobo });
    expect(await seller.owner.query(api.billing.overview, { now: Date.now() })).toMatchObject({ readOnly: false, status: "active" });
    const dispute = { id: 6123, transaction: { id: 1234, reference }, refund_amount: regularAmount, status: "open" };
    await webhook(harness, "charge.dispute.create", dispute);
    await webhook(harness, "charge.dispute.resolve", { ...dispute, status: "resolved" });
    await webhook(harness, "charge.dispute.remind", { ...dispute, status: "awaiting_merchant_feedback" });
    expect((await operator.query(api.billingMoney.disputes, { paginationOpts: page })).page).toEqual([expect.objectContaining({ status: "resolved", reference })]);
    await expect(operator.action(api.billingMoney.requestRefund, { ...refund, requestKey: crypto.randomUUID() })).rejects.toThrow("BILLING_DISPUTE_EXISTS");
  });
});
