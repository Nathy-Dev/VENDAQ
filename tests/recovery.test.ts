import { describe, expect, it, vi } from "vitest";
import { createThread } from "@convex-dev/agent";
import { register as registerAgent } from "@convex-dev/agent/test";
import { api, components, internal } from "../convex/_generated/api";
import { identityDigest } from "../convex/lib/crypto";
import { createHarness, drain, message, registeredGoogle, tenant, webhook } from "./harness";

describe("durable recovery and privacy", () => {
  it("uses bounded backoff, exposes a dead letter, and replays once without duplicate effects", async () => {
    const harness = createHarness();
    const source = await tenant(harness);
    await webhook(harness, message(source));
    const [event] = await harness.run((ctx) => ctx.db.query("inboundEvents").collect());
    for (let attempt = 1; attempt <= 5; attempt++) {
      const claimed = await harness.mutation(internal.ingestion.claimEvent, { eventId: event._id });
      expect(claimed?.attempts).toBe(attempt);
      await harness.mutation(internal.ingestion.failEvent, { eventId: event._id, attempt, jitterMs: 100 });
      const failed = await harness.run((ctx) => ctx.db.get(event._id));
      expect(failed?.state).toBe(attempt < 5 ? "pending" : "dead_letter");
      if (attempt < 5) {
        expect(failed!.dueAt - Date.now()).toBe(2000 * 2 ** (attempt - 1) + 100);
        vi.setSystemTime(failed!.dueAt);
      }
    }
    expect(await source.owner.query(api.foundation.failures, { businessId: source.businessId })).toHaveLength(1);
    const other = await tenant(harness, "other");
    await expect(other.owner.mutation(api.foundation.retryEvent, { businessId: other.businessId, eventId: event._id })).rejects.toThrow("NOT_FOUND");
    await source.owner.mutation(api.foundation.retryEvent, { businessId: source.businessId, eventId: event._id });
    await drain(harness);
    expect(await harness.run((ctx) => ctx.db.query("interactions").collect())).toHaveLength(1);
    expect(await source.owner.query(api.foundation.failures, { businessId: source.businessId })).toHaveLength(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("recovers abandoned claims and rejects stale attempt completions", async () => {
    const harness = createHarness();
    const source = await tenant(harness);
    await webhook(harness, message(source));
    const [event] = await harness.run((ctx) => ctx.db.query("inboundEvents").collect());
    await harness.mutation(internal.ingestion.claimEvent, { eventId: event._id });
    vi.setSystemTime(Date.now() + 60001);
    await harness.mutation(internal.maintenance.sweep, {});
    const next = await harness.mutation(internal.ingestion.claimEvent, { eventId: event._id });
    expect(next?.attempts).toBe(2);
    await harness.mutation(internal.ingestion.applyEvent, { eventId: event._id, attempt: 1 });
    expect(await harness.run((ctx) => ctx.db.query("interactions").collect())).toHaveLength(0);
    await harness.mutation(internal.ingestion.applyEvent, { eventId: event._id, attempt: 2 });
    expect(await harness.run((ctx) => ctx.db.query("interactions").collect())).toHaveLength(1);
    await drain(harness);
  });

  it("deletes in batches, clears queued personal content, and prevents re-import", async () => {
    vi.stubEnv("FOUNDATION_BATCH_SIZE", "2");
    const harness = createHarness();
    const source = await tenant(harness);
    const other = await tenant(harness, "other");
    for (let index = 0; index < 5; index++) await webhook(harness, message(source, { id: `message-${index}` }));
    await webhook(harness, message(other));
    await drain(harness);
    const [contact] = await source.owner.query(api.foundation.customers, { businessId: source.businessId });
    await webhook(harness, message(source, { id: "still-queued" }));
    const jobId = await source.owner.mutation(api.foundation.deleteCustomer, { businessId: source.businessId, customerId: contact.customerId });
    expect(await source.owner.query(api.foundation.customers, { businessId: source.businessId })).toHaveLength(0);
    await expect(source.owner.query(api.foundation.messages, { businessId: source.businessId, customerId: contact.customerId })).rejects.toThrow("NOT_FOUND");
    await drain(harness);
    expect((await harness.run((ctx) => ctx.db.get(jobId)))?.state).toBe("done");
    const events = await harness.run((ctx) => ctx.db.query("inboundEvents").collect());
    expect(events.filter((event) => event.businessId === source.businessId).every((event) => event.payload === undefined)).toBe(true);
    await webhook(harness, message(source, { id: "after-deletion" }));
    await drain(harness);
    expect(await harness.run((ctx) => ctx.db.query("interactions").collect())).toHaveLength(1);
    expect(await source.owner.query(api.foundation.customers, { businessId: source.businessId })).toHaveLength(0);
    expect(await other.owner.query(api.foundation.customers, { businessId: other.businessId })).toHaveLength(1);
    expect(await source.owner.mutation(api.foundation.deleteCustomer, { businessId: source.businessId, customerId: contact.customerId })).toBe(jobId);
  });

  it("deletes linked profiles and blocks directory or webhook reimport in a read-only workspace", async () => {
    const harness = createHarness();
    const source = await tenant(harness, "linked-erasure");
    const phone = "2348000000123@s.whatsapp.net";
    const lid = "99912@lid";
    const laterAlias = "99913@lid";
    await webhook(harness, message(source, { id: "phone-history", chat: phone }));
    await webhook(harness, message(source, { id: "lid-history", chat: lid }));
    await drain(harness);
    expect(await harness.run((ctx) => ctx.db.query("customers").collect())).toHaveLength(2);
    const mapping = { businessId: source.businessId, contacts: [{ jid: phone, name: "Saved private name" }], groups: [], mappings: [{ canonicalJid: phone, canonicalIdentityKey: await identityDigest(source.businessId, phone), aliases: [lid] }] };
    await harness.mutation(internal.directorySync.apply, mapping);
    const contacts = await source.owner.query(api.foundation.customers, { businessId: source.businessId });
    expect(contacts.find((record) => record.identity === phone)?.name).toBe("Saved private name");
    const linkedProfile = await harness.run(async (ctx) => {
      const canonical = await ctx.db.query("contactAliases").withIndex("by_business_jid", (index) => index.eq("businessId", source.businessId).eq("jid", phone)).unique();
      await ctx.db.delete(canonical!._id);
      return await ctx.db.query("customers").withIndex("by_business_phone", (index) => index.eq("businessId", source.businessId).eq("phone", lid)).unique();
    });
    await harness.run(async (ctx) => {
      const subscription = await ctx.db.query("businessSubscriptions").withIndex("by_business", (index) => index.eq("businessId", source.businessId)).unique();
      await ctx.db.patch(subscription!._id, { status: "expired", currentPeriodEnd: Date.now() - 1 });
    });
    const jobId = await source.owner.mutation(api.foundation.deleteCustomer, { businessId: source.businessId, customerId: linkedProfile!._id });
    expect(await source.owner.query(api.foundation.customers, { businessId: source.businessId })).toEqual([]);
    await drain(harness);
    expect(await harness.run((ctx) => ctx.db.get(jobId))).toMatchObject({ state: "done" });
    expect(await harness.run((ctx) => ctx.db.query("interactions").collect())).toEqual([]);
    await harness.mutation(internal.directorySync.apply, mapping);
    await webhook(harness, message(source, { id: "new-alias", chat: laterAlias, info: { SenderAlt: phone } }));
    await webhook(harness, message(source, { id: "alias-alone", chat: laterAlias }));
    await webhook(harness, message(source, { id: "lid-alone", chat: lid }));
    await drain(harness);
    expect(await source.owner.query(api.foundation.customers, { businessId: source.businessId })).toEqual([]);
    expect(await harness.run((ctx) => ctx.db.query("interactions").collect())).toEqual([]);
    expect(await harness.run((ctx) => ctx.db.query("contactAliases").collect())).toEqual([]);
  });

  it("ages out content and profiles without recreating old messages on replay", async () => {
    const harness = createHarness();
    registerAgent(harness);
    const source = await tenant(harness);
    await harness.run((ctx) => ctx.db.patch(source.businessId, { messageRetentionDays: 1 }));
    const body = message(source);
    await webhook(harness, body);
    await drain(harness);
    const threadId = await harness.run(async (ctx) => {
      const conversation = await ctx.db.query("conversations").first();
      const threadId = await createThread(ctx, components.agent, { userId: source.businessId, title: "Synthetic Buyer WhatsApp conversation" });
      await ctx.db.patch(conversation!._id, { agentThreadId: threadId });
      return threadId;
    });
    const thread = () => harness.query(components.agent.threads.getThread, { threadId });
    expect(await harness.mutation(internal.migrations.scrubOldSecurityData, { scope: "conversations", dryRun: true })).toMatchObject({ affected: 1 });
    expect(await thread()).toMatchObject({ title: "Synthetic Buyer WhatsApp conversation" });
    expect(await harness.mutation(internal.migrations.scrubOldSecurityData, { scope: "conversations", dryRun: false })).toMatchObject({ affected: 1 });
    expect(await thread()).toMatchObject({ title: "WhatsApp conversation" });
    vi.setSystemTime(Date.now() + 8 * 86400000);
    // Retention is applied by the deterministic maintenance sweep rather than
    // clock reads inside reactive queries.
    const renewed = await registeredGoogle(harness, "seller-one");
    expect(await renewed.query(api.foundation.customers, { businessId: source.businessId })).toHaveLength(1);
    await harness.mutation(internal.maintenance.sweep, {});
    expect(await harness.run((ctx) => ctx.db.query("interactions").collect())).toHaveLength(0);
    expect(await harness.run((ctx) => ctx.db.query("customers").collect())).toHaveLength(0);
    expect(await harness.run((ctx) => ctx.db.query("inboundEvents").collect())).toHaveLength(0);
    await drain(harness);
    expect(await thread()).toBeNull();
    await webhook(harness, body);
    await drain(harness);
    expect(await harness.run((ctx) => ctx.db.query("interactions").collect())).toHaveLength(0);
  });

  it("exhausts failed deletion jobs visibly instead of retrying forever", async () => {
    const harness = createHarness();
    const source = await tenant(harness);
    await webhook(harness, message(source));
    await drain(harness);
    const [contact] = await source.owner.query(api.foundation.customers, { businessId: source.businessId });
    const jobId = await source.owner.mutation(api.foundation.deleteCustomer, { businessId: source.businessId, customerId: contact.customerId });
    await harness.run(async (ctx) => {
      const job = await ctx.db.get(jobId);
      await ctx.scheduler.cancel(job!.scheduledId!);
      await ctx.db.patch(jobId, { attempts: 5 });
    });
    await harness.mutation(internal.maintenance.sweep, {});
    expect((await source.owner.query(api.foundation.privacyJobs, { businessId: source.businessId }))[0].state).toBe("dead_letter");
    await source.owner.mutation(api.foundation.retryDeletion, { businessId: source.businessId, jobId });
    await drain(harness);
    expect((await harness.run((ctx) => ctx.db.get(jobId)))?.state).toBe("done");
  });

  it("marks legacy appointment notices and repairs derived seller activity idempotently", async () => {
    const harness = createHarness();
    const source = await tenant(harness, "appointment-migration");
    const now = Date.now();
    const seeded = await harness.run(async (ctx) => {
      const phone = "2348000000999@s.whatsapp.net";
      const customerId = await ctx.db.insert("customers", {
        businessId: source.businessId,
        phone,
        identityKey: phone,
        name: "Legacy Booking Buyer",
        totalValue: 0,
        lastInteraction: now - 8000,
        lastOutboundAt: now - 8000,
        lastInboundAt: now - 9000,
        isGroup: false,
        tags: [],
      });
      const conversationId = await ctx.db.insert("conversations", {
        businessId: source.businessId,
        customerId,
        identityKey: phone,
        revision: 1,
        lastEventAt: now - 8000,
        lastInboundAt: now - 9000,
        lastOwnerAt: now - 8000,
        messageCount: 4,
      });
      const serviceId = await ctx.db.insert("bookingServices", {
        businessId: source.businessId,
        name: "Haircut",
        durationMinutes: 30,
        bufferMinutes: 0,
        locationType: "in_person",
        requiresApproval: false,
        isActive: true,
        sortOrder: 0,
        createdAt: now - 20_000,
        updatedAt: now - 20_000,
      });
      const genuineOwner = await ctx.db.insert("interactions", {
        businessId: source.businessId,
        customerId,
        conversationId,
        sessionId: source.sessionId,
        role: "owner",
        content: "Hi, how can I help?",
        timestamp: now - 10_000,
        whatsappMessageId: "genuine-owner",
      });
      const trigger = await ctx.db.insert("interactions", {
        businessId: source.businessId,
        customerId,
        conversationId,
        sessionId: source.sessionId,
        role: "customer",
        content: "I'd like to book a haircut",
        timestamp: now - 9000,
        whatsappMessageId: "booking-trigger",
      });
      const appointmentId = await ctx.db.insert("appointments", {
        businessId: source.businessId,
        customerId,
        conversationId,
        serviceId,
        sourceInteractionId: trigger,
        customerName: "Legacy Booking Buyer",
        customerPhone: phone,
        startAt: now + 3_600_000,
        endAt: now + 3_600_000 + 30 * 60_000,
        bufferMinutes: 0,
        timezone: "Africa/Lagos",
        state: "confirmed",
        source: "assistant",
        createdBy: "assistant",
        googleSyncState: "skipped",
        createdAt: now - 8500,
        updatedAt: now - 8500,
      });
      const dispatchId = await ctx.db.insert("assistantDispatches", {
        businessId: source.businessId,
        interactionId: trigger,
        customerId,
        sessionId: source.sessionId,
        target: phone,
        isGroup: false,
        content: "Your Haircut is confirmed for tomorrow",
        kind: "assistant_reply",
        state: "accepted",
        attempts: 1,
        createdAt: now - 8100,
        updatedAt: now - 8100,
      });
      const derivedOwner = await ctx.db.insert("interactions", {
        businessId: source.businessId,
        customerId,
        conversationId,
        sessionId: source.sessionId,
        role: "owner",
        content: "Your Haircut is confirmed for tomorrow",
        timestamp: now - 8000,
        whatsappMessageId: `notice:${appointmentId}:legacy`,
        assistantDispatchId: dispatchId,
      });
      const labelId = await ctx.db.insert("messageLabels", {
        businessId: source.businessId,
        customerId,
        interactionId: derivedOwner,
        label: "buying_signal",
        labeledBy: "system",
        labeledAt: now - 8000,
      });
      const derivedActivityId = await ctx.db.insert("aiActivityLog", {
        businessId: source.businessId,
        type: "classification",
        interactionId: derivedOwner,
        summary: "Legacy derived notice classified",
        model: "synthetic",
        timestamp: now - 8000,
      });
      const derivedOutcomeId = await ctx.db.insert("conversationOutcomes", {
        businessId: source.businessId,
        customerId,
        conversationId,
        outcome: "qualified",
        decisiveInteractionId: derivedOwner,
        recordedBy: "system",
        occurredAt: now - 8000,
        createdAt: now - 8000,
      });
      const bookedOutcomeId = await ctx.db.insert("conversationOutcomes", {
        businessId: source.businessId,
        customerId,
        conversationId,
        outcome: "booked",
        decisiveInteractionId: trigger,
        recordedBy: "system",
        occurredAt: now - 8500,
        createdAt: now - 8500,
      });
      const derivedOpportunityId = await ctx.db.insert("missedRevenueOpportunities", {
        businessId: source.businessId,
        customerId,
        conversationId,
        interactionId: trigger,
        classifierVersion: "test",
        classifierConfidence: 0.9,
        ruleIds: ["price"],
        triggerAt: now - 9000,
        responseWindowMinutes: 5,
        dueAt: now + 60_000,
        state: "answered",
        answeredAt: now - 8000,
        expiresAt: now + 86_400_000,
      });
      const genuineOpportunityId = await ctx.db.insert("missedRevenueOpportunities", {
        businessId: source.businessId,
        customerId,
        conversationId,
        interactionId: genuineOwner,
        classifierVersion: "test",
        classifierConfidence: 0.9,
        ruleIds: ["price"],
        triggerAt: now - 11_000,
        responseWindowMinutes: 5,
        dueAt: now - 6000,
        state: "answered",
        answeredAt: now - 10_000,
        expiresAt: now + 86_400_000,
      });
      return { appointmentId, dispatchId, derivedOwner, genuineOwner, labelId, derivedActivityId, derivedOutcomeId, bookedOutcomeId, derivedOpportunityId, genuineOpportunityId, customerId, conversationId };
    });

    const dry = await harness.mutation(internal.migrations.appointmentDerivedV1, { dryRun: true });
    expect(dry).toMatchObject({ identified: 1, complete: true, dryRun: true });
    expect((await harness.run((ctx) => ctx.db.get(seeded.derivedOwner)))?.appointmentDerived).toBeUndefined();
    expect(await harness.run((ctx) => ctx.db.get(seeded.labelId))).not.toBeNull();
    expect(await harness.run((ctx) => ctx.db.query("foundationMigrations").withIndex("by_version", (builder) => builder.eq("version", 7)).unique())).toBeNull();

    const applied = await harness.mutation(internal.migrations.appointmentDerivedV1, { dryRun: false });
    expect(applied).toMatchObject({ identified: 1, complete: true, dryRun: false });
    expect(await harness.run((ctx) => ctx.db.get(seeded.derivedOwner))).toMatchObject({ appointmentDerived: true, appointmentId: seeded.appointmentId });
    expect((await harness.run((ctx) => ctx.db.get(seeded.dispatchId)))?.appointmentDerived).toBe(true);
    expect(await harness.run((ctx) => ctx.db.get(seeded.labelId))).toBeNull();
    expect(await harness.run((ctx) => ctx.db.get(seeded.derivedActivityId))).toBeNull();
    expect(await harness.run((ctx) => ctx.db.get(seeded.derivedOutcomeId))).toBeNull();
    expect(await harness.run((ctx) => ctx.db.get(seeded.bookedOutcomeId))).not.toBeNull();
    expect(await harness.run((ctx) => ctx.db.get(seeded.appointmentId))).toMatchObject({ state: "confirmed" });
    const resetOpportunity = await harness.run((ctx) => ctx.db.get(seeded.derivedOpportunityId));
    expect(resetOpportunity?.state).toBe("pending");
    expect(resetOpportunity?.answeredAt).toBeUndefined();
    expect(resetOpportunity?.scheduledId).toBeDefined();
    const genuineOpportunity = await harness.run((ctx) => ctx.db.get(seeded.genuineOpportunityId));
    expect(genuineOpportunity?.state).toBe("answered");
    expect(genuineOpportunity?.answeredAt).toBe(now - 10_000);
    expect((await harness.run((ctx) => ctx.db.get(seeded.customerId)))?.lastOutboundAt).toBe(now - 10_000);
    expect((await harness.run((ctx) => ctx.db.get(seeded.conversationId)))?.lastOwnerAt).toBe(now - 10_000);

    const repeated = await harness.mutation(internal.migrations.appointmentDerivedV1, { dryRun: false });
    expect(repeated).toMatchObject({ processed: 0, identified: 0, complete: true });
  });

  it("keeps legacy data in place and checkpoints dry-run/resumable migrations", async () => {
    vi.stubEnv("FOUNDATION_BATCH_SIZE", "1");
    const harness = createHarness();
    const legacyIds = await harness.run(async (ctx) => Promise.all(["old-a", "old-b"].map((ownerId) => ctx.db.insert("businesses", { name: ownerId, ownerId, whatsappStatus: "connected", onboardingStep: 4, connectionDetails: { token: "synthetic-old-secret" } }))));
    await harness.mutation(internal.migrations.foundationV1, { dryRun: true });
    expect((await harness.run((ctx) => ctx.db.get(legacyIds[0])))?.foundationVersion).toBeUndefined();
    const first = await harness.mutation(internal.migrations.foundationV1, { dryRun: false });
    expect(first.complete).toBe(false);
    await expect(harness.mutation(internal.migrations.foundationV1, { dryRun: false })).rejects.toThrow("MIGRATION_CURSOR_MISMATCH");
    await harness.mutation(internal.migrations.foundationV1, { dryRun: false, cursor: first.cursor! });
    const repeated = await harness.mutation(internal.migrations.foundationV1, { dryRun: false });
    expect(repeated.processed).toBe(0);
    const business = await harness.run((ctx) => ctx.db.get(legacyIds[0]));
    expect(business?.ownerId).toBe("old-a");
    expect(business?.connectionDetails.token).toBe("synthetic-old-secret");
    expect(business?.killSwitch).toBe(true);
    expect(business?.foundationVersion).toBe(0);
  });
});
