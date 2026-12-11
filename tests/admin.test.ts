import { describe, expect, it, vi } from "vitest";
import { api } from "../convex/_generated/api";
import { adminCode, createHarness, registeredGoogle, syntheticAdminSecret, tenant } from "./harness";

describe("admin console authorization", () => {
  it("fails closed when no allowlist is configured", async () => {
    vi.stubEnv("ADMIN_USER_IDS", "");
    const harness = createHarness();
    const candidate = await registeredGoogle(harness, "operator");
    await expect(candidate.query(api.admin.overview, { rangeDays: 30 })).rejects.toThrow("ADMIN_FORBIDDEN");
  });

  it("allows only exact authenticated subjects", async () => {
    vi.stubEnv("ADMIN_USER_IDS", "google:operator, credentials:backup-admin");
    const harness = createHarness();
    const admin = await registeredGoogle(harness, "operator");
    const seller = await registeredGoogle(harness, "seller");

    expect(await admin.query(api.admin.access, {})).toMatchObject({ isAdmin: false, configured: true, needsMfa: true });
    expect(await seller.query(api.admin.access, {})).toMatchObject({ isAdmin: false, configured: true, needsMfa: false });
    await expect(admin.query(api.admin.overview, { rangeDays: 30 })).rejects.toThrow("ADMIN_FORBIDDEN");
    vi.stubEnv("ADMIN_TOTP_SECRETS", JSON.stringify({ "google:operator": syntheticAdminSecret }));
    expect(await seller.action(api.auth.verifyAdmin, { code: adminCode() })).toBe(false);
    expect(await admin.action(api.auth.verifyAdmin, { code: adminCode() })).toBe(true);
    expect(await admin.action(api.auth.verifyAdmin, { code: adminCode() })).toBe(false);
    await expect(seller.query(api.admin.businesses, {})).rejects.toThrow("ADMIN_FORBIDDEN");
    const overview = await admin.query(api.admin.overview, { rangeDays: 30 });
    expect(overview.businesses.total).toBe(0);
    expect(overview.subscriptions.mrrKobo).toBe(0);
    vi.stubEnv("ADMIN_TOTP_SECRETS", JSON.stringify({ "google:operator": "GBQTCYRSMMZWINDFGVTDMZZXNA4GSOLK" }));
    await expect(admin.query(api.admin.overview, { rangeDays: 30 })).rejects.toThrow("ADMIN_FORBIDDEN");
    vi.setSystemTime(Date.now() + 30_000);
    expect(await admin.action(api.auth.verifyAdmin, { code: adminCode(Date.now(), "0a1b2c3d4e5f6g7h8i9j") })).toBe(true);
    vi.setSystemTime(Date.now() + 8 * 60 * 60_000);
    expect(await admin.query(api.admin.access, {})).toMatchObject({ isAdmin: false, needsSignIn: true });
  });

  it("uses consistent charge dates for totals and charts and excludes cancelling revenue", async () => {
    vi.stubEnv("ADMIN_USER_IDS", "google:operator");
    vi.stubEnv("ADMIN_TOTP_SECRETS", JSON.stringify({ "google:operator": syntheticAdminSecret }));
    const harness = createHarness();
    const operator = await registeredGoogle(harness, "operator");
    expect(await operator.action(api.auth.verifyAdmin, { code: adminCode() })).toBe(true);
    const renewing = await tenant(harness, "annual-seller");
    const cancelling = await tenant(harness, "cancelling-seller");
    const now = Date.now();
    const charge = { businessId: renewing.businessId, provider: "paystack", amountKobo: 990_000, currency: "NGN", status: "success" } as const;
    await harness.run(async (ctx) => {
      const first = await ctx.db.query("businessSubscriptions").withIndex("by_business", (index) => index.eq("businessId", renewing.businessId)).unique();
      const second = await ctx.db.query("businessSubscriptions").withIndex("by_business", (index) => index.eq("businessId", cancelling.businessId)).unique();
      await ctx.db.patch(first!._id, { plan: "starter", status: "active", billingInterval: "annual", amountKobo: 9_900_000, currentPeriodEnd: now + 1_000_000 });
      await ctx.db.patch(second!._id, { plan: "starter", status: "cancel_at_period_end", cancelAtPeriodEnd: true, amountKobo: 990_000, currentPeriodEnd: now + 1_000_000 });
      await ctx.db.insert("billingPayments", { ...charge, reference: "px-newly-recorded", createdAt: now, paidAt: now - 9 * 86_400_000 });
      await ctx.db.insert("billingPayments", { ...charge, reference: "px-outside-calendar-range", createdAt: now - 7 * 86_400_000 + 3_600_000 });
    });
    const overview = await operator.query(api.admin.overview, { rangeDays: 7 });
    expect(overview.subscriptions.mrrKobo).toBe(825_000);
    expect(overview.revenue).toMatchObject({ grossKobo: charge.amountKobo, successfulPayments: 1 });
    expect(overview.revenueTrend).toHaveLength(7);
    expect(overview.revenueTrend.at(-1)).toMatchObject({ grossKobo: charge.amountKobo, payments: 1 });
    const billing = await operator.query(api.admin.billing, { rangeDays: 7 });
    expect(billing.dataComplete).toBe(true);
    expect(billing.summary).toMatchObject({ grossKobo: overview.revenue.grossKobo, mrrKobo: overview.subscriptions.mrrKobo });
    expect(billing.recentPayments).toEqual([expect.objectContaining({ businessName: "annual-seller" })]);
  });

  it("requires two recently verified operators and deletes only the confirmed tenant", async () => {
    vi.stubEnv("ADMIN_USER_IDS", "google:operator,google:approver,google:observer");
    vi.stubEnv("ADMIN_DELETE_USER_IDS", "google:operator,google:approver");
    const adminSecrets = { "google:operator": syntheticAdminSecret, "google:approver": "MFRGGZDFMZTWQ2LKGEZDGNBVGY3TQOJQ", "google:observer": "PJ4HS53WOV2HG4TRGAYTEMZUGU3DOOBZ" };
    const approverKey = "abcdefghij1234567890";
    vi.stubEnv("ADMIN_TOTP_SECRETS", JSON.stringify(adminSecrets));
    const harness = createHarness();
    const seller = await registeredGoogle(harness, "delete-me");
    const admin = await registeredGoogle(harness, "operator");
    const approver = await registeredGoogle(harness, "approver");
    const observer = await registeredGoogle(harness, "observer");
    const businessId = await seller.mutation(api.foundation.createBusiness, { name: "Delete Me Ltd" });
    await harness.run(async (ctx) => {
      const customerId = await ctx.db.insert("customers", { businessId, name: "Synthetic buyer", phone: "2348000000000", totalValue: 0, lastInteraction: Date.now(), tags: [] });
      await ctx.db.insert("orders", { businessId, customerId, items: [{ name: "Test", quantity: 1, price: 1000 }], totalAmount: 1000, status: "pending", createdAt: Date.now() });
    });

    const confirmation = { businessId, confirmation: "Delete Me Ltd" };
    expect(await admin.action(api.auth.verifyAdmin, { code: adminCode() })).toBe(true);
    expect(await approver.action(api.auth.verifyAdmin, { code: adminCode(Date.now(), approverKey) })).toBe(true);
    expect(await observer.action(api.auth.verifyAdmin, { code: adminCode(Date.now(), "zxywvutsrq0123456789") })).toBe(true);
    await expect(observer.mutation(api.admin.requestAccountDeletion, confirmation)).rejects.toThrow("ADMIN_FORBIDDEN");
    await expect(admin.mutation(api.admin.requestAccountDeletion, { businessId, confirmation: "wrong name" })).rejects.toThrow("DELETION_CONFIRMATION_MISMATCH");
    await admin.mutation(api.admin.requestAccountDeletion, confirmation);
    expect(await harness.run((ctx) => ctx.db.get(businessId))).toMatchObject({ foundationVersion: 1 });
    await expect(admin.action(api.admin.approveAccountDeletion, confirmation)).rejects.toThrow("ADMIN_SECOND_APPROVAL_REQUIRED");
    vi.setSystemTime(Date.now() + 5 * 60_000 + 1);
    await expect(approver.action(api.admin.approveAccountDeletion, confirmation)).rejects.toThrow("ADMIN_REVERIFY_REQUIRED");
    expect(await approver.action(api.auth.verifyAdmin, { code: adminCode(Date.now(), approverKey) })).toBe(true);
    vi.stubEnv("ADMIN_TOTP_SECRETS", JSON.stringify({ ...adminSecrets, "google:operator": "GBQTCYRSMMZWINDFGVTDMZZXNA4GSOLK" }));
    expect(await approver.query(api.admin.deletionApproval, { businessId })).toBeNull();
    await expect(approver.action(api.admin.approveAccountDeletion, confirmation)).rejects.toThrow("ADMIN_SECOND_APPROVAL_REQUIRED");
    expect(await admin.action(api.auth.verifyAdmin, { code: adminCode(Date.now(), "0a1b2c3d4e5f6g7h8i9j") })).toBe(true);
    await admin.mutation(api.admin.requestAccountDeletion, confirmation);
    const jobId = await approver.action(api.admin.approveAccountDeletion, confirmation);
    expect(await harness.run((ctx) => ctx.db.get(jobId))).toMatchObject({ requestedBy: "google:operator", approvedBy: "google:approver" });
    expect(await harness.run((ctx) => ctx.db.get(businessId))).toMatchObject({ foundationVersion: 0, killSwitch: true, aiEnabled: false });

    for (let batch = 0; batch < 100; batch++) {
      await vi.advanceTimersByTimeAsync(100);
      await harness.finishInProgressScheduledFunctions();
      if ((await harness.run((ctx) => ctx.db.get(jobId)))?.state === "done") break;
    }
    expect(await harness.run((ctx) => ctx.db.get(businessId))).toBeNull();
    expect(await harness.run((ctx) => ctx.db.query("users").withIndex("by_google_subject_and_email", (index) => index.eq("googleSubject", "google:delete-me")).unique())).toBeNull();
    await expect(seller.mutation(api.foundation.createBusiness, { name: "Recreated workspace" })).rejects.toThrow("UNAUTHENTICATED");
    expect(await harness.run((ctx) => ctx.db.query("customers").withIndex("by_business", (query) => query.eq("businessId", businessId)).take(1))).toHaveLength(0);
    expect(await harness.run((ctx) => ctx.db.query("orders").withIndex("by_business", (query) => query.eq("businessId", businessId)).take(1))).toHaveLength(0);
    expect(await admin.query(api.admin.deletionStatus, { businessId })).toMatchObject({ state: "done" });
  });
});
