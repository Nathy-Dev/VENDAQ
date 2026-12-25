"use client";

import Link from "next/link";
import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { CalendarClock, CalendarDays, Check, CheckCheck, Link2, RefreshCw, ShieldAlert, X } from "lucide-react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import type { Workspace } from "@/types/workspace";
import { buttonClass, EmptyState, Pill } from "./dashboard-ui";
import { ConfirmDialog, LoadingRows, Notice, type Feedback } from "./WorkspaceFeedback";
import styles from "./FoundationWorkspace.module.css";

type AgendaRow = {
  id: Id<"appointments">;
  customerId: Id<"customers">;
  conversationId: Id<"conversations"> | null;
  customerName: string;
  customerPhone: string;
  customerEmail: string | null;
  serviceName: string;
  startAt: number;
  endAt: number;
  state: "pending_approval" | "confirmed" | "cancelled_by_customer" | "cancelled_by_owner" | "completed" | "no_show";
  source: "assistant" | "owner";
  googleSyncState: "pending" | "synced" | "failed" | "skipped";
  googleSyncError: string | null;
  lastNoticeError: string | null;
  createdAt: number;
};

function appointmentLabel(at: number, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone, weekday: "short", day: "numeric", month: "short",
      hour: "2-digit", minute: "2-digit", hour12: true,
    }).format(new Date(at));
  } catch {
    return new Date(at).toISOString();
  }
}

function stateLabel(state: AgendaRow["state"]): string {
  return {
    pending_approval: "Awaiting approval",
    confirmed: "Confirmed",
    cancelled_by_customer: "Cancelled by customer",
    cancelled_by_owner: "Cancelled by you",
    completed: "Completed",
    no_show: "No show",
  }[state];
}

function syncLabel(row: AgendaRow): string | null {
  if (row.googleSyncState === "failed") return `Calendar sync failed${row.googleSyncError ? `: ${row.googleSyncError.replaceAll("_", " ").toLowerCase()}` : ""}`;
  if (row.googleSyncState === "pending") return "Calendar sync pending";
  if (row.lastNoticeError) return `Customer notice not delivered: ${row.lastNoticeError.replaceAll("_", " ").toLowerCase()}`;
  return null;
}

export default function AppointmentsPanel({ workspace }: { workspace: Workspace }) {
  const agenda = useQuery(api.appointments.agenda, { businessId: workspace.businessId });

  if (agenda === undefined) return <div className={styles.card}><LoadingRows label="Loading appointments" /></div>;

  return <div className={styles.stack}>
    {!agenda.enabled && <div className={styles.infoBanner}><CalendarDays size={18} aria-hidden="true" /><span><strong>Appointment booking is off.</strong> Add services, weekly hours, and connect Google Calendar to let customers book in WhatsApp. <Link href="/settings?section=appointments">Set up appointments</Link>.</span></div>}
    {agenda.enabled && (!agenda.integration || agenda.integration.state !== "connected") && <div className={styles.infoBanner}><ShieldAlert size={18} aria-hidden="true" /><span>Google Calendar is not connected. Pipelixr will not offer or confirm any time until it is reconnected. <Link href="/settings?section=appointments">Open appointment settings</Link>.</span></div>}
    <div className={styles.metrics}>
      <div className={styles.metric}><strong>{agenda.pending.length}</strong><span>Awaiting your approval</span></div>
      <div className={styles.metric}><strong>{agenda.upcoming.length}</strong><span>Upcoming confirmed</span></div>
    </div>

    <section className={styles.card} aria-labelledby="pending-appointments">
      <div className={styles.sectionHeading}><div><h2 id="pending-appointments">Awaiting approval</h2><p>Bookings that need a decision before the customer is confirmed.</p></div><CalendarClock size={18} aria-hidden="true" /></div>
      {agenda.pending.length === 0 ? <EmptyState icon={CheckCheck} title="Nothing waiting" description="Bookings that require your approval appear here." /> :
        <ul className={styles.detailList}>{agenda.pending.map((row) => <AppointmentRow key={row.id} row={row} timezone={agenda.timezone} workspace={workspace} pending />)}</ul>}
    </section>

    <section className={styles.card} aria-labelledby="upcoming-appointments">
      <div className={styles.sectionHeading}><div><h2 id="upcoming-appointments">Upcoming</h2><p>Confirmed appointments, newest updates first.</p></div></div>
      {agenda.upcoming.length === 0 ? <EmptyState icon={CalendarDays} title="No upcoming appointments" description="Confirmed bookings appear here as customers book inside WhatsApp." /> :
        <ul className={styles.detailList}>{agenda.upcoming.map((row) => <AppointmentRow key={row.id} row={row} timezone={agenda.timezone} workspace={workspace} />)}</ul>}
    </section>

    <section className={styles.card} aria-labelledby="recent-appointments">
      <div className={styles.sectionHeading}><div><h2 id="recent-appointments">Recent</h2><p>Completed, no-show, and cancelled appointments.</p></div></div>
      {agenda.recent.length === 0 ? <EmptyState icon={CalendarClock} title="No appointment history yet" description="Past appointments appear here for reference." /> :
        <ul className={styles.detailList}>{agenda.recent.map((row) => <AppointmentRow key={row.id} row={row} timezone={agenda.timezone} workspace={workspace} past />)}</ul>}
    </section>
  </div>;
}

function AppointmentRow({ row, timezone, workspace, pending, past }: { row: AgendaRow; timezone: string; workspace: Workspace; pending?: boolean; past?: boolean }) {
  const approve = useMutation(api.appointments.approveAppointment);
  const decline = useMutation(api.appointments.declineAppointment);
  const cancel = useMutation(api.appointments.cancelAppointment);
  const complete = useMutation(api.appointments.completeAppointment);
  const noShow = useMutation(api.appointments.markNoShow);
  const retry = useMutation(api.appointments.retryGoogleSync);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [confirmation, setConfirmation] = useState<"decline" | "cancel" | "complete" | "no_show" | null>(null);
  const warning = syncLabel(row);

  async function execute(operation: () => Promise<unknown>, success: string) {
    if (busy || workspace.readOnly) return;
    setBusy(true); setFeedback(null);
    try { await operation(); setFeedback({ text: success }); setConfirmation(null); }
    catch { setFeedback({ text: "This appointment couldn't be updated. Refresh and try again.", error: true }); setConfirmation(null); }
    finally { setBusy(false); }
  }

  function confirmAction() {
    if (confirmation === "decline") void execute(() => decline({ businessId: workspace.businessId, appointmentId: row.id }), "Request declined. The customer has been told.");
    if (confirmation === "cancel") void execute(() => cancel({ businessId: workspace.businessId, appointmentId: row.id }), "Appointment cancelled. The customer has been told.");
    if (confirmation === "complete") void execute(() => complete({ businessId: workspace.businessId, appointmentId: row.id }), "Appointment marked complete.");
    if (confirmation === "no_show") void execute(() => noShow({ businessId: workspace.businessId, appointmentId: row.id }), "Appointment marked as a no-show.");
  }

  return <li>
    <div className={styles.detailItemMain}>
      <strong>{row.serviceName} · {appointmentLabel(row.startAt, timezone)}</strong>
      <span>{row.customerName}{row.customerEmail ? ` · ${row.customerEmail}` : ""}{row.source === "assistant" ? " · booked in chat" : ""}</span>
      {warning && <span className={styles.helper}>{warning}</span>}
    </div>
    <Pill tone={row.state === "confirmed" ? "positive" : row.state === "pending_approval" ? "neutral" : row.state === "no_show" ? "danger" : "neutral"}>{stateLabel(row.state)}</Pill>
    {!workspace.readOnly && !past && <div className={styles.detailItemActions}>
      {pending && <button className={buttonClass.primary} disabled={busy} onClick={() => void execute(() => approve({ businessId: workspace.businessId, appointmentId: row.id }), "Appointment confirmed. The customer has been told.")}><Check size={13} aria-hidden="true" />Approve</button>}
      {pending && <button className={buttonClass.danger} disabled={busy} onClick={() => setConfirmation("decline")}><X size={13} aria-hidden="true" />Decline</button>}
      {row.state === "confirmed" && <button className={buttonClass.ghost} disabled={busy} onClick={() => setConfirmation("complete")}>Complete</button>}
      {row.state === "confirmed" && <button className={buttonClass.ghost} disabled={busy} onClick={() => setConfirmation("no_show")}>No show</button>}
      {row.state === "confirmed" && <button className={buttonClass.ghost} disabled={busy} onClick={() => setConfirmation("cancel")}>Cancel</button>}
      {row.googleSyncState === "failed" && <button className={buttonClass.secondary} disabled={busy} onClick={() => void execute(() => retry({ businessId: workspace.businessId, appointmentId: row.id }), "Calendar sync retried.")}><RefreshCw size={13} aria-hidden="true" />Retry calendar sync</button>}
      {row.conversationId && <Link className={buttonClass.ghost} href={`/inbox?conversation=${row.conversationId}`}><Link2 size={13} aria-hidden="true" />Open chat</Link>}
    </div>}
    {feedback && <div className={styles.noticeOffset}><Notice feedback={feedback} /></div>}
    <ConfirmDialog
      open={!workspace.readOnly && confirmation !== null}
      onClose={() => setConfirmation(null)}
      onConfirm={confirmAction}
      busy={busy}
      danger={confirmation !== "complete"}
      title={confirmation === "decline" ? "Decline this booking?" : confirmation === "cancel" ? "Cancel this appointment?" : confirmation === "no_show" ? "Mark this as a no-show?" : "Mark this appointment complete?"}
      description={confirmation === "decline" ? "This cancels the request and tells the customer on WhatsApp. It does not create a calendar event." : confirmation === "cancel" ? "This cancels the appointment, removes it from Google Calendar, and tells the customer on WhatsApp." : confirmation === "no_show" ? "This records a no-show and stops future reminders. No customer message is sent." : "This marks the appointment as completed and stops future reminders. No customer message is sent."}
      confirmLabel={confirmation === "decline" ? "Decline booking" : confirmation === "cancel" ? "Cancel appointment" : confirmation === "no_show" ? "Mark no-show" : "Mark complete"}
    />
  </li>;
}
