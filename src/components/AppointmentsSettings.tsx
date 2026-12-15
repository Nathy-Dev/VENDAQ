"use client";

import { useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { CalendarDays, Check, Link2, RefreshCw, ShieldCheck, Trash2 } from "lucide-react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import type { Workspace } from "@/types/workspace";
import { buttonClass, Pill } from "./dashboard-ui";
import { LoadingRows, Notice, type Feedback } from "./WorkspaceFeedback";
import styles from "./FoundationWorkspace.module.css";

const weekdayNames = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

type ServiceDraft = {
  name: string;
  durationMinutes: string;
  bufferMinutes: string;
  locationType: "in_person" | "phone" | "video";
  locationDetail: string;
  requiresApproval: boolean;
  isActive: boolean;
};

type WindowDraft = { enabled: boolean; start: string; end: string };
type AppointmentSettingsData = FunctionReturnType<typeof api.appointments.settings>;

function emptyService(): ServiceDraft {
  return { name: "", durationMinutes: "30", bufferMinutes: "0", locationType: "in_person", locationDetail: "", requiresApproval: false, isActive: true };
}

function minutesToClock(value: number): string {
  const hour = Math.floor(value / 60);
  const minute = value % 60;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function clockToMinutes(value: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return hour * 60 + minute;
}

function defaultWindows(): WindowDraft[] {
  return weekdayNames.map((_, weekday) => ({
    enabled: weekday >= 1 && weekday <= 5,
    start: "09:00",
    end: "17:00",
  }));
}

export default function AppointmentsSettings({ workspace }: { workspace: Workspace }) {
  const settings = useQuery(api.appointments.settings, { businessId: workspace.businessId });
  if (settings === undefined) return <div className={styles.card}><LoadingRows label="Loading appointment settings" /></div>;
  return <AppointmentsForm workspace={workspace} settings={settings} />;
}

function AppointmentsForm({ workspace, settings }: { workspace: Workspace; settings: AppointmentSettingsData }) {
  const saveSettings = useMutation(api.appointments.saveSettings);
  const saveService = useMutation(api.appointments.saveService);
  const archiveService = useMutation(api.appointments.archiveService);
  const saveAvailability = useMutation(api.appointments.saveAvailability);
  const startConnect = useMutation(api.appointments.startGoogleConnect);
  const disconnect = useMutation(api.appointments.disconnectGoogle);
  const selectCalendar = useMutation(api.appointments.selectCalendar);
  const listCalendars = useAction(api.appointments.listCalendars);

  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [rules, setRules] = useState(() => ({
    minNotice: String(settings.rules.minNoticeMinutes),
    horizon: String(settings.rules.horizonDays),
    step: String(settings.rules.slotStepMinutes),
    maxPerDay: String(settings.rules.maxPerDay),
    autoConfirm: settings.rules.autoConfirm,
    reminders: settings.rules.remindersEnabled,
  }));
  const [windows, setWindows] = useState<WindowDraft[]>(() => {
    const next = defaultWindows().map((entry) => ({ ...entry, enabled: false }));
    for (const window of settings.availability) {
      if (window.weekday < 0 || window.weekday > 6) continue;
      next[window.weekday] = { enabled: true, start: minutesToClock(window.startMinute), end: minutesToClock(window.endMinute) };
    }
    return next;
  });
  const [serviceDraft, setServiceDraft] = useState<ServiceDraft>(emptyService);
  const [editingServiceId, setEditingServiceId] = useState<Id<"bookingServices"> | null>(null);
  const [calendars, setCalendars] = useState<Array<{ id: string; summary: string; primary: boolean; accessRole: string }> | null>(null);
  const googleResult = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("google") : null;
  const googleError = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("google_error") : null;

  const availabilityWindows = windows.flatMap((entry, weekday) => {
    if (!entry.enabled) return [];
    const startMinute = clockToMinutes(entry.start);
    const endMinute = clockToMinutes(entry.end);
    if (startMinute === null || endMinute === null || endMinute <= startMinute) return [];
    return [{ weekday, startMinute, endMinute }];
  });
  const availabilityValid = windows.every((entry) => {
    if (!entry.enabled) return true;
    const startMinute = clockToMinutes(entry.start);
    const endMinute = clockToMinutes(entry.end);
    return startMinute !== null && endMinute !== null && endMinute > startMinute;
  });

  async function run(operation: () => Promise<unknown>, success: string) {
    if (busy || workspace.readOnly) return;
    setBusy(true);
    setFeedback(null);
    try { await operation(); setFeedback({ text: success }); }
    catch (error) {
      const code = typeof error === "object" && error !== null && "data" in error ? String((error.data as { code?: unknown }).code ?? "") : "";
      const messages: Record<string, string> = {
        GOOGLE_CALENDAR_NOT_CONNECTED: "Connect Google Calendar first.",
        GOOGLE_CALENDAR_NOT_CONFIGURED: "Google Calendar is not configured on this deployment yet.",
        BOOKING_SETUP_INCOMPLETE: "Add at least one active service and weekly availability before switching on booking.",
        BILLING_UPGRADE_REQUIRED: "Appointment automation needs an active automation plan.",
        INVALID_BOOKING_AVAILABILITY: "Check that each open day ends after it starts and windows do not overlap.",
        INVALID_BOOKING_SERVICE: "Check the service name, duration, and buffer.",
      };
      setFeedback({ text: messages[code] ?? "We couldn't save these appointment settings. Please try again.", error: true });
    } finally { setBusy(false); }
  }

  function chooseService(id: Id<"bookingServices">) {
    const service = settings?.services.find((entry) => entry.id === id);
    if (!service) return;
    setEditingServiceId(id);
    setServiceDraft({
      name: service.name,
      durationMinutes: String(service.durationMinutes),
      bufferMinutes: String(service.bufferMinutes),
      locationType: service.locationType,
      locationDetail: service.locationDetail ?? "",
      requiresApproval: service.requiresApproval,
      isActive: service.isActive,
    });
  }

  async function submitService() {
    const durationMinutes = Number(serviceDraft.durationMinutes);
    const bufferMinutes = Number(serviceDraft.bufferMinutes);
    if (serviceDraft.name.trim().length < 2 || !Number.isInteger(durationMinutes) || durationMinutes < 5 || durationMinutes > 480 || !Number.isInteger(bufferMinutes) || bufferMinutes < 0 || bufferMinutes > 120) {
      setFeedback({ text: "Enter a service name and a duration between 5 and 480 minutes.", error: true });
      return;
    }
    await run(() => saveService({
      businessId: workspace.businessId,
      ...(editingServiceId ? { serviceId: editingServiceId } : {}),
      name: serviceDraft.name.trim(),
      durationMinutes,
      bufferMinutes,
      locationType: serviceDraft.locationType,
      ...(serviceDraft.locationDetail.trim() ? { locationDetail: serviceDraft.locationDetail.trim() } : {}),
      requiresApproval: serviceDraft.requiresApproval,
      isActive: serviceDraft.isActive,
    }), editingServiceId ? "Service updated." : "Service added.");
    setServiceDraft(emptyService());
    setEditingServiceId(null);
  }

  const google = settings.integration;
  const connected = google?.state === "connected";

  return (
    <>
      <section className={styles.card}>
        <div className={styles.sectionHeading}><div><h2>Appointment booking</h2><p>Customers book inside WhatsApp. Pipelixr checks the calendar, confirms inside your rules, and sends reminders.</p></div><Pill tone={settings.enabled ? "positive" : "neutral"}>{settings.enabled ? "On" : "Off"}</Pill></div>
        {googleResult === "connected" && <div className={styles.infoBanner}><Check size={17} /><span>Google Calendar connected. Choose the calendar Pipelixr should read and write.</span></div>}
        {googleResult === "error" && <div className={styles.infoBanner}><ShieldCheck size={17} /><span>Google Calendar was not connected{googleError ? ` (${googleError.replaceAll("_", " ").toLowerCase()})` : ""}. Try again.</span></div>}
        <dl className={styles.profileDetails}>
          <div><dt>Google Calendar</dt><dd>{connected ? `Connected${google?.accountEmail ? ` · ${google.accountEmail}` : ""}` : google?.state === "error" ? "Needs attention" : "Not connected"}</dd></div>
          <div><dt>Calendar</dt><dd>{connected ? google?.calendarName || google?.calendarId : "None"}</dd></div>
          <div><dt>Services</dt><dd>{settings.services.length}</dd></div>
          <div><dt>Weekly windows</dt><dd>{settings.availability.length}</dd></div>
        </dl>
        {!settings.googleConfigured && <p className={styles.helper}>Google Calendar is not configured for this deployment. Add the Google OAuth credentials and enable the integration before connecting.</p>}
        {google?.lastError && <p className={styles.helper}>Last Google error: {google.lastError.replaceAll("_", " ").toLowerCase()}. Reconnect if it persists.</p>}
        {!workspace.readOnly && <div className={styles.actions}>
          {!connected && <button className={buttonClass.primary} disabled={busy || !settings.googleConfigured} onClick={() => void run(async () => {
            const result = await startConnect({ businessId: workspace.businessId });
            window.location.href = result.url;
          }, "Redirecting to Google…")}><Link2 size={14} />Connect Google Calendar</button>}
          {connected && <button className={buttonClass.secondary} disabled={busy} onClick={() => void run(async () => {
            setCalendars(await listCalendars({ businessId: workspace.businessId }));
          }, "Calendars refreshed.")}><RefreshCw size={14} />Load calendars</button>}
          {connected && <button className={buttonClass.danger} disabled={busy} onClick={() => void run(() => disconnect({ businessId: workspace.businessId }), "Google Calendar disconnected. Booking is unavailable until you reconnect.")}>Disconnect</button>}
        </div>}
        {calendars && connected && <div className={styles.stack}>
          {calendars.length === 0 ? <p className={styles.helper}>No writable calendars were returned.</p> : <ul className={styles.detailList}>{calendars.map((calendar) => <li key={calendar.id}>
            <div className={styles.detailItemMain}><strong>{calendar.summary}{calendar.primary ? " (primary)" : ""}</strong><span>{calendar.accessRole === "owner" ? "You own this calendar" : "Shared with you — invitations may be blocked"}</span></div>
            <div className={styles.detailItemActions}><button className={buttonClass.secondary} disabled={busy || calendar.id === google?.calendarId} onClick={() => void run(() => selectCalendar({ businessId: workspace.businessId, calendarId: calendar.id, calendarName: calendar.summary }), "Calendar selected.")}>{calendar.id === google?.calendarId ? "Selected" : "Use this calendar"}</button></div>
          </li>)}</ul>}
          <p className={styles.helper}>Google only lets the calendar&apos;s owner invite guests. Bookings work on a shared calendar, but customer invitations are sent from a calendar you own.</p>
        </div>}
        <Notice feedback={feedback} />
      </section>

      <section className={styles.card}>
        <div className={styles.sectionHeading}><div><h2>Services</h2><p>Each service has its own duration and clean-up buffer.</p></div></div>
        {settings.services.length === 0 ? <p className={styles.helper}>Add the first service to start taking bookings.</p> : <ul className={styles.detailList}>{settings.services.map((service) => <li key={service.id}>
          <div className={styles.detailItemMain}><strong>{service.name}</strong><span>{service.durationMinutes} min{service.bufferMinutes ? ` + ${service.bufferMinutes} min buffer` : ""} · {service.locationType.replaceAll("_", " ")}{service.requiresApproval ? " · owner approval" : ""}{service.isActive ? "" : " · archived"}</span></div>
          {!workspace.readOnly && <div className={styles.detailItemActions}>
            <button className={buttonClass.ghost} disabled={busy} onClick={() => chooseService(service.id)}>Edit</button>
            <button className={buttonClass.ghost} disabled={busy} onClick={() => void run(() => archiveService({ businessId: workspace.businessId, serviceId: service.id }), service.isActive ? "Service archived. Existing appointments are unaffected." : "Service removed.")}><Trash2 size={13} />{service.isActive ? "Archive" : "Remove"}</button>
          </div>}
        </li>)}</ul>}
        {!workspace.readOnly && <form className={styles.form} onSubmit={(event) => { event.preventDefault(); void submitService(); }}>
          <div className={styles.formGrid}>
            <label className={styles.field}>Service name<input className={styles.input} value={serviceDraft.name} maxLength={80} disabled={busy} onChange={(event) => setServiceDraft({ ...serviceDraft, name: event.target.value })} required /></label>
            <label className={styles.field}>Duration (minutes)<input className={styles.input} type="number" min="5" max="480" step="5" value={serviceDraft.durationMinutes} disabled={busy} onChange={(event) => setServiceDraft({ ...serviceDraft, durationMinutes: event.target.value })} required /></label>
            <label className={styles.field}>Buffer after (minutes)<input className={styles.input} type="number" min="0" max="120" step="5" value={serviceDraft.bufferMinutes} disabled={busy} onChange={(event) => setServiceDraft({ ...serviceDraft, bufferMinutes: event.target.value })} /></label>
            <label className={styles.field}>Where<select className={styles.input} value={serviceDraft.locationType} disabled={busy} onChange={(event) => setServiceDraft({ ...serviceDraft, locationType: event.target.value as ServiceDraft["locationType"] })}><option value="in_person">In person</option><option value="phone">Phone call</option><option value="video">Video call</option></select></label>
          </div>
          {serviceDraft.locationType === "in_person" && <label className={styles.field}>Address or instructions<input className={styles.input} value={serviceDraft.locationDetail} maxLength={200} disabled={busy} onChange={(event) => setServiceDraft({ ...serviceDraft, locationDetail: event.target.value })} /></label>}
          <label className={styles.checkLabel}><input type="checkbox" checked={serviceDraft.requiresApproval} disabled={busy} onChange={(event) => setServiceDraft({ ...serviceDraft, requiresApproval: event.target.checked })} />Require owner approval before confirming</label>
          <label className={styles.checkLabel}><input type="checkbox" checked={serviceDraft.isActive} disabled={busy} onChange={(event) => setServiceDraft({ ...serviceDraft, isActive: event.target.checked })} />Available for new bookings</label>
          <div className={styles.formFooter}>
            {editingServiceId && <button type="button" className={buttonClass.ghost} disabled={busy} onClick={() => { setEditingServiceId(null); setServiceDraft(emptyService()); }}>Cancel edit</button>}
            <button type="submit" className={buttonClass.primary} disabled={busy}>{editingServiceId ? "Save service" : "Add service"}</button>
          </div>
        </form>}
      </section>

      <section className={styles.card}>
        <div className={styles.sectionHeading}><div><h2>Weekly availability</h2><p>The local hours Pipelixr may offer. Google Calendar busy times are excluded automatically.</p></div><CalendarDays size={18} /></div>
        <div className={styles.stack}>
          {windows.map((entry, weekday) => <div key={weekdayNames[weekday]} className={styles.availabilityRow}>
            <label className={styles.checkLabel}><input type="checkbox" checked={entry.enabled} disabled={busy || workspace.readOnly} onChange={(event) => setWindows(windows.map((value, index) => index === weekday ? { ...value, enabled: event.target.checked } : value))} />{weekdayNames[weekday]}</label>
            <input className={styles.input} type="time" value={entry.start} disabled={busy || workspace.readOnly || !entry.enabled} onChange={(event) => setWindows(windows.map((value, index) => index === weekday ? { ...value, start: event.target.value } : value))} />
            <span>to</span>
            <input className={styles.input} type="time" value={entry.end} disabled={busy || workspace.readOnly || !entry.enabled} onChange={(event) => setWindows(windows.map((value, index) => index === weekday ? { ...value, end: event.target.value } : value))} />
          </div>)}
        </div>
        {!availabilityValid && <p className={styles.helper}>Each open day needs an end time after its start time.</p>}
        {!workspace.readOnly && <div className={styles.formFooter}><button type="button" className={buttonClass.primary} disabled={busy || !availabilityValid} onClick={() => void run(() => saveAvailability({ businessId: workspace.businessId, windows: availabilityWindows }), "Weekly availability saved.")}>Save availability</button></div>}
      </section>

      <section className={styles.card}>
        <div className={styles.sectionHeading}><div><h2>Booking rules</h2><p>Booking stays inside these limits. Customers never see a time outside them.</p></div></div>
        <form className={styles.form} onSubmit={(event) => {
          event.preventDefault();
          const minNotice = Number(rules.minNotice);
          const horizon = Number(rules.horizon);
          const step = Number(rules.step);
          const maxPerDay = Number(rules.maxPerDay);
          if (![minNotice, horizon, step, maxPerDay].every(Number.isInteger) || minNotice < 0 || horizon < 1 || horizon > 180 || step < 0 || step > 240 || maxPerDay < 1 || maxPerDay > 100) {
            setFeedback({ text: "Check the booking limits and try again.", error: true });
            return;
          }
          void run(() => saveSettings({
            businessId: workspace.businessId,
            enabled: settings.enabled,
            minNoticeMinutes: minNotice,
            horizonDays: horizon,
            slotStepMinutes: step,
            maxPerDay,
            autoConfirm: rules.autoConfirm,
            remindersEnabled: rules.reminders,
          }), "Booking rules saved.");
        }}>
          <div className={styles.formGrid}>
            <label className={styles.field}>Minimum notice (minutes)<input className={styles.input} type="number" min="0" max="10080" step="15" value={rules.minNotice} disabled={busy || workspace.readOnly} onChange={(event) => setRules({ ...rules, minNotice: event.target.value })} /></label>
            <label className={styles.field}>Book up to (days ahead)<input className={styles.input} type="number" min="1" max="180" step="1" value={rules.horizon} disabled={busy || workspace.readOnly} onChange={(event) => setRules({ ...rules, horizon: event.target.value })} /></label>
            <label className={styles.field}>Slot interval (0 = service length)<input className={styles.input} type="number" min="0" max="240" step="5" value={rules.step} disabled={busy || workspace.readOnly} onChange={(event) => setRules({ ...rules, step: event.target.value })} /></label>
            <label className={styles.field}>Maximum appointments per day<input className={styles.input} type="number" min="1" max="100" step="1" value={rules.maxPerDay} disabled={busy || workspace.readOnly} onChange={(event) => setRules({ ...rules, maxPerDay: event.target.value })} /></label>
          </div>
          <label className={styles.checkLabel}><input type="checkbox" checked={rules.autoConfirm} disabled={busy || workspace.readOnly} onChange={(event) => setRules({ ...rules, autoConfirm: event.target.checked })} />Confirm automatically when the slot is free and inside these rules</label>
          <label className={styles.checkLabel}><input type="checkbox" checked={rules.reminders} disabled={busy || workspace.readOnly} onChange={(event) => setRules({ ...rules, reminders: event.target.checked })} />Send WhatsApp reminders at 2 hours, 1 hour, 30 minutes, and 10 minutes</label>
          <div className={styles.infoBanner}><ShieldCheck size={17} /><span>Pipelixr sends every booking reply itself, so reminders and confirmations reach the customer on WhatsApp even when Google device notifications depend on their own settings.</span></div>
          {!workspace.readOnly && <div className={styles.formFooter}>
            <button type="button" className={buttonClass.ghost} disabled={busy || !settings.enabled} onClick={() => void run(() => saveSettings({
              businessId: workspace.businessId,
              enabled: false,
              minNoticeMinutes: Number(rules.minNotice),
              horizonDays: Number(rules.horizon),
              slotStepMinutes: Number(rules.step),
              maxPerDay: Number(rules.maxPerDay),
              autoConfirm: rules.autoConfirm,
              remindersEnabled: rules.reminders,
            }), "Appointment booking switched off. Existing appointments are kept.")}>Turn booking off</button>
            <button type="button" className={buttonClass.secondary} disabled={busy || settings.enabled || !connected || settings.services.length === 0 || settings.availability.length === 0} onClick={() => void run(() => saveSettings({
              businessId: workspace.businessId,
              enabled: true,
              minNoticeMinutes: Number(rules.minNotice),
              horizonDays: Number(rules.horizon),
              slotStepMinutes: Number(rules.step),
              maxPerDay: Number(rules.maxPerDay),
              autoConfirm: rules.autoConfirm,
              remindersEnabled: rules.reminders,
            }), "Appointment booking is on.")}>Turn booking on</button>
            <button type="submit" className={buttonClass.primary} disabled={busy}>Save rules</button>
          </div>}
        </form>
        <Notice feedback={feedback} />
      </section>
    </>
  );
}
