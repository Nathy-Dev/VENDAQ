import { describe, expect, it, vi } from "vitest";
import { api } from "../convex/_generated/api";
import { adminCode, createHarness, registeredGoogle, syntheticAdminSecret, tenant } from "./harness";

const report = { category: "billing", severity: "normal", summary: "Payment not reflected", details: "The checkout showed success but my plan has not updated." } as const;
const firstPage = { cursor: null, numItems: 1 };

describe("seller support", () => {
  it("lets a read-only seller follow a request through MFA-gated investigation and resolution", async () => {
    vi.stubEnv("ADMIN_USER_IDS", "google:operator");
    vi.stubEnv("ADMIN_TOTP_SECRETS", JSON.stringify({ "google:operator": syntheticAdminSecret }));
    const harness = createHarness();
    const seller = await tenant(harness, "seller");
    const other = await tenant(harness, "other");
    const operator = await registeredGoogle(harness, "operator");
    await harness.run(async (ctx) => {
      const subscription = await ctx.db.query("businessSubscriptions").withIndex("by_business", (index) => index.eq("businessId", seller.businessId)).unique();
      await ctx.db.patch(subscription!._id, { status: "expired", currentPeriodEnd: Date.now() - 1 });
    });
    expect(await seller.owner.query(api.foundation.workspace, {})).toMatchObject({ readOnly: true });
    const sellerArgs = { ...report, businessId: seller.businessId };
    const requestId = await seller.owner.mutation(api.productAnalytics.createSupportRequest, sellerArgs);
    await other.owner.mutation(api.productAnalytics.createSupportRequest, { ...report, businessId: other.businessId, summary: "Another workspace’s report" });
    const sellerQueue = { businessId: seller.businessId };
    const [created] = await seller.owner.query(api.productAnalytics.supportQueue, sellerQueue);
    expect(created).toMatchObject({ id: requestId, category: "billing", status: "open", sellerUpdate: null });
    const open = { status: "open", paginationOpts: firstPage } as const;
    const investigation = { requestId, expectedUpdatedAt: created.updatedAt, status: "investigating", sellerUpdate: "We’re checking the payment reference with our billing provider." } as const;

    await expect(other.owner.query(api.productAnalytics.supportQueue, sellerQueue)).rejects.toThrow("NOT_FOUND");
    await expect(other.owner.mutation(api.productAnalytics.createSupportRequest, sellerArgs)).rejects.toThrow("NOT_FOUND");
    await expect(harness.query(api.productAnalytics.supportQueue, sellerQueue)).rejects.toThrow("UNAUTHENTICATED");
    await expect(harness.mutation(api.productAnalytics.createSupportRequest, sellerArgs)).rejects.toThrow("UNAUTHENTICATED");
    for (const caller of [harness, seller.owner, operator]) {
      await expect(caller.query(api.admin.supportRequests, open)).rejects.toThrow("ADMIN_FORBIDDEN");
      await expect(caller.mutation(api.admin.updateSupportRequest, investigation)).rejects.toThrow("ADMIN_FORBIDDEN");
    }

    expect(await operator.action(api.auth.verifyAdmin, { code: adminCode() })).toBe(true);
    const pending = await operator.query(api.admin.supportRequests, open);
    expect(pending.page).toEqual([expect.objectContaining({ id: requestId, details: report.details })]);
    expect(pending.isDone).toBe(false);
    const second = await operator.query(api.admin.supportRequests, { ...open, paginationOpts: { ...firstPage, cursor: pending.continueCursor } });
    expect(second.page).toEqual([expect.objectContaining({ summary: "Another workspace’s report" })]);
    await expect(operator.query(api.admin.supportRequests, { ...open, paginationOpts: { ...firstPage, numItems: 26 } })).rejects.toThrow("INVALID_SUPPORT_PAGE_SIZE");
    await expect(operator.mutation(api.admin.updateSupportRequest, { ...investigation, sellerUpdate: "  too short  " })).rejects.toThrow("INVALID_SUPPORT_UPDATE");
    await operator.mutation(api.admin.updateSupportRequest, investigation);
    const [inProgress] = await seller.owner.query(api.productAnalytics.supportQueue, sellerQueue);
    expect(inProgress).toMatchObject({ id: requestId, status: "investigating", sellerUpdate: investigation.sellerUpdate });
    expect(inProgress).not.toHaveProperty("details");
    expect(inProgress).not.toHaveProperty("updatedBy");
    expect(inProgress.updatedAt).toBeGreaterThan(created.updatedAt);
    expect((await operator.query(api.admin.supportRequests, { ...open, status: "investigating" })).page).toEqual([expect.objectContaining({ id: requestId })]);
    await expect(operator.mutation(api.admin.updateSupportRequest, investigation)).rejects.toThrow("SUPPORT_REQUEST_CHANGED");

    const resolution = { ...investigation, status: "resolved", expectedUpdatedAt: inProgress.updatedAt, sellerUpdate: "The payment has been reconciled. Refresh your billing page to confirm access." } as const;
    await operator.mutation(api.admin.updateSupportRequest, resolution);
    const [resolved] = await seller.owner.query(api.productAnalytics.supportQueue, sellerQueue);
    expect(resolved).toMatchObject({ id: requestId, status: "resolved", sellerUpdate: resolution.sellerUpdate });
    expect((await operator.query(api.admin.supportRequests, { ...open, status: "resolved" })).page).toEqual([expect.objectContaining({ id: requestId })]);
    expect((await operator.query(api.admin.supportRequests, { ...open, status: "investigating" })).page).toEqual([]);
    expect(await other.owner.query(api.productAnalytics.supportQueue, { businessId: other.businessId })).toEqual([expect.objectContaining({ status: "open", sellerUpdate: null })]);
    await expect(operator.mutation(api.admin.updateSupportRequest, { ...investigation, expectedUpdatedAt: resolved.updatedAt })).rejects.toThrow("SUPPORT_REQUEST_CHANGED");
  });

  it("deduplicates concurrent retries and limits new reports per workspace", async () => {
    const harness = createHarness();
    const seller = await tenant(harness, "limited-seller");
    const other = await tenant(harness, "second-seller");
    const args = { ...report, businessId: seller.businessId };
    const create = (summary: string) => seller.owner.mutation(api.productAnalytics.createSupportRequest, { ...args, summary });
    const [first, duplicate] = await Promise.all([create(report.summary), create(` ${report.summary} `)]);
    expect(first).toBe(duplicate);
    for (const count of [2, 3, 4, 5]) await create(`Payment report ${count}`);
    await expect(create("Payment report 6")).rejects.toThrow("SUPPORT_REQUEST_LIMIT");
    await expect(create(report.summary)).resolves.toBe(first);
    expect(await seller.owner.query(api.productAnalytics.supportQueue, { businessId: seller.businessId })).toHaveLength(5);
    await expect(other.owner.mutation(api.productAnalytics.createSupportRequest, { ...report, businessId: other.businessId })).resolves.not.toBe(first);
    vi.setSystemTime(Date.now() + 60 * 60_000 + 100);
    await expect(create("Payment report 6")).resolves.toBeTruthy();
  });
});
