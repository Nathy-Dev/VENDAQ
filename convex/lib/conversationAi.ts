import type { MutationCtx } from "../_generated/server";
import type { Doc } from "../_generated/dataModel";
import { foundationPolicy } from "./policy";

export async function cancelConversationPendingAutomation(
  ctx: MutationCtx,
  conversation: Doc<"conversations">,
  reason: string,
  now = Date.now(),
): Promise<void> {
  const limit = foundationPolicy().batchSize;
  const pendingOpportunities = await ctx.db
    .query("missedRevenueOpportunities")
    .withIndex("by_conversation_state", (builder) =>
      builder.eq("conversationId", conversation._id).eq("state", "pending"),
    )
    .take(limit);
  for (const opportunity of pendingOpportunities) {
    if (opportunity.scheduledId) {
      const scheduled = await ctx.db.system.get(opportunity.scheduledId);
      if (scheduled?.state.kind === "pending") {
        await ctx.scheduler.cancel(opportunity.scheduledId);
      }
    }
    await ctx.db.patch(opportunity._id, { state: "cancelled" });
  }

  const pendingTasks = await ctx.db
    .query("followUpTasks")
    .withIndex("by_customer_status", (builder) =>
      builder.eq("customerId", conversation.customerId).eq("status", "pending"),
    )
    .take(limit);
  for (const task of pendingTasks) {
    if (task.conversationId && task.conversationId !== conversation._id) continue;
    const scheduledId = task.scheduledFunctionId
      ? ctx.db.system.normalizeId("_scheduled_functions", task.scheduledFunctionId)
      : null;
    if (scheduledId) {
      const scheduled = await ctx.db.system.get(scheduledId);
      if (scheduled?.state.kind === "pending") await ctx.scheduler.cancel(scheduledId);
    }
    if (task.autoScheduledId) {
      const autoScheduled = await ctx.db.system.get(task.autoScheduledId);
      if (autoScheduled?.state.kind === "pending") await ctx.scheduler.cancel(task.autoScheduledId);
    }
    await ctx.db.patch(task._id, {
      status: "cancelled",
      cancelledAt: now,
      cancellationReason: reason,
      ...(task.autoState && task.autoState !== "none" && task.autoState !== "sent"
        ? { autoState: "suppressed" as const, autoSkippedReason: reason }
        : {}),
    });
  }
}
