import { describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { aiTenant, createHarness, drain, message, tenant, webhook, type Harness } from "./harness";

// The automatic engine is pinned off by the shared setup. This suite turns it
// on to exercise the zero-configuration path a production workspace gets.

async function processLatestEvent(harness: Harness) {
  const events = await harness.run((ctx) => ctx.db.query("inboundEvents").collect());
  const event = events.filter((entry) => entry.state === "pending").at(-1)!;
  const claimed = await harness.mutation(internal.ingestion.claimEvent, { eventId: event._id });
  await harness.mutation(internal.ingestion.applyEvent, { eventId: event._id, attempt: claimed!.attempts });
}

async function promoteLatest(harness: Harness) {
  const opportunities = await harness.run((ctx) => ctx.db.query("missedRevenueOpportunities").collect());
  const opportunity = opportunities.filter((entry) => entry.state === "pending").at(-1)!;
  vi.setSystemTime(opportunity.dueAt + 1);
  await harness.mutation(internal.readOnly.promoteOpportunity, { opportunityId: opportunity._id });
  return opportunity;
}

async function createAutomaticTask(harness: Harness, source: Awaited<ReturnType<typeof tenant>>, options: { id?: string; at?: number; chat?: string } = {}) {
  const chat = options.chat ?? "2348000000001@s.whatsapp.net";
  await harness.run((ctx) => ctx.db.patch(source.businessId, { responseWindowMinutes: 15 }));
  await webhook(harness, message(source, { id: options.id, at: options.at, chat }));
  await processLatestEvent(harness);
  await promoteLatest(harness);
  const customer = await harness.run((ctx) => ctx.db.query("customers").withIndex("by_business_phone", (builder) => builder.eq("businessId", source.businessId).eq("phone", chat)).unique());
  const task = await harness.run((ctx) => ctx.db.query("followUpTasks").withIndex("by_customer_status", (builder) => builder.eq("customerId", customer!._id).eq("status", "pending")).first());
  return task!;
}

function enableProviderSend() {
  vi.stubEnv("FOUNDATION_PROVIDER_ENABLED", "true");
  vi.stubEnv("EVOLUTION_GO_URL", "https://provider.example.test");
  vi.stubEnv("EVOLUTION_GO_API_KEY", "synthetic-provider-key");
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input)).pathname;
    if (path === "/message/presence") return Response.json({ message: "success" });
    if (path === "/send/text") return Response.json({ messageId: "synthetic-follow-up-id" });
    throw new Error(`UNEXPECTED_PROVIDER_CALL ${path}`);
  }));
}

describe("automatic follow-ups", () => {
  it("sends a zero-configuration follow-up without a business prompt or auto-reply opt-in", async () => {
    vi.stubEnv("FOLLOW_UPS_AUTOMATIC_ENABLED", "true");
    enableProviderSend();
    const harness = createHarness();
    // `aiTenant` only switches the assistant on. No prompt, template, or
    // auto-reply authorization is configured.
    const source = await aiTenant(harness);
    const task = await createAutomaticTask(harness, source);
    expect(task).toMatchObject({ autoState: "scheduled", aiState: "pending" });

    await drain(harness);
    vi.setSystemTime(task.availableAt! + 1);
    await harness.mutation(internal.followUps.prepareAutomaticDispatch, { taskId: task._id });

    const finished = await harness.run((ctx) => ctx.db.get(task._id));
    expect(finished).toMatchObject({ status: "done", autoState: "sent" });
    expect(finished?.autoSentAt).toBeTypeOf("number");
    const dispatches = await harness.run((ctx) => ctx.db.query("assistantDispatches").collect());
    expect(dispatches).toEqual([expect.objectContaining({ kind: "follow_up", state: "accepted", followUpTaskId: task._id })]);
    expect(vi.mocked(fetch).mock.calls.map(([input]) => new URL(String(input)).pathname)).toContain("/send/text");
    const outbound = (await harness.run((ctx) => ctx.db.query("interactions").collect())).find((entry) => entry.role === "owner");
    expect(outbound?.content).toBe(dispatches[0].content);
    const activity = await harness.run((ctx) => ctx.db.query("aiActivityLog").collect());
    expect(activity).toEqual([expect.objectContaining({ type: "smart_reply", summary: expect.stringContaining("automatic follow-up") })]);
  });

  it("defers outside working hours instead of sending or cancelling", async () => {
    vi.stubEnv("FOLLOW_UPS_AUTOMATIC_ENABLED", "true");
    enableProviderSend();
    const harness = createHarness();
    const source = await aiTenant(harness);
    const task = await createAutomaticTask(harness, source);
    // Africa/Lagos is UTC+1, so 12:00Z is 13:00 local. A 09:00-10:00 window is
    // closed now and reopens tomorrow at 08:00Z.
    await harness.run((ctx) => ctx.db.patch(source.businessId, { followUpWorkHoursEnabled: true, followUpWorkHoursStart: 9 * 60, followUpWorkHoursEnd: 10 * 60, followUpQuietHoursEnabled: false }));

    const original = await harness.run((ctx) => ctx.db.get(task._id));
    vi.setSystemTime(original!.availableAt!);
    const result = await harness.mutation(internal.followUps.prepareAutomaticDispatch, { taskId: task._id });

    expect(result).toEqual({ dispatchId: null, deferred: true });
    const deferred = await harness.run((ctx) => ctx.db.get(task._id));
    expect(deferred).toMatchObject({ status: "pending", autoState: "scheduled" });
    expect(deferred?.autoScheduledAt).toBeGreaterThan(Date.now());
    expect(await harness.run((ctx) => ctx.db.query("assistantDispatches").collect())).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("cancels the follow-up once either party has answered", async () => {
    vi.stubEnv("FOLLOW_UPS_AUTOMATIC_ENABLED", "true");
    const harness = createHarness();
    const source = await aiTenant(harness);
    const task = await createAutomaticTask(harness, source);
    const conversation = await harness.run((ctx) => ctx.db.get(task.conversationId!));
    await harness.run((ctx) => ctx.db.patch(conversation!._id, { revision: conversation!.revision + 1, lastEventAt: Date.now() + 1_000 }));
    vi.setSystemTime(task.availableAt!);

    const result = await harness.mutation(internal.followUps.prepareAutomaticDispatch, { taskId: task._id });

    expect(result).toEqual({ dispatchId: null, deferred: false });
    expect(await harness.run((ctx) => ctx.db.get(task._id))).toMatchObject({ status: "cancelled", autoState: "suppressed", cancellationReason: "CONVERSATION_UPDATED" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("stops sending when billing or customer consent no longer allows it", async () => {
    vi.stubEnv("FOLLOW_UPS_AUTOMATIC_ENABLED", "true");
    const harness = createHarness();
    const source = await aiTenant(harness);
    const first = await createAutomaticTask(harness, source);
    await harness.run(async (ctx) => {
      const subscription = await ctx.db.query("businessSubscriptions").withIndex("by_business", (builder) => builder.eq("businessId", source.businessId)).unique();
      await ctx.db.patch(subscription!._id, { status: "expired", trialEndsAt: Date.now() - 1, currentPeriodEnd: Date.now() - 1 });
    });
    vi.setSystemTime(first.availableAt!);
    await harness.mutation(internal.followUps.prepareAutomaticDispatch, { taskId: first._id });
    expect(await harness.run((ctx) => ctx.db.get(first._id))).toMatchObject({ status: "cancelled", autoSkippedReason: "BILLING_PAUSED" });

    // Restore paid access so consent is the only reason left to stop the send.
    await harness.run(async (ctx) => {
      const subscription = await ctx.db.query("businessSubscriptions").withIndex("by_business", (builder) => builder.eq("businessId", source.businessId)).unique();
      await ctx.db.patch(subscription!._id, { status: "trialing", trialEndsAt: Date.now() + 86_400_000, currentPeriodEnd: Date.now() + 86_400_000 });
    });
    const other = await createAutomaticTask(harness, source, { id: "consent-check", at: Date.now() + 60_000, chat: "2348000000002@s.whatsapp.net" });
    await harness.run((ctx) => ctx.db.patch(other.customerId, { communicationState: "opted_out" }));
    vi.setSystemTime(other.availableAt!);
    await harness.mutation(internal.followUps.prepareAutomaticDispatch, { taskId: other._id });
    expect(await harness.run((ctx) => ctx.db.get(other._id))).toMatchObject({ status: "cancelled", autoSkippedReason: "CONSENT_MISSING" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("reserves at most one dispatch per task even when the entry point runs twice", async () => {
    vi.stubEnv("FOLLOW_UPS_AUTOMATIC_ENABLED", "true");
    const harness = createHarness();
    const source = await aiTenant(harness);
    const task = await createAutomaticTask(harness, source);
    vi.setSystemTime(task.availableAt!);

    const first = await harness.mutation(internal.followUps.prepareAutomaticDispatch, { taskId: task._id });
    const second = await harness.mutation(internal.followUps.prepareAutomaticDispatch, { taskId: task._id });

    expect(first?.dispatchId).toBeTruthy();
    expect(second).toBeNull();
    expect(await harness.run((ctx) => ctx.db.query("assistantDispatches").collect())).toHaveLength(1);
    expect(await harness.run((ctx) => ctx.db.get(task._id))).toMatchObject({ autoState: "dispatching" });
  });

  it("replaces an unsafe draft with neutral wording and records the guardrail", async () => {
    vi.stubEnv("FOLLOW_UPS_AUTOMATIC_ENABLED", "true");
    enableProviderSend();
    const harness = createHarness();
    const source = await aiTenant(harness);
    const task = await createAutomaticTask(harness, source);
    // Simulate a provider draft that slipped past validation upstream.
    await harness.run((ctx) => ctx.db.patch(task._id, { draftText: "Hi Ada, it is available for 25,000 naira, come and get it", draftSource: "ai", aiState: "applied" }));

    await drain(harness);
    vi.setSystemTime(task.availableAt! + 1);
    await harness.mutation(internal.followUps.prepareAutomaticDispatch, { taskId: task._id });

    const dispatch = (await harness.run((ctx) => ctx.db.query("assistantDispatches").collect()))[0];
    expect(dispatch.content).not.toMatch(/25,000|naira|available/i);
    const finished = await harness.run((ctx) => ctx.db.get(task._id));
    expect(finished).toMatchObject({ status: "done", aiState: "fallback" });
    expect(finished?.guardrailCode).toMatch(/COMMERCIAL_CLAIM|PRICE_CLAIM_NOT_ALLOWED/);
    expect(finished?.draftText).toBe(dispatch.content);
  });

  it("enqueues stalled-inquiry and awaiting-payment nudges into the same pipeline", async () => {
    vi.stubEnv("FOLLOW_UPS_AUTOMATIC_ENABLED", "true");
    const harness = createHarness();
    const source = await aiTenant(harness);
    await source.owner.mutation(api.sellerActions.createOrder, { businessId: source.businessId, customerId: await createCustomer(harness, source), totalAmount: 25_000, status: "awaiting_payment", idempotencyKey: "order:automatic-follow-up" });

    const tasks = await harness.run((ctx) => ctx.db.query("followUpTasks").collect());
    expect(tasks).toEqual([expect.objectContaining({ reason: "awaiting_payment", autoState: "scheduled", aiState: "pending" })]);
    expect(tasks[0].autoScheduledAt).toBe(tasks[0].availableAt);
  });

  it("leaves tasks suggest-first when the owner pauses automatic follow-ups", async () => {
    vi.stubEnv("FOLLOW_UPS_AUTOMATIC_ENABLED", "true");
    const harness = createHarness();
    const source = await aiTenant(harness);
    await source.owner.mutation(api.followUps.updateSettings, { businessId: source.businessId, template: "Hi {name}, just checking in about your enquiry.", cooldownMinutes: 1440, dailyCap: 20, workHoursEnabled: true, workHoursStart: 540, workHoursEnd: 1260, quietHoursEnabled: true, quietHoursStart: 1260, quietHoursEnd: 480, aiEnabled: false, automaticEnabled: false });

    const task = await createAutomaticTask(harness, source);

    expect(task.autoState).toBe("none");
    expect(await harness.run((ctx) => ctx.db.query("assistantDispatches").collect())).toEqual([]);
  });
});

async function createCustomer(harness: Harness, source: Awaited<ReturnType<typeof tenant>>) {
  await webhook(harness, message(source, { id: "order-customer" }));
  await processLatestEvent(harness);
  const [customer] = await harness.run((ctx) => ctx.db.query("customers").collect());
  return customer._id;
}
