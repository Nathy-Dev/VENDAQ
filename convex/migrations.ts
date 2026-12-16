import { ConvexError, v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { foundationPolicy } from "./lib/policy";
import { newTrial } from "./lib/billingSettings";
import { directoryContactSuppressed, eraseContactAliases } from "./lib/contactPrivacy";
import { components } from "./_generated/api";

export const foundationV1 = internalMutation({
  args: { dryRun: v.boolean(), cursor: v.optional(v.string()), scrubLegacyCredentials: v.optional(v.boolean()) },
  returns: v.object({ processed: v.number(), complete: v.boolean(), cursor: v.union(v.string(), v.null()), dryRun: v.boolean() }),
  handler: async (ctx, args) => {
    const progress = await ctx.db.query("foundationMigrations").withIndex("by_version", (builder) => builder.eq("version", 1)).unique();
    // Replayed pages cannot double-count or restart a completed migration.
    if (!args.dryRun && progress?.state === "done") return { processed: 0, complete: true, cursor: null, dryRun: false };
    if (!args.dryRun && progress && args.cursor !== progress.cursor) throw new ConvexError({ code: "MIGRATION_CURSOR_MISMATCH" });
    const page = await ctx.db.query("businesses").withIndex("by_owner").paginate({ cursor: args.cursor ?? null, numItems: foundationPolicy().batchSize });
    if (!args.dryRun) {
      for (const business of page.page) {
        if (business.foundationVersion === 1) continue;
        // Preserve existing development data by default. Credential erasure is a
        // separate explicit operator choice after export/revocation is verified.
        await ctx.db.patch(business._id, { foundationVersion: 0, killSwitch: true, aiEnabled: false, ...(args.scrubLegacyCredentials ? { connectionDetails: undefined, qrCode: undefined, pairingCode: undefined } : {}) });
      }
      const update = { version: 1, state: page.isDone ? "done" as const : "running" as const, processed: (progress?.processed ?? 0) + page.page.length, updatedAt: Date.now(), ...(page.isDone ? { cursor: undefined } : { cursor: page.continueCursor }) };
      if (progress) await ctx.db.patch(progress._id, update);
      else await ctx.db.insert("foundationMigrations", update);
    }
    return { processed: page.page.length, complete: page.isDone, cursor: page.isDone ? null : page.continueCursor, dryRun: args.dryRun };
  },
});

export const cancelLegacyTasks = internalMutation({
  args: { dryRun: v.boolean() }, returns: v.object({ count: v.number(), more: v.boolean() }),
  handler: async (ctx, args) => {
    const tasks = await ctx.db.query("followUpTasks").withIndex("by_status", (builder) => builder.eq("status", "pending")).take(foundationPolicy().batchSize);
    if (!args.dryRun) for (const task of tasks) {
      const scheduledId = task.scheduledFunctionId ? ctx.db.system.normalizeId("_scheduled_functions", task.scheduledFunctionId) : null;
      const scheduled = scheduledId ? await ctx.db.system.get(scheduledId) : null;
      if (scheduledId && scheduled?.state.kind === "pending") await ctx.scheduler.cancel(scheduledId);
      await ctx.db.patch(task._id, { status: "cancelled" });
    }
    return { count: tasks.length, more: tasks.length === foundationPolicy().batchSize };
  },
});

export const phase2ReadOnly = internalMutation({
  args: { dryRun: v.boolean() }, returns: v.object({ complete: v.boolean(), historicalInteractionsBackfilled: v.boolean() }),
  handler: async (ctx, args) => {
    const progress = await ctx.db.query("foundationMigrations").withIndex("by_version", (builder) => builder.eq("version", 2)).unique();
    if (!args.dryRun && !progress) await ctx.db.insert("foundationMigrations", { version: 2, state: "done", processed: 0, updatedAt: Date.now() });
    // Historical conversations are intentionally not classified into the live
    // report because that would create unaudited missed-opportunity claims.
    return { complete: true, historicalInteractionsBackfilled: false };
  },
});

export const phase3SuggestFirst = internalMutation({
  args: { dryRun: v.boolean() }, returns: v.object({ complete: v.boolean(), historicalTasksBackfilled: v.boolean() }),
  handler: async (ctx, args) => {
    const progress = await ctx.db.query("foundationMigrations").withIndex("by_version", (builder) => builder.eq("version", 3)).unique();
    if (!args.dryRun && !progress) await ctx.db.insert("foundationMigrations", { version: 3, state: "done", processed: 0, updatedAt: Date.now() });
    // Only opportunities promoted after this checkpoint create suggestions; old
    // evidence is not converted into unexpected seller actions.
    return { complete: true, historicalTasksBackfilled: false };
  },
});

export const billingV1 = internalMutation({
  args: { dryRun: v.boolean(), cursor: v.optional(v.string()) },
  returns: v.object({ processed: v.number(), created: v.number(), complete: v.boolean(), cursor: v.union(v.string(), v.null()) }),
  handler: async (ctx, args) => {
    const page = await ctx.db.query("businesses").withIndex("by_owner").paginate({ cursor: args.cursor ?? null, numItems: foundationPolicy().batchSize });
    let created = 0;
    if (!args.dryRun) {
      for (const business of page.page) {
        if (business.foundationVersion !== 1) continue;
        const existing = await ctx.db.query("businessSubscriptions").withIndex("by_business", (q) => q.eq("businessId", business._id)).unique();
        if (existing) continue;
        const now = Date.now();
        await ctx.db.insert("businessSubscriptions", { businessId: business._id, ...await newTrial(ctx, now) });
        created += 1;
      }
    }
    return { processed: page.page.length, created, complete: page.isDone, cursor: page.isDone ? null : page.continueCursor };
  },
});

function checkpoint(version: number, historicalBackfillKey: string) {
  return internalMutation({
    args: { dryRun: v.boolean() },
    returns: v.object({ complete: v.boolean(), historicalBackfill: v.boolean(), checkpoint: v.string() }),
    handler: async (ctx, args) => {
      const progress = await ctx.db.query("foundationMigrations").withIndex("by_version", (builder) => builder.eq("version", version)).unique();
      if (!args.dryRun && !progress) await ctx.db.insert("foundationMigrations", { version, state: "done", processed: 0, updatedAt: Date.now() });
      return { complete: true, historicalBackfill: false, checkpoint: historicalBackfillKey };
    },
  });
}

// Historical seller actions cannot be inferred safely from conversations.
export const phase4SellerActions = checkpoint(4, "seller_actions");
// Historical revenue is not attributed without contemporaneous action evidence.
export const phase5Measurement = checkpoint(5, "revenue_attribution");
// Existing Status observations remain opaque and create no customer records.
export const phase6Extensions = checkpoint(6, "status_and_risk");

export const scrubLegacyCredentials = internalMutation({
  args: { dryRun: v.boolean(), cursor: v.optional(v.string()) },
  returns: v.object({ scanned: v.number(), affected: v.number(), complete: v.boolean(), cursor: v.union(v.string(), v.null()) }),
  handler: async (ctx, { dryRun, cursor }) => {
    const page = await ctx.db.query("businesses").paginate({ cursor: cursor ?? null, numItems: 25 });
    let affected = 0;
    for (const business of page.page) {
      if (business.connectionDetails === undefined && business.qrCode === undefined && business.pairingCode === undefined) continue;
      affected++;
      if (!dryRun) await ctx.db.patch(business._id, { connectionDetails: undefined, qrCode: undefined, pairingCode: undefined });
    }
    return { scanned: page.page.length, affected, complete: page.isDone, cursor: page.isDone ? null : page.continueCursor };
  },
});

export const scrubOldSecurityData = internalMutation({
  args: { dryRun: v.boolean(), cursor: v.optional(v.string()), scope: v.union(v.literal("contactAliases"), v.literal("paymentProofs"), v.literal("customerMemories"), v.literal("conversations"), v.literal("accounts"), v.literal("sessions"), v.literal("verificationTokens")) },
  returns: v.object({ scanned: v.number(), affected: v.number(), complete: v.boolean(), cursor: v.union(v.string(), v.null()) }),
  handler: async (ctx, { dryRun, cursor, scope }) => {
    const options = { cursor: cursor ?? null, numItems: 25 };
    let affected = 0;
    if (scope === "accounts") {
      const page = await ctx.db.query(scope).paginate(options);
      for (const account of page.page) {
        if (account.access_token === undefined && account.refresh_token === undefined && account.id_token === undefined) continue;
        affected++;
        if (!dryRun) await ctx.db.patch(account._id, { access_token: undefined, refresh_token: undefined, id_token: undefined });
      }
      return { scanned: page.page.length, affected, complete: page.isDone, cursor: page.isDone ? null : page.continueCursor };
    }
    if (scope === "sessions" || scope === "verificationTokens") {
      const page = await ctx.db.query(scope).paginate(options);
      if (!dryRun) for (const record of page.page) await ctx.db.delete(record._id);
      return { scanned: page.page.length, affected: page.page.length, complete: page.isDone, cursor: page.isDone ? null : page.continueCursor };
    }
    if (scope === "contactAliases") {
      const page = await ctx.db.query("contactAliases").paginate(options);
      for (const alias of page.page) {
        if (!await ctx.db.get(alias._id)) continue;
        if (!await directoryContactSuppressed(ctx, alias.businessId, [alias.jid, alias.canonicalJid], alias.canonicalIdentityKey ? [alias.canonicalIdentityKey] : [], !dryRun)) continue;
        affected++;
        if (!dryRun) await eraseContactAliases(ctx, alias.businessId, alias.canonicalJid, true);
      }
      return { scanned: page.page.length, affected, complete: page.isDone, cursor: page.isDone ? null : page.continueCursor };
    }
    if (scope === "paymentProofs") {
      const page = await ctx.db.query("paymentProofs").paginate(options);
      for (const proof of page.page) {
        if (proof.verificationState !== "verified" || proof.verifiedPaymentKey) continue;
        affected++;
        if (dryRun) continue;
        await ctx.db.patch(proof._id, { verificationState: "unavailable", receiptState: "review_required", verifiedAt: undefined, verificationReason: "Older verification needs manual review.", updatedAt: Date.now() });
        const rescue = await ctx.db.query("ownerRescueRequests").withIndex("by_interaction", (index) => index.eq("interactionId", proof.interactionId)).first();
        if (rescue?.reason === "payment_review" && rescue.state === "answered" && rescue.ownerAnswer === "Payment independently verified.") await ctx.db.patch(rescue._id, { state: rescue.expiresAt > Date.now() ? "open" : "expired", ownerAnswer: undefined, answeredAt: undefined, updatedAt: Date.now() });
      }
      return { scanned: page.page.length, affected, complete: page.isDone, cursor: page.isDone ? null : page.continueCursor };
    }
    if (scope === "customerMemories") {
      const page = await ctx.db.query("customerMemories").paginate(options);
      for (const memory of page.page) {
        if (memory.state === "verified" && memory.approvedValue !== memory.value) {
          affected++;
          if (!dryRun) await ctx.db.patch(memory._id, { state: "observed", verifiedAt: undefined, approvedValue: undefined, updatedAt: Date.now() });
        } else if (memory.state === "forgotten" && (memory.value || memory.sourceInteractionId)) {
          affected++;
          if (!dryRun) await ctx.db.patch(memory._id, { value: "", sourceInteractionId: undefined, verifiedAt: undefined, approvedValue: undefined, confidence: 0, updatedAt: Date.now() });
        }
      }
      return { scanned: page.page.length, affected, complete: page.isDone, cursor: page.isDone ? null : page.continueCursor };
    }
    const page = await ctx.db.query("conversations").paginate(options);
    for (const conversation of page.page) {
      if (!conversation.agentThreadId) continue;
      const thread = await ctx.runQuery(components.agent.threads.getThread, { threadId: conversation.agentThreadId });
      if (!thread || thread.title === "WhatsApp conversation") continue;
      affected++;
      if (!dryRun) await ctx.runMutation(components.agent.threads.updateThread, { threadId: conversation.agentThreadId, patch: { title: "WhatsApp conversation" } });
    }
    return { scanned: page.page.length, affected, complete: page.isDone, cursor: page.isDone ? null : page.continueCursor };
  },
});

// The early `inventory` table was never wired to a screen. Copy any rows an
// operator still has into the structured catalogue, keeping prices in kobo and
// defaulting to owner-approved quoting. Legacy image URLs are not copied: the
// catalogue only accepts Cloudinary assets for this business.
export const catalogFromLegacyInventory = internalMutation({
  args: { dryRun: v.boolean(), cursor: v.optional(v.string()) },
  returns: v.object({ scanned: v.number(), imported: v.number(), complete: v.boolean(), cursor: v.union(v.string(), v.null()) }),
  handler: async (ctx, args) => {
    const page = await ctx.db.query("inventory").paginate({ cursor: args.cursor ?? null, numItems: 50 });
    let imported = 0;
    for (const row of page.page) {
      const items = await ctx.db.query("catalogItems").withIndex("by_business_sort", (builder) => builder.eq("businessId", row.businessId)).take(200);
      const name = row.name.replaceAll("\u0000", "").trim().slice(0, 120);
      if (!name || items.some((item) => item.name.trim().toLowerCase() === name.toLowerCase())) continue;
      imported++;
      if (args.dryRun) continue;
      const now = Date.now();
      const priceKobo = Number.isFinite(row.price) ? Math.max(0, Math.round(row.price * 100)) : undefined;
      const stockCount = Number.isFinite(row.stockCount) ? Math.max(0, Math.round(row.stockCount)) : undefined;
      await ctx.db.insert("catalogItems", {
        businessId: row.businessId,
        kind: "product",
        name,
        aliases: [],
        category: row.category?.replaceAll("\u0000", "").trim().slice(0, 60) || undefined,
        description: row.description?.replaceAll("\u0000", "").trim().slice(0, 600) || undefined,
        ...(priceKobo !== undefined ? { priceKobo } : {}),
        variants: [],
        availability: (stockCount ?? 0) > 0 ? "in_stock" : "out_of_stock",
        ...(stockCount !== undefined ? { stockCount } : {}),
        quoteMode: "owner_only",
        media: [],
        isActive: true,
        sortOrder: items.reduce((max, item) => Math.max(max, item.sortOrder), 0) + 1,
        createdAt: now,
        updatedAt: now,
      });
    }
    return { scanned: page.page.length, imported, complete: page.isDone, cursor: page.isDone ? null : page.continueCursor };
  },
});
