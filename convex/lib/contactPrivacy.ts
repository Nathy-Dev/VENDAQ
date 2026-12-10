import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { identityDigest } from "./crypto";
import { foundationPolicy } from "./policy";

export function suppressionFor(ctx: QueryCtx | MutationCtx, businessId: Id<"businesses">, identityKey: string) {
  return ctx.db.query("privacySuppressions").withIndex("by_business_identity", (index) => index.eq("businessId", businessId).eq("identityKey", identityKey)).unique();
}

export async function suppressIdentity(ctx: MutationCtx, businessId: Id<"businesses">, identityKey: string) {
  if (identityKey && !await suppressionFor(ctx, businessId, identityKey)) await ctx.db.insert("privacySuppressions", { businessId, identityKey, createdAt: Date.now() });
}

export async function directoryContactSuppressed(ctx: MutationCtx, businessId: Id<"businesses">, jids: string[], knownKeys: string[] = [], record = true) {
  const keys = [...new Set([...knownKeys, ...await Promise.all(jids.map((jid) => identityDigest(businessId, jid)))])];
  if (!(await Promise.all(keys.map((key) => suppressionFor(ctx, businessId, key)))).some(Boolean)) return false;
  if (record) for (const key of keys) await suppressIdentity(ctx, businessId, key);
  return true;
}

export async function queueCustomerErasure(ctx: MutationCtx, customer: Doc<"customers">, aliasCleanupJid?: string) {
  const existing = await ctx.db.query("deletionJobs").withIndex("by_customer", (index) => index.eq("customerId", customer._id)).unique();
  if (existing) return existing._id;
  const now = Date.now();
  const identityKey = customer.identityKey ?? await identityDigest(customer.businessId, customer.phone);
  await suppressIdentity(ctx, customer.businessId, identityKey);
  await ctx.db.replace(customer._id, { businessId: customer.businessId, identityKey, phone: "deleted", totalValue: 0, lastInteraction: now, deletedAt: now, tags: [] });
  const jobId = await ctx.db.insert("deletionJobs", { businessId: customer.businessId, customerId: customer._id, requestedAt: now, state: "pending", attempts: 1, dueAt: now, ...(aliasCleanupJid ? { aliasCleanupJid } : {}) });
  const scheduledId = await ctx.scheduler.runAfter(0, internal.maintenance.deleteCustomerBatch, { jobId });
  await ctx.db.patch(jobId, { scheduledId });
  return jobId;
}

export async function eraseContactAliases(ctx: MutationCtx, businessId: Id<"businesses">, canonicalJid: string, eraseLinkedProfiles: boolean, preservedCustomerId?: Id<"customers">) {
  const limit = foundationPolicy().batchSize;
  if (eraseLinkedProfiles) {
    await suppressIdentity(ctx, businessId, await identityDigest(businessId, canonicalJid));
    const canonical = await ctx.db.query("customers").withIndex("by_business_phone", (index) => index.eq("businessId", businessId).eq("phone", canonicalJid)).unique();
    if (canonical && canonical._id !== preservedCustomerId && canonical.deletedAt === undefined && !canonical.isGroup) await queueCustomerErasure(ctx, canonical);
  }
  const aliases = await ctx.db.query("contactAliases").withIndex("by_business_canonical", (index) => index.eq("businessId", businessId).eq("canonicalJid", canonicalJid)).take(limit);
  for (const alias of aliases) {
    if (eraseLinkedProfiles) {
      await suppressIdentity(ctx, businessId, await identityDigest(businessId, alias.jid));
      if (alias.canonicalIdentityKey) await suppressIdentity(ctx, businessId, alias.canonicalIdentityKey);
      const linked = await ctx.db.query("customers").withIndex("by_business_phone", (index) => index.eq("businessId", businessId).eq("phone", alias.jid)).unique();
      if (linked && linked._id !== preservedCustomerId && linked.deletedAt === undefined && !linked.isGroup) await queueCustomerErasure(ctx, linked);
    }
    await ctx.db.delete(alias._id);
  }
  return aliases.length === limit;
}
