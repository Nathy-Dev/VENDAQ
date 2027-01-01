"use client";

import { useMutation, useQuery } from "convex/react";
import type { OptimisticLocalStore } from "convex/browser";
import { api } from "../../convex/_generated/api";
import { STATUS_TO_CASH_ENABLED } from "@/lib/launch-flags";

/**
 * Centralised optimistic updates for Convex mutations.
 *
 * Each hook applies the same cache change the server mutation will eventually
 * make, so the UI responds on the same frame as the click. Convex rolls the
 * change back automatically if the mutation fails or once the server result
 * arrives. Updates only touch query shapes that are already loaded locally.
 */

function removeTaskFromQueues(store: OptimisticLocalStore, businessId: Parameters<typeof store.getQuery<typeof api.followUps.queue>>[1]["businessId"], taskId: string) {
  const followUps = store.getQuery(api.followUps.queue, { businessId });
  if (followUps) store.setQuery(api.followUps.queue, { businessId }, followUps.filter((entry) => entry.taskId !== taskId));
  const actions = store.getQuery(api.sellerActions.actionQueue, { businessId });
  if (actions) store.setQuery(api.sellerActions.actionQueue, { businessId }, actions.filter((entry) => entry.taskId !== taskId));
}

/* ── Follow-ups & seller actions ─────────────────────────── */

export function useOptimisticMarkFollowUpHandled() {
  return useMutation(api.followUps.markHandled).withOptimisticUpdate((store, args) => {
    removeTaskFromQueues(store, args.businessId, args.taskId);
  });
}

export function useOptimisticSkipFollowUp() {
  return useMutation(api.followUps.skip).withOptimisticUpdate((store, args) => {
    removeTaskFromQueues(store, args.businessId, args.taskId);
  });
}

export function useOptimisticRecordManualSend() {
  return useMutation(api.sellerActions.recordManualSend).withOptimisticUpdate((store, args) => {
    removeTaskFromQueues(store, args.businessId, args.taskId);
  });
}

export function useOptimisticSkipSellerTask() {
  return useMutation(api.sellerActions.skipTask).withOptimisticUpdate((store, args) => {
    removeTaskFromQueues(store, args.businessId, args.taskId);
  });
}

export function useOptimisticMarkTaskLost() {
  return useMutation(api.sellerActions.markLost).withOptimisticUpdate((store, args) => {
    removeTaskFromQueues(store, args.businessId, args.taskId);
  });
}

export function useOptimisticCreateOrder() {
  return useMutation(api.sellerActions.createOrder).withOptimisticUpdate((store, args) => {
    if (!args.sourceTaskId) return;
    removeTaskFromQueues(store, args.businessId, args.sourceTaskId);
  });
}

export function useOptimisticUpdateOrderStatus() {
  return useMutation(api.sellerActions.updateOrderStatus).withOptimisticUpdate((store, args) => {
    const orders = store.getQuery(api.sellerActions.orders, { businessId: args.businessId });
    if (!orders) return;
    store.setQuery(api.sellerActions.orders, { businessId: args.businessId }, orders.map((order) => order.orderId === args.orderId
      ? { ...order, status: args.status }
      : order));
  });
}

/* ── Community opportunities ─────────────────────────────── */

function updateOpportunityQueries(
  store: OptimisticLocalStore,
  businessId: Parameters<typeof store.getQuery<typeof api.communityEngine.list>>[1]["businessId"],
  opportunityId: string,
  patch: (row: NonNullable<ReturnType<typeof store.getQuery<typeof api.communityEngine.list>>>[number]) => NonNullable<ReturnType<typeof store.getQuery<typeof api.communityEngine.list>>>[number] | null,
) {
  for (const entry of store.getAllQueries(api.communityEngine.list)) {
    if (entry.value === undefined || entry.args.businessId !== businessId) continue;
    const next = entry.value.flatMap((row) => {
      if (row.opportunityId !== opportunityId) return [row];
      const updated = patch(row);
      return updated ? [updated] : [];
    });
    store.setQuery(api.communityEngine.list, entry.args, next);
  }
}

export function useOptimisticUpdateOpportunity() {
  return useMutation(api.communityEngine.update).withOptimisticUpdate((store, args) => {
    updateOpportunityQueries(store, args.businessId, args.opportunityId, (row) => {
      const state = args.state ?? row.state;
      const closed = state === "won" || state === "lost" || state === "dismissed";
      return closed ? null : { ...row, state, dueAt: args.dueAt !== undefined ? args.dueAt : row.dueAt };
    });
  });
}

export function useOptimisticRecordOpportunityOutcome() {
  return useMutation(api.communityEngine.recordOutcome).withOptimisticUpdate((store, args) => {
    updateOpportunityQueries(store, args.businessId, args.opportunityId, () => null);
  });
}

export function useOptimisticSetPrivateHandoff() {
  return useMutation(api.communityEngine.setPrivateHandoff).withOptimisticUpdate((store, args) => {
    updateOpportunityQueries(store, args.businessId, args.opportunityId, (row) => ({
      ...row,
      privateHandoffState: args.state,
      consentInteractionId: args.state === "consented" ? args.consentInteractionId ?? row.consentInteractionId : row.consentInteractionId,
    }));
  });
}

export function useOptimisticReviewKnowledge() {
  return useMutation(api.communityEngine.reviewKnowledge).withOptimisticUpdate((store, args) => {
    const suggestions = store.getQuery(api.communityEngine.knowledge, { businessId: args.businessId });
    if (!suggestions) return;
    store.setQuery(api.communityEngine.knowledge, { businessId: args.businessId }, suggestions.filter((item) => item.suggestionId !== args.suggestionId));
  });
}

/* ── Inbox / conversation intelligence ───────────────────── */

export function useOptimisticSetConversationAi() {
  return useMutation(api.foundation.setConversationAi).withOptimisticUpdate((store, args) => {
    const patch = (aiPaused: boolean) => ({
      aiPaused,
      aiPausedSource: aiPaused ? "manual" as const : undefined,
      aiPausedReason: undefined,
      aiManualOverride: true,
    });
    const contacts = store.getQuery(api.foundation.customers, { businessId: args.businessId });
    if (contacts) {
      store.setQuery(
        api.foundation.customers,
        { businessId: args.businessId },
        contacts.map((contact) => contact.conversationId === args.conversationId
          ? { ...contact, ...patch(!args.enabled) }
          : contact),
      );
    }
    for (const entry of store.getAllQueries(api.foundation.contact)) {
      if (!entry.value || entry.args.businessId !== args.businessId) continue;
      if (entry.value.conversationId === args.conversationId) {
        store.setQuery(api.foundation.contact, entry.args, { ...entry.value, ...patch(!args.enabled) });
      }
    }
  });
}

export function useOptimisticReplyFeedback() {
  return useMutation(api.productAnalytics.replyFeedback).withOptimisticUpdate((store, args) => {
    for (const entry of store.getAllQueries(api.foundation.messages)) {
      if (entry.value === undefined || entry.args.businessId !== args.businessId) continue;
      const next = entry.value.map((message) => message.messageId === args.interactionId ? { ...message, replyFeedback: args.rating } : message);
      store.setQuery(api.foundation.messages, entry.args, next);
    }
  });
}

export function useOptimisticVerifyMemory() {
  return useMutation(api.commerceIntelligence.verifyMemory).withOptimisticUpdate((store, args) => {
    for (const entry of store.getAllQueries(api.commerceIntelligence.conversationIntelligence)) {
      if (entry.value === undefined || entry.args.businessId !== args.businessId) continue;
      const next = entry.value.memories.map((memory) => memory.id === args.memoryId
        ? { ...memory, state: args.state, value: args.state === "forgotten" ? "" : memory.value }
        : memory);
      store.setQuery(api.commerceIntelligence.conversationIntelligence, entry.args, { ...entry.value, memories: next });
    }
  });
}

export function useOptimisticCompleteCommitment() {
  return useMutation(api.commerceIntelligence.completeCommitment).withOptimisticUpdate((store, args) => {
    const queue = store.getQuery(api.commerceIntelligence.workQueue, { businessId: args.businessId });
    if (queue) {
      const item = queue.commitments.find((commitment) => commitment.id === args.commitmentId);
      store.setQuery(api.commerceIntelligence.workQueue, { businessId: args.businessId }, {
        ...queue,
        commitments: queue.commitments.filter((commitment) => commitment.id !== args.commitmentId),
      });
      const summary = store.getQuery(api.commerceIntelligence.dashboard, { businessId: args.businessId });
      if (summary && item) {
        store.setQuery(api.commerceIntelligence.dashboard, { businessId: args.businessId }, item.state === "overdue"
          ? { ...summary, overdueCommitments: Math.max(0, summary.overdueCommitments - 1) }
          : { ...summary, openCommitments: Math.max(0, summary.openCommitments - 1) });
      }
    }
    for (const entry of store.getAllQueries(api.commerceIntelligence.conversationIntelligence)) {
      if (entry.value === undefined || entry.args.businessId !== args.businessId) continue;
      const next = entry.value.commitments.filter((item) => item.id !== args.commitmentId);
      if (next.length !== entry.value.commitments.length) {
        store.setQuery(api.commerceIntelligence.conversationIntelligence, entry.args, { ...entry.value, commitments: next });
      }
    }
  });
}

export function useOptimisticResolveException() {
  return useMutation(api.commerceIntelligence.resolveException).withOptimisticUpdate((store, args) => {
    const queue = store.getQuery(api.commerceIntelligence.workQueue, { businessId: args.businessId });
    if (!queue) return;
    const stillVisible = args.state === "open" || args.state === "waiting_on_business";
    store.setQuery(api.commerceIntelligence.workQueue, { businessId: args.businessId }, {
      ...queue,
      exceptions: stillVisible
        ? queue.exceptions.map((item) => item.id === args.exceptionId ? { ...item, state: args.state } : item)
        : queue.exceptions.filter((item) => item.id !== args.exceptionId),
    });
    const summary = store.getQuery(api.commerceIntelligence.dashboard, { businessId: args.businessId });
    if (summary && !stillVisible) {
      store.setQuery(api.commerceIntelligence.dashboard, { businessId: args.businessId }, { ...summary, openExceptions: Math.max(0, summary.openExceptions - 1) });
    }
  });
}

export function useOptimisticAnswerRescue() {
  return useMutation(api.commerceIntelligence.answerRescue).withOptimisticUpdate((store, args) => {
    const queue = store.getQuery(api.commerceIntelligence.workQueue, { businessId: args.businessId });
    if (!queue) return;
    store.setQuery(api.commerceIntelligence.workQueue, { businessId: args.businessId }, {
      ...queue,
      rescues: queue.rescues.map((item) => item.id === args.rescueId ? { ...item, state: "sending" as const, ownerAnswer: args.answer } : item),
    });
  });
}

export function useOptimisticResolveRescueDelivery() {
  return useMutation(api.commerceIntelligence.resolveRescueDelivery).withOptimisticUpdate((store, args) => {
    const queue = store.getQuery(api.commerceIntelligence.workQueue, { businessId: args.businessId });
    if (!queue) return;
    store.setQuery(api.commerceIntelligence.workQueue, { businessId: args.businessId }, {
      ...queue,
      rescues: args.decision === "not_delivered"
        ? queue.rescues.map((item) => item.id === args.rescueId ? { ...item, state: "open" as const, deliveryError: "You confirmed the answer was not delivered. You can safely send it again." } : item)
        : queue.rescues.filter((item) => item.id !== args.rescueId),
    });
  });
}

export function useOptimisticReviewPaymentProof() {
  return useMutation(api.commerceIntelligence.reviewPaymentProof).withOptimisticUpdate((store, args) => {
    if (args.decision !== "reject") return;
    const queue = store.getQuery(api.commerceIntelligence.workQueue, { businessId: args.businessId });
    if (!queue) return;
    store.setQuery(api.commerceIntelligence.workQueue, { businessId: args.businessId }, {
      ...queue,
      payments: queue.payments.filter((item) => item.id !== args.proofId),
    });
    const summary = store.getQuery(api.commerceIntelligence.dashboard, { businessId: args.businessId });
    if (summary) {
      store.setQuery(api.commerceIntelligence.dashboard, { businessId: args.businessId }, {
        ...summary,
        pendingPaymentProofs: Math.max(0, summary.pendingPaymentProofs - 1),
      });
    }
  });
}

export function useOptimisticSetLabel() {
  return useMutation(api.readOnly.setLabel).withOptimisticUpdate((store, args) => {
    const queue = store.getQuery(api.readOnly.labelQueue, { businessId: args.businessId });
    if (!queue) return;
    store.setQuery(api.readOnly.labelQueue, { businessId: args.businessId }, queue.map((entry) => entry.interactionId === args.interactionId
      ? {
        ...entry,
        humanLabel: args.label,
        language: args.language ?? entry.language,
        evidenceTags: args.evidenceTags ?? entry.evidenceTags,
        sellerVertical: args.sellerVertical ?? entry.sellerVertical,
      }
      : entry));
  });
}

/* ── Groups ──────────────────────────────────────────────── */

function updateGroup(store: OptimisticLocalStore, businessId: Parameters<typeof store.getQuery<typeof api.groups.list>>[1]["businessId"], groupJid: string, patch: (row: NonNullable<ReturnType<typeof store.getQuery<typeof api.groups.list>>>[number]) => NonNullable<ReturnType<typeof store.getQuery<typeof api.groups.list>>>[number]) {
  const groups = store.getQuery(api.groups.list, { businessId });
  if (!groups) return;
  store.setQuery(api.groups.list, { businessId }, groups.map((group) => group.groupJid === groupJid ? patch(group) : group));
}

export function useOptimisticSetGroupEnabled() {
  return useMutation(api.groups.setEnabled).withOptimisticUpdate((store, args) => {
    updateGroup(store, args.businessId, args.groupJid, (group) => ({ ...group, isEnabled: args.isEnabled }));
  });
}

export function useOptimisticSetGroupGovernance() {
  return useMutation(api.groups.setGovernance).withOptimisticUpdate((store, args) => {
    updateGroup(store, args.businessId, args.groupJid, (group) => ({
      ...group,
      governanceMode: args.mode,
      allowPrivateHandoff: args.allowPrivateHandoff,
      customInstructions: args.customInstructions?.replaceAll("\u0000", "").trim() ?? "",
      mentionOnly: args.mode === "mentions" || args.mode === "suggest" || args.mode === "watch",
    }));
  });
}

/* ── Settings & workspace ────────────────────────────────── */

export function useOptimisticExtensionSettings() {
  return useMutation(api.extensions.updateSettings).withOptimisticUpdate((store, args) => {
    const settings = store.getQuery(api.extensions.settings, { businessId: args.businessId });
    if (!settings) return;
    store.setQuery(api.extensions.settings, { businessId: args.businessId }, {
      ...settings,
      statusViewerListEnabled: STATUS_TO_CASH_ENABLED && args.statusViewerListEnabled,
      automatedSendingRequested: args.automatedSendingRequested,
    });
  });
}

export function useOptimisticSetResponseWindow() {
  return useMutation(api.readOnly.setResponseWindow).withOptimisticUpdate((store, args) => {
    const workspace = store.getQuery(api.foundation.workspace, {});
    if (!workspace) return;
    store.setQuery(api.foundation.workspace, {}, { ...workspace, responseWindowMinutes: args.responseWindowMinutes });
  });
}

export function useOptimisticRecordDemo() {
  return useMutation(api.productAnalytics.recordDemo).withOptimisticUpdate((store, args) => {
    const demo = store.getQuery(api.productAnalytics.demoState, { businessId: args.businessId });
    if (!demo) return;
    store.setQuery(api.productAnalytics.demoState, { businessId: args.businessId }, args.outcome === "completed"
      ? { ...demo, completedAt: demo.completedAt ?? 0 }
      : { ...demo, dismissedAt: demo.dismissedAt ?? 0 });
  });
}

export function useOptimisticFollowUpSettings() {
  return useMutation(api.followUps.updateSettings).withOptimisticUpdate((store, args) => {
    const settings = store.getQuery(api.followUps.settings, { businessId: args.businessId });
    if (!settings) return;
    store.setQuery(api.followUps.settings, { businessId: args.businessId }, {
      ...settings,
      template: args.template.trim(),
      cooldownMinutes: args.cooldownMinutes,
      dailyCap: args.dailyCap,
      workHoursEnabled: args.workHoursEnabled,
      workHoursStart: args.workHoursStart,
      workHoursEnd: args.workHoursEnd,
      quietHoursEnabled: args.quietHoursEnabled,
      quietHoursStart: args.quietHoursStart,
      quietHoursEnd: args.quietHoursEnd,
      aiEnabled: args.aiEnabled,
      automaticEnabled: args.automaticEnabled ?? settings.automaticEnabled,
    });
  });
}

/* ── Catalog ─────────────────────────────────────────────── */

export function useOptimisticArchiveCatalogItem() {
  return useMutation(api.catalog.archiveItem).withOptimisticUpdate((store, args) => {
    const data = store.getQuery(api.catalog.workspace, { businessId: args.businessId });
    if (!data) return;
    store.setQuery(api.catalog.workspace, { businessId: args.businessId }, {
      ...data,
      items: data.items.map((item) => item.id === args.itemId ? { ...item, isActive: false } : item),
    });
  });
}

export function useOptimisticRestoreCatalogItem() {
  return useMutation(api.catalog.restoreItem).withOptimisticUpdate((store, args) => {
    const data = store.getQuery(api.catalog.workspace, { businessId: args.businessId });
    if (!data) return;
    store.setQuery(api.catalog.workspace, { businessId: args.businessId }, {
      ...data,
      items: data.items.map((item) => item.id === args.itemId ? { ...item, isActive: true } : item),
    });
  });
}

export function useOptimisticDismissCatalogGap() {
  return useMutation(api.catalog.dismissGap).withOptimisticUpdate((store, args) => {
    const data = store.getQuery(api.catalog.workspace, { businessId: args.businessId });
    if (!data) return;
    store.setQuery(api.catalog.workspace, { businessId: args.businessId }, {
      ...data,
      gaps: data.gaps.filter((gap) => gap.id !== args.gapId),
    });
  });
}

/* ── Appointments ────────────────────────────────────────── */

type AgendaRow = NonNullable<ReturnType<typeof useQuery<typeof api.appointments.agenda>>>["pending"][number];
type AgendaState = AgendaRow["state"];

function moveAppointment(store: OptimisticLocalStore, businessId: Parameters<typeof store.getQuery<typeof api.appointments.agenda>>[1]["businessId"], appointmentId: string, target: "pending" | "upcoming" | "recent", state: AgendaState) {
  for (const entry of store.getAllQueries(api.appointments.agenda)) {
    if (entry.value === undefined || entry.args.businessId !== businessId) continue;
    const agenda = entry.value;
    const row = agenda.pending.find((item) => item.id === appointmentId)
      ?? agenda.upcoming.find((item) => item.id === appointmentId)
      ?? agenda.recent.find((item) => item.id === appointmentId);
    if (!row) continue;
    const updated: AgendaRow = {
      ...row,
      state,
      ...(state === "confirmed" && agenda.integration?.state === "connected" ? { googleSyncState: "pending" as const } : {}),
    };
    const pending = agenda.pending.filter((item) => item.id !== appointmentId);
    const upcoming = agenda.upcoming.filter((item) => item.id !== appointmentId);
    const recent = agenda.recent.filter((item) => item.id !== appointmentId);
    if (target === "pending") pending.push(updated);
    if (target === "upcoming") upcoming.push(updated);
    if (target === "recent") recent.push(updated);
    upcoming.sort((left, right) => left.startAt - right.startAt);
    recent.sort((left, right) => right.startAt - left.startAt);
    store.setQuery(api.appointments.agenda, entry.args, { ...agenda, pending, upcoming, recent });
  }
}

export function useOptimisticAppointments() {
  const approve = useMutation(api.appointments.approveAppointment).withOptimisticUpdate((store, args) => {
    moveAppointment(store, args.businessId, args.appointmentId, "upcoming", "confirmed");
  });
  const decline = useMutation(api.appointments.declineAppointment).withOptimisticUpdate((store, args) => {
    moveAppointment(store, args.businessId, args.appointmentId, "recent", "cancelled_by_owner");
  });
  const cancel = useMutation(api.appointments.cancelAppointment).withOptimisticUpdate((store, args) => {
    moveAppointment(store, args.businessId, args.appointmentId, "recent", "cancelled_by_owner");
  });
  const complete = useMutation(api.appointments.completeAppointment).withOptimisticUpdate((store, args) => {
    moveAppointment(store, args.businessId, args.appointmentId, "recent", "completed");
  });
  const noShow = useMutation(api.appointments.markNoShow).withOptimisticUpdate((store, args) => {
    moveAppointment(store, args.businessId, args.appointmentId, "recent", "no_show");
  });
  return { approve, decline, cancel, complete, noShow };
}
