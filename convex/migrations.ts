import { ConvexError, v } from "convex/values";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { foundationPolicy } from "./lib/policy";
import { newTrial } from "./lib/billingSettings";
import { directoryContactSuppressed, eraseContactAliases } from "./lib/contactPrivacy";
import { components, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";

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
// Appointment notices, reminders, and deterministic booking replies sent
// before the provenance marker existed. Anything derived from Google Calendar
// free/busy data must stay out of AI context and seller-intelligence capture.
function looksLikeDeterministicBookingReply(content: string): boolean {
  const text = content.replace(/\r\n?/g, "\n").trim();
  if (!text) return false;
  return [
    /^(?:Online booking isn't available right now\.|I can't check the calendar right now, so I can't safely (?:book a time|confirm a time)\.|There's no open time in the next few weeks\.|That time is no longer available\.|That time was just taken\.)/,
    /^I couldn't find an upcoming appointment (?:for this chat|to move)\./,
    /^Your request is with the team\. I'll message you as soon as they confirm\.$/,
    /^You're already booked for [\s\S]+\. Reply RESCHEDULE if you'd like a different time, or CANCEL to free it up\.$/,
    /^(?:You're booked|You're moved) for [\s\S]+ with [\s\S]+\./,
    /^I've passed your request for [\s\S]+/,
    /^You are confirmed for your [\s\S]+/,
    /^Your [^\n]+ is cancelled\. Message us if you'd like to book another time\./,
    /^Your current [\s\S]+\. What day and time would you like instead\?$/,
    /^I can offer:\s*[\s\S]*Reply with the number that works for you\.$/,
    /^What would you like to book\?\s*[\s\S]*Reply with (?:the number or the service name|the service name)\.$/,
    /^Thanks,? I've (?:saved|added) \S+@\S+/,
    /^Your [^\n]+ is confirmed for [^\n]+ with [^\n]+\./,
    /^Reminder: your [\s\S]+ with [\s\S]+ is at [\s\S]+\. Reply CANCEL if you can't make it\.$/,
    /^Sorry, [\s\S]+ isn't available for [\s\S]+\. Reply with another day or time and I'll check what's open\.$/,
    /^Your [\s\S]+ on [\s\S]+ has been cancelled\. Message us if you'd like to book another time\.$/,
  ].some((pattern) => pattern.test(text));
}

async function detectLegacyAppointmentDerived(ctx: MutationCtx, interaction: Doc<"interactions">): Promise<{ appointmentId?: Id<"appointments">; dispatch?: Doc<"assistantDispatches"> } | null> {
  if (interaction.role !== "owner") return null;
  const dispatch = interaction.assistantDispatchId ? await ctx.db.get(interaction.assistantDispatchId) : null;
  const linkedDispatch = dispatch && dispatch.businessId === interaction.businessId && dispatch.customerId === interaction.customerId ? dispatch : null;
  const messageId = interaction.whatsappMessageId;
  const notice = messageId ? /^notice:([^:]+):/.exec(messageId) : null;
  if (notice) {
    const appointmentId = ctx.db.normalizeId("appointments", notice[1]);
    const appointment = appointmentId ? await ctx.db.get(appointmentId) : null;
    if (appointment && appointment.businessId === interaction.businessId && appointment.customerId === interaction.customerId) return { appointmentId: appointment._id, ...(linkedDispatch ? { dispatch: linkedDispatch } : {}) };
  }
  const reminderRef = messageId ? /^reminder:([^:]+):/.exec(messageId) : null;
  if (reminderRef) {
    const reminderId = ctx.db.normalizeId("appointmentReminders", reminderRef[1]);
    const reminder = reminderId ? await ctx.db.get(reminderId) : null;
    const appointment = reminder ? await ctx.db.get(reminder.appointmentId) : null;
    if (reminder && appointment && reminder.businessId === interaction.businessId && appointment.businessId === interaction.businessId && appointment.customerId === interaction.customerId && reminder.customerId === interaction.customerId) return { appointmentId: appointment._id, ...(linkedDispatch ? { dispatch: linkedDispatch } : {}) };
  }

  if (linkedDispatch?.appointmentDerived) return { appointmentId: linkedDispatch.appointmentId, dispatch: linkedDispatch };
  const dispatchKind = linkedDispatch?.kind ?? "assistant_reply";
  if (linkedDispatch && dispatchKind !== "assistant_reply") return null;

  const [sessions, appointments] = await Promise.all([
    interaction.conversationId
      ? ctx.db.query("bookingSessions").withIndex("by_conversation", (builder) => builder.eq("conversationId", interaction.conversationId!)).take(10)
      : Promise.resolve([]),
    ctx.db.query("appointments").withIndex("by_customer_start", (builder) => builder.eq("customerId", interaction.customerId)).take(100),
  ]);
  const businessAppointments = appointments.filter((appointment) => appointment.businessId === interaction.businessId);
  const businessSessions = sessions.filter((session) => session.businessId === interaction.businessId && session.customerId === interaction.customerId);
  const bookingContext = businessAppointments.length > 0 || businessSessions.length > 0;
  if (!bookingContext) return null;

  const linkedAppointment = linkedDispatch
    ? businessAppointments.find((appointment) => appointment.sourceInteractionId === linkedDispatch.interactionId)
    : undefined;
  const linkedSession = linkedDispatch
    ? businessSessions.find((session) => session.lastInteractionId === linkedDispatch.interactionId)
    : undefined;
  const strongLink = Boolean(linkedAppointment || linkedSession);
  const templateMatch = looksLikeDeterministicBookingReply(interaction.content) || Boolean(linkedDispatch && looksLikeDeterministicBookingReply(linkedDispatch.content));
  if (!strongLink && !templateMatch) return null;
  const appointmentId = linkedAppointment?._id ?? linkedSession?.appointmentId ?? businessAppointments[businessAppointments.length - 1]?._id;
  return { appointmentId, ...(linkedDispatch ? { dispatch: linkedDispatch } : {}) };
}

const DEFAULT_QUALIFICATION_FIELDS = ["need", "location", "timeline", "budget", "readiness"] as const;

async function cleanLegacyDerivedIntelligence(ctx: MutationCtx, interaction: Doc<"interactions">, match: { appointmentId?: Id<"appointments">; dispatch?: Doc<"assistantDispatches"> }, dryRun: boolean): Promise<number> {
  let cleaned = 0;
  const remove = async (id: Id<"messageLabels"> | Id<"missedRevenueOpportunities"> | Id<"communityOpportunities"> | Id<"knowledgeSuggestions"> | Id<"handoffEvents"> | Id<"conversationCommitments"> | Id<"commerceExceptions"> | Id<"paymentProofs"> | Id<"ownerRescueRequests"> | Id<"responseTimeSamples"> | Id<"assistantReplyFeedback"> | Id<"aiActivityLog"> | Id<"conversationOutcomes"> | Id<"followUpTasks">) => {
    cleaned++;
    if (!dryRun) await ctx.db.delete(id as never);
  };

  if (match.dispatch && !match.dispatch.appointmentDerived) {
    cleaned++;
    if (!dryRun) await ctx.db.patch(match.dispatch._id, { appointmentDerived: true, ...(match.appointmentId ? { appointmentId: match.appointmentId } : {}) });
  }
  cleaned++;
  if (!dryRun) await ctx.db.patch(interaction._id, { appointmentDerived: true, ...(match.appointmentId ? { appointmentId: match.appointmentId } : {}) });

  const label = await ctx.db.query("messageLabels").withIndex("by_interaction", (builder) => builder.eq("interactionId", interaction._id)).unique();
  if (label) await remove(label._id);
  const directOpportunity = await ctx.db.query("missedRevenueOpportunities").withIndex("by_interaction", (builder) => builder.eq("interactionId", interaction._id)).unique();
  if (directOpportunity) await remove(directOpportunity._id);
  const communityOpportunity = await ctx.db.query("communityOpportunities").withIndex("by_interaction", (builder) => builder.eq("interactionId", interaction._id)).unique();
  if (communityOpportunity) {
    await remove(communityOpportunity._id);
    if (!dryRun) {
      const suggestion = await ctx.db.query("knowledgeSuggestions").withIndex("by_interaction", (builder) => builder.eq("interactionId", interaction._id)).unique();
      if (suggestion) await ctx.db.delete(suggestion._id);
      const handoffEvents = await ctx.db.query("handoffEvents").withIndex("by_opportunity_time", (builder) => builder.eq("opportunityId", communityOpportunity._id)).take(50);
      for (const event of handoffEvents) await ctx.db.delete(event._id);
      const orders = await ctx.db.query("orders").withIndex("by_source_opportunity", (builder) => builder.eq("sourceOpportunityId", communityOpportunity._id)).take(50);
      for (const order of orders) await ctx.db.patch(order._id, { sourceOpportunityId: undefined });
    }
  } else {
    const suggestion = await ctx.db.query("knowledgeSuggestions").withIndex("by_interaction", (builder) => builder.eq("interactionId", interaction._id)).unique();
    if (suggestion) await remove(suggestion._id);
  }
  const commitment = await ctx.db.query("conversationCommitments").withIndex("by_source_interaction", (builder) => builder.eq("sourceInteractionId", interaction._id)).unique();
  if (commitment) await remove(commitment._id);
  const exception = await ctx.db.query("commerceExceptions").withIndex("by_interaction", (builder) => builder.eq("interactionId", interaction._id)).unique();
  if (exception) await remove(exception._id);
  const proof = await ctx.db.query("paymentProofs").withIndex("by_interaction", (builder) => builder.eq("interactionId", interaction._id)).unique();
  if (proof) await remove(proof._id);
  const rescues = await ctx.db.query("ownerRescueRequests").withIndex("by_interaction", (builder) => builder.eq("interactionId", interaction._id)).take(20);
  for (const rescue of rescues) await remove(rescue._id);
  const responseSample = await ctx.db.query("responseTimeSamples").withIndex("by_response_interaction", (builder) => builder.eq("responseInteractionId", interaction._id)).unique()
    ?? await ctx.db.query("responseTimeSamples").withIndex("by_inbound_interaction", (builder) => builder.eq("inboundInteractionId", interaction._id)).unique();
  if (responseSample) await remove(responseSample._id);
  const feedback = await ctx.db.query("assistantReplyFeedback").withIndex("by_interaction", (builder) => builder.eq("interactionId", interaction._id)).unique();
  if (feedback) await remove(feedback._id);
  const activity = await ctx.db.query("aiActivityLog").withIndex("by_business_time", (builder) => builder.eq("businessId", interaction.businessId).gte("timestamp", interaction.timestamp - 120_000).lte("timestamp", interaction.timestamp + 120_000)).take(200);
  for (const entry of activity) if (entry.interactionId === interaction._id) await remove(entry._id);
  if (interaction.conversationId) {
    const outcomes = await ctx.db.query("conversationOutcomes").withIndex("by_conversation_occurred", (builder) => builder.eq("conversationId", interaction.conversationId!)).take(200);
    for (const outcome of outcomes) if (outcome.decisiveInteractionId === interaction._id) await remove(outcome._id);
  }
  const task = await ctx.db.query("followUpTasks").withIndex("by_trigger_interaction", (builder) => builder.eq("triggerInteractionId", interaction._id)).unique();
  if (task) {
    cleaned++;
    if (!dryRun) {
      if (task.scheduledFunctionId) {
        const scheduledId = ctx.db.system.normalizeId("_scheduled_functions", task.scheduledFunctionId);
        const scheduled = scheduledId ? await ctx.db.system.get(scheduledId) : null;
        if (scheduledId && scheduled?.state.kind === "pending") await ctx.scheduler.cancel(scheduledId);
      }
      await ctx.db.patch(task._id, { status: "cancelled", cancelledAt: Date.now(), cancellationReason: "APPOINTMENT_DERIVED" });
    }
  }

  if (interaction.conversationId) {
    const qualification = await ctx.db.query("leadQualifications").withIndex("by_conversation", (builder) => builder.eq("conversationId", interaction.conversationId!)).unique();
    if (qualification) {
      const kept = qualification.answers.filter((answer) => answer.sourceInteractionId !== interaction._id);
      if (kept.length !== qualification.answers.length) {
        cleaned++;
        if (!dryRun) {
          const business = await ctx.db.get(interaction.businessId);
          const configured = business?.leadQualificationRequiredFields?.length ? business.leadQualificationRequiredFields : [...DEFAULT_QUALIFICATION_FIELDS];
          const missingFields = configured.filter((field) => !kept.some((answer) => answer.field === field && answer.confidence >= 0.55));
          const answeredRatio = configured.length ? (configured.length - missingFields.length) / configured.length : 1;
          const score = Math.round(answeredRatio * 70 + (qualification.fitState === "fit" ? 30 : qualification.fitState === "uncertain" ? 15 : 0));
          const status = qualification.status === "qualified" && missingFields.length > 0 ? "qualifying" as const : qualification.status;
          await ctx.db.patch(qualification._id, { answers: kept, missingFields, score, status, ...(status !== "qualified" ? { qualifiedAt: undefined } : {}), updatedAt: Date.now() });
        }
      }
    }
  }

  let lastOwnerAt: number | undefined;
  if (interaction.conversationId) {
    const conversation = await ctx.db.get(interaction.conversationId);
    if (conversation) {
      const recent = await ctx.db.query("interactions").withIndex("by_conversation", (builder) => builder.eq("conversationId", conversation._id)).order("desc").take(200);
      const lastOwner = recent.find((message) => message.role === "owner" && !message.appointmentDerived && !message.metaHistorical && message._id !== interaction._id);
      lastOwnerAt = lastOwner?.timestamp;
      if ((conversation.lastOwnerAt ?? 0) !== (lastOwnerAt ?? 0)) {
        cleaned++;
        if (!dryRun) await ctx.db.patch(conversation._id, { lastOwnerAt });
      }
    }
    if (!dryRun) {
      const answered = await ctx.db.query("missedRevenueOpportunities").withIndex("by_conversation_state", (builder) => builder.eq("conversationId", interaction.conversationId!).eq("state", "answered")).take(500);
      for (const opportunity of answered) {
        if (opportunity.answeredAt !== interaction.timestamp) continue;
        if ((lastOwnerAt ?? 0) >= opportunity.triggerAt) continue;
        cleaned++;
        if (opportunity.scheduledId) {
          const scheduled = await ctx.db.system.get(opportunity.scheduledId);
          if (scheduled?.state.kind === "pending") await ctx.scheduler.cancel(opportunity.scheduledId);
        }
        const scheduledId = await ctx.scheduler.runAfter(Math.max(0, opportunity.dueAt - Date.now()), internal.readOnly.promoteOpportunity, { opportunityId: opportunity._id });
        await ctx.db.patch(opportunity._id, { state: "pending", answeredAt: undefined, scheduledId });
      }
    } else if (interaction.conversationId) {
      const answered = await ctx.db.query("missedRevenueOpportunities").withIndex("by_conversation_state", (builder) => builder.eq("conversationId", interaction.conversationId!).eq("state", "answered")).take(500);
      cleaned += answered.filter((opportunity) => opportunity.answeredAt === interaction.timestamp && (lastOwnerAt ?? 0) < opportunity.triggerAt).length;
    }
  }

  const customer = await ctx.db.get(interaction.customerId);
  if (customer) {
    const recent = await ctx.db.query("interactions").withIndex("by_customer_timestamp", (builder) => builder.eq("customerId", customer._id)).order("desc").take(200);
    const lastOwner = recent.find((message) => message.role === "owner" && !message.appointmentDerived && !message.metaHistorical && message._id !== interaction._id);
    if (customer.lastOutboundAt !== lastOwner?.timestamp) {
      cleaned++;
      if (!dryRun) await ctx.db.patch(customer._id, { lastOutboundAt: lastOwner?.timestamp });
    }
  }
  return cleaned;
}

export const appointmentDerivedV1 = internalMutation({
  args: { dryRun: v.boolean(), cursor: v.optional(v.string()) },
  returns: v.object({ processed: v.number(), identified: v.number(), cleaned: v.number(), complete: v.boolean(), cursor: v.union(v.string(), v.null()), dryRun: v.boolean() }),
  handler: async (ctx, args) => {
    const progress = await ctx.db.query("foundationMigrations").withIndex("by_version", (builder) => builder.eq("version", 7)).unique();
    if (!args.dryRun && progress?.state === "done") return { processed: 0, identified: 0, cleaned: 0, complete: true, cursor: null, dryRun: false };
    if (!args.dryRun && progress && args.cursor !== progress.cursor) throw new ConvexError({ code: "MIGRATION_CURSOR_MISMATCH" });
    const page = await ctx.db.query("interactions").paginate({ cursor: args.cursor ?? null, numItems: Math.min(foundationPolicy().batchSize, 25) });
    let identified = 0;
    let cleaned = 0;
    for (const interaction of page.page) {
      if (interaction.role !== "owner" || interaction.appointmentDerived) continue;
      const match = await detectLegacyAppointmentDerived(ctx, interaction);
      if (!match) continue;
      identified++;
      cleaned += await cleanLegacyDerivedIntelligence(ctx, interaction, match, args.dryRun);
    }
    if (!args.dryRun) {
      const update = { version: 7, state: page.isDone ? "done" as const : "running" as const, processed: (progress?.processed ?? 0) + page.page.length, updatedAt: Date.now(), ...(page.isDone ? { cursor: undefined } : { cursor: page.continueCursor }) };
      if (progress) await ctx.db.patch(progress._id, update);
      else await ctx.db.insert("foundationMigrations", update);
    }
    return { processed: page.page.length, identified, cleaned, complete: page.isDone, cursor: page.isDone ? null : page.continueCursor, dryRun: args.dryRun };
  },
});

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
