import { ConvexError, v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";
import { components, internal } from "./_generated/api";
import { adminFactorFingerprint, canDeleteAsAdmin, requireAdmin } from "./lib/adminAuthorization";
import { openCheckout, subscriptionMayRenew } from "./lib/billingAccess";
import { settleCoupon } from "./lib/billingSettings";

export const claimApproval = internalMutation({
  args: { businessId: v.id("businesses"), confirmation: v.string() },
  returns: v.object({ id: v.id("adminDeletionApprovals"), requestedBy: v.string(), claimUntil: v.number() }),
  handler: async (ctx, { businessId, confirmation }) => {
    const identity = await requireAdmin(ctx, true);
    const business = await ctx.db.get(businessId);
    const approval = await ctx.db.query("adminDeletionApprovals").withIndex("by_business", (index) => index.eq("businessId", businessId)).unique();
    const now = Date.now();
    if (!business || business.name !== confirmation || approval?.businessName !== confirmation) throw new ConvexError({ code: "DELETION_CONFIRMATION_MISMATCH" });
    const approverFingerprint = await adminFactorFingerprint(identity.subject);
    if (!approverFingerprint || approval.requestedBy === identity.subject || !canDeleteAsAdmin(approval.requestedBy) || !approval.requesterFingerprint || approval.requesterFingerprint !== await adminFactorFingerprint(approval.requestedBy) || approval.expiresAt <= now || (approval.claimUntil ?? 0) > now) throw new ConvexError({ code: "ADMIN_SECOND_APPROVAL_REQUIRED" });
    const claimUntil = now + 60_000;
    await ctx.db.patch(approval._id, { approvedBy: identity.subject, approverFingerprint, claimUntil });
    return { id: approval._id, requestedBy: approval.requestedBy, claimUntil };
  },
});

export const releaseApproval = internalMutation({
  args: { id: v.id("adminDeletionApprovals"), claimUntil: v.number() }, returns: v.null(),
  handler: async (ctx, { id, claimUntil }) => {
    const row = await ctx.db.get(id);
    if (row?.claimUntil === claimUntil) await ctx.db.patch(id, { approvedBy: undefined, approverFingerprint: undefined, claimUntil: undefined });
    return null;
  },
});

export const accountDeletionPreparation = internalQuery({
  args: { businessId: v.id("businesses"), ownerId: v.optional(v.string()) },
  returns: v.union(v.null(), v.object({
    businessId: v.id("businesses"), businessName: v.string(), ownerId: v.string(),
    openCheckout: v.boolean(), renewalPending: v.boolean(),
    cancellation: v.union(v.null(), v.object({ businessId: v.id("businesses"), subscriptionId: v.id("businessSubscriptions"), subscriptionCode: v.string(), emailTokenCiphertext: v.string() })),
  })),
  handler: async (ctx, args) => {
    const business = await ctx.db.get(args.businessId);
    if (!business || args.ownerId !== undefined && business.ownerId !== args.ownerId) return null;
    const [subscription, checkout] = await Promise.all([
      ctx.db.query("businessSubscriptions").withIndex("by_business", (builder) => builder.eq("businessId", business._id)).unique(),
      openCheckout(ctx, business._id, Date.now()),
    ]);
    const renewalPending = subscriptionMayRenew(subscription);
    return {
      businessId: business._id, businessName: business.name, ownerId: business.ownerId,
      openCheckout: Boolean(checkout), renewalPending,
      cancellation: renewalPending && subscription?.providerSubscriptionCode && subscription.providerEmailTokenCiphertext ? { businessId: business._id, subscriptionId: subscription._id, subscriptionCode: subscription.providerSubscriptionCode, emailTokenCiphertext: subscription.providerEmailTokenCiphertext } : null,
    };
  },
});

export const beginAccountDeletion = internalMutation({
  args: { businessId: v.id("businesses"), requestedBy: v.string(), approvalId: v.optional(v.id("adminDeletionApprovals")), approvalLease: v.optional(v.number()) },
  returns: v.id("adminAccountDeletionJobs"),
  handler: async (ctx, args) => {
    const business = await ctx.db.get(args.businessId);
    if (!business) throw new ConvexError({ code: "BUSINESS_NOT_FOUND" });
    const approval = args.approvalId ? await ctx.db.get(args.approvalId) : null;
    if (args.approvalId) {
      if (!approval?.approvedBy || approval.claimUntil === undefined || approval.claimUntil !== args.approvalLease || approval.claimUntil <= Date.now() || approval.businessId !== business._id || approval.businessName !== business.name || approval.requestedBy !== args.requestedBy || approval.approvedBy === args.requestedBy || !canDeleteAsAdmin(approval.requestedBy) || !canDeleteAsAdmin(approval.approvedBy)) throw new ConvexError({ code: "ADMIN_SECOND_APPROVAL_REQUIRED" });
      if (!approval.requesterFingerprint || !approval.approverFingerprint || approval.requesterFingerprint !== await adminFactorFingerprint(approval.requestedBy) || approval.approverFingerprint !== await adminFactorFingerprint(approval.approvedBy)) throw new ConvexError({ code: "ADMIN_SECOND_APPROVAL_REQUIRED" });
      await ctx.db.delete(approval._id);
    } else if (args.requestedBy !== business.ownerId) throw new ConvexError({ code: "NOT_FOUND" });
    const existing = await ctx.db.query("adminAccountDeletionJobs").withIndex("by_business", (builder) => builder.eq("businessId", business._id)).unique();
    if (existing && existing.state !== "dead_letter") return existing._id;
    const now = Date.now();
    const subscription = await ctx.db.query("businessSubscriptions").withIndex("by_business", (builder) => builder.eq("businessId", business._id)).unique();
    if (await openCheckout(ctx, business._id, now)) throw new ConvexError({ code: "BILLING_CHECKOUT_REVIEW_REQUIRED" });
    if (subscriptionMayRenew(subscription)) throw new ConvexError({ code: "BILLING_PROVIDER_SYNC_PENDING" });
    for (const status of ["submitting", "pending", "review"] as const) {
      if (await ctx.db.query("billingRefunds").withIndex("by_business_status", (index) => index.eq("businessId", business._id).eq("status", status)).first()) throw new ConvexError({ code: "BILLING_REFUND_REVIEW_REQUIRED" });
    }
    await ctx.db.patch(business._id, { foundationVersion: 0, killSwitch: true, aiEnabled: false, customerAutoReplyEnabled: false, groupAutoReplyEnabled: false, whatsappStatus: "disconnected" });
    const session = await ctx.db.query("whatsappSessions").withIndex("by_business", (builder) => builder.eq("businessId", business._id)).unique();
    if (session?.provider === "meta") {
      await ctx.db.patch(session._id, { state: "revoked", generation: session.generation + 1, tokenCiphertext: "", tokenHash: "", updatedAt: now, disconnectedAt: now, nextHealthAt: Number.MAX_SAFE_INTEGER });
    } else if (session && session.state !== "revoked") {
      const disconnectDueAt = Math.max(now, session.operationLeaseUntil ?? 0) + 1_000;
      await ctx.db.patch(session._id, { state: "revoked", updatedAt: now, qrCiphertext: undefined, qrExpiresAt: undefined, pairingCodeCiphertext: undefined, pairingCodeExpiresAt: undefined, disconnectAttempts: 0, disconnectDueAt });
      await ctx.scheduler.runAfter(Math.max(0, disconnectDueAt - now), internal.connections.disconnectRevoked, { sessionId: session._id, generation: session.generation });
    }
    const jobId = existing ? existing._id : await ctx.db.insert("adminAccountDeletionJobs", {
      businessId: business._id, businessName: business.name, ownerId: business.ownerId, requestedBy: args.requestedBy,
      ...(approval?.approvedBy ? { approvedBy: approval.approvedBy } : {}),
      requestedAt: now, state: "pending", phase: 0, deletedRecords: 0, updatedAt: now,
    });
    if (existing) await ctx.db.patch(existing._id, { state: "pending", phase: 0, deletedRecords: 0, updatedAt: now, completedAt: undefined, errorCode: undefined, requestedBy: args.requestedBy, approvedBy: approval?.approvedBy, requestedAt: now });
    if (subscription) await ctx.db.patch(subscription._id, { status: "cancelled", cancelAtPeriodEnd: true, cancelledAt: now, updatedAt: now });
    const scheduledId = await ctx.scheduler.runAfter(1_500, internal.adminDeletion.deleteAccountBatch, { jobId });
    await ctx.db.patch(jobId, { scheduledId });
    return jobId;
  },
});

const deletionTables = [
  "billingRefunds", "billingDisputes", "billingAdminHistory",
  "customers", "contactAliases", "orders", "inventory", "interactions", "statuses", "statusViews", "automations", "followUpTasks", "messageTemplates", "automationRuns", "actionOutcomes", "sellerActionEvents", "revenueAttributions", "aiActivityLog", "managedGroups", "assistantDispatches", "dailySnapshots", "disconnectionAlerts", "inboundEvents", "communityOpportunities", "handoffEvents", "knowledgeSuggestions", "privacySuppressions", "legalAcceptances", "communicationConsents", "privacyRequests", "complianceAudit", "deletionJobs", "deliveryReceipts", "statusObservations", "foundationAudit", "businessAiUsage", "billingCheckoutIntents", "billingWebhookEvents", "billingPayments", "billingUsagePeriods", "billingUsageConversations", "missedRevenueOpportunities", "messageLabels", "businessKnowledge", "catalogGaps", "catalogItems", "customerMemories", "conversationCommitments", "paymentProofs", "commerceExceptions", "ownerRescueRequests", "negotiationPolicies", "leadQualifications", "conversationOutcomes", "businessProductMetrics", "businessActivityWeeks", "responseTimeSamples", "assistantReplyFeedback", "connectionIncidents", "supportRequests",
  "billingCouponClaims", "appointmentReminders", "bookingSessions", "appointments", "bookingOAuthStates", "bookingAvailability", "bookingServices", "bookingIntegrations",
] as const;

export const deleteAccountBatch = internalMutation({
  args: { jobId: v.id("adminAccountDeletionJobs") }, returns: v.null(),
  handler: async (ctx, args) => {
    const job = await ctx.db.get(args.jobId);
    if (!job || job.state === "done" || job.state === "dead_letter") return null;
    const business = await ctx.db.get(job.businessId);
    if (!business) { await ctx.db.patch(job._id, { state: "done", completedAt: Date.now(), updatedAt: Date.now() }); return null; }
    try {
      const phase = job.phase;
      if (phase < deletionTables.length) {
        const table = deletionTables[phase];
        const records = await ctx.db.query(table).withIndex("by_business", (builder) => builder.eq("businessId", job.businessId)).take(25);
        for (const record of records) {
          if (table === "catalogItems" && "media" in record) {
            for (const asset of record.media) {
              await ctx.scheduler.runAfter(0, internal.catalog.destroyMedia, { publicId: asset.publicId, resourceType: asset.resourceType });
            }
          }
          if (table === "billingCheckoutIntents" && "couponClaimId" in record && record.couponClaimId && "reference" in record && "billingInterval" in record) {
            await settleCoupon(ctx, record, false);
          }
          if (table === "followUpTasks" && "scheduledFunctionId" in record && typeof record.scheduledFunctionId === "string") {
            const scheduledId = ctx.db.system.normalizeId("_scheduled_functions", record.scheduledFunctionId);
            const scheduled = scheduledId ? await ctx.db.system.get(scheduledId) : null;
            if (scheduledId && scheduled?.state.kind === "pending") await ctx.scheduler.cancel(scheduledId);
          }
          if ((table === "missedRevenueOpportunities" || table === "deletionJobs") && "scheduledId" in record && record.scheduledId) {
            const scheduled = await ctx.db.system.get(record.scheduledId);
            if (scheduled?.state.kind === "pending") await ctx.scheduler.cancel(record.scheduledId);
          }
          await ctx.db.delete(record._id);
        }
        const scheduledId = await ctx.scheduler.runAfter(0, internal.adminDeletion.deleteAccountBatch, args);
        await ctx.db.patch(job._id, { state: "running", phase: records.length === 25 ? phase : phase + 1, deletedRecords: job.deletedRecords + records.length, updatedAt: Date.now(), scheduledId });
        return null;
      }
      const conversations = await ctx.db.query("conversations").withIndex("by_business_activity", (builder) => builder.eq("businessId", job.businessId)).take(10);
      if (conversations.length > 0) {
        for (const conversation of conversations) {
          if (conversation.agentThreadId) await ctx.runMutation(components.agent.threads.deleteAllForThreadIdAsync, { threadId: conversation.agentThreadId });
          await ctx.db.delete(conversation._id);
        }
        const scheduledId = await ctx.scheduler.runAfter(0, internal.adminDeletion.deleteAccountBatch, args);
        await ctx.db.patch(job._id, { state: "running", deletedRecords: job.deletedRecords + conversations.length, updatedAt: Date.now(), scheduledId });
        return null;
      }
      const session = await ctx.db.query("whatsappSessions").withIndex("by_business", (builder) => builder.eq("businessId", job.businessId)).unique();
      if (session) {
        if (!session.disconnectedAt && session.providerInstanceId) {
          if ((session.disconnectAttempts ?? 0) >= 5 || session.lastError === "PROVIDER_DISCONNECT_DEAD_LETTER") { await ctx.db.patch(job._id, { state: "dead_letter", errorCode: "PROVIDER_DISCONNECT_UNCONFIRMED", updatedAt: Date.now() }); return null; }
          const scheduledId = await ctx.scheduler.runAfter(5_000, internal.adminDeletion.deleteAccountBatch, args);
          await ctx.db.patch(job._id, { state: "running", updatedAt: Date.now(), scheduledId });
          return null;
        }
        await ctx.db.delete(session._id);
      }
      const subscription = await ctx.db.query("businessSubscriptions").withIndex("by_business", (builder) => builder.eq("businessId", job.businessId)).unique();
      if (subscription) await ctx.db.delete(subscription._id);
      const userId = job.cleanupUserId ?? (job.ownerId.startsWith("credentials:")
        ? ctx.db.normalizeId("users", job.ownerId.slice("credentials:".length))
        : (await ctx.db.query("users").withIndex("by_google_subject_and_email", (index) => index.eq("googleSubject", job.ownerId)).unique())?._id);
      if (userId) {
        const user = await ctx.db.get(userId);
        if (user?.email && !user.googleSubject) {
          for (const purpose of ["signup", "reset"] as const) {
            const link = await ctx.db.query("authEmailChallenges").withIndex("by_email_purpose", (index) => index.eq("email", user.email!).eq("purpose", purpose)).unique();
            if (link) await ctx.db.delete(link._id);
          }
        }
        if (user) await ctx.db.delete(userId);
        const accounts = await ctx.db.query("accounts").withIndex("by_userId", (index) => index.eq("userId", userId)).take(25);
        const legacySessions = await ctx.db.query("sessions").withIndex("by_userId", (index) => index.eq("userId", userId)).take(25);
        const sessions = await ctx.db.query("browserSessions").withIndex("by_user", (index) => index.eq("userId", userId)).take(25);
        for (const row of [...accounts, ...legacySessions, ...sessions]) await ctx.db.delete(row._id);
        if ([accounts, legacySessions, sessions].some((batch) => batch.length === 25)) {
          const scheduledId = await ctx.scheduler.runAfter(0, internal.adminDeletion.deleteAccountBatch, args);
          await ctx.db.patch(job._id, { state: "running", cleanupUserId: userId, updatedAt: Date.now(), scheduledId });
          return null;
        }
      }
      await ctx.db.delete(business._id);
      await ctx.db.patch(job._id, { state: "done", completedAt: Date.now(), updatedAt: Date.now(), deletedRecords: job.deletedRecords + 1, scheduledId: undefined, cleanupUserId: undefined });
      return null;
    } catch (error) {
      await ctx.db.patch(job._id, { state: "dead_letter", errorCode: error instanceof Error ? error.message.slice(0, 120) : "ACCOUNT_DELETION_FAILED", updatedAt: Date.now() });
      return null;
    }
  },
});
