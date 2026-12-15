"use client";

import { useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { CalendarDays, Check, Clock3, Link2, RefreshCw, ShieldCheck, Sparkles, Trash2 } from "lucide-react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import type { Workspace } from "@/types/workspace";
import { buttonClass } from "./dashboard-ui";
import { LoadingRows, type Feedback } from "./WorkspaceFeedback";
import { SettingsFeedback, SettingsCard, SettingsNote, SettingsPill, SettingsRow, Switch, settingsStyles as styles } from "./SettingsUI";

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
type FeedbackScope = (Feedback & { scope: "calendar" | "service" | "hours" | "rules" }) | null;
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
  if (settings === undefined) return <LoadingRows label="Loading appointment settings" />;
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
  const [feedback, setFeedback] = useState<FeedbackScope>(null);
  const [addingService, setAddingService] = useState(false);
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
  const openDays = windows.filter((entry) => entry.enabled).length;

  async function run(scope: NonNullable<FeedbackScope>["scope"], operation: () => Promise<unknown>, success: string) {
    if (busy || workspace.readOnly) return;
    setBusy(true);
    setFeedback(null);
    try { await operation(); setFeedback({ scope, text: success }); }
    catch (error) {
      const code = typeof error === "object" && error !== null && "data" in error ? String((error.data as { code?: unknown }).code ?? "") : "";
      const messages: Record<string, string> = {
        GOOGLE_CALENDAR_NOT_CONNECTED: "Connect Google Calendar first.",
        GOOGLE_CALENDAR_NOT_CONFIGURED: "Google Calendar isn't set up on this deployment yet.",
        BOOKING_SETUP_INCOMPLETE: "Add at least one service and your weekly hours before turning on booking.",
        BILLING_UPGRADE_REQUIRED: "Appointment booking needs an active automation plan.",
        INVALID_BOOKING_AVAILABILITY: "Check that each open day ends after it starts and windows don't overlap.",
        INVALID_BOOKING_SERVICE: "Check the service name, duration, and buffer.",
      };
      setFeedback({ scope, text: messages[code] ?? "We couldn't save these settings. Please try again.", error: true });
    } finally { setBusy(false); }
  }

  const scoped = (scope: NonNullable<FeedbackScope>["scope"]) => feedback?.scope === scope ? feedback : null;

  function chooseService(id: Id<"bookingServices">) {
    const service = settings?.services.find((entry) => entry.id === id);
    if (!service) return;
    setEditingServiceId(id);
    setAddingService(true);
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
      setFeedback({ scope: "service", text: "Enter a service name and a duration between 5 and 480 minutes.", error: true });
      return;
    }
    await run("service", () => saveService({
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
    setAddingService(false);
  }

  const google = settings.integration;
  const connected = google?.state === "connected";
  const setupReady = connected && settings.services.length > 0 && settings.availability.length > 0;

  return <div className={styles.stack}>
    <SettingsCard
      title="Appointment booking"
      description="Customers book a time inside WhatsApp. Pipelixr checks your calendar and confirms within your rules."
      icon={CalendarDays}
      action={<Switch
        label="Appointment booking"
        checked={settings.enabled}
        disabled={busy || workspace.readOnly || (!settings.enabled && !setupReady)}
        onChange={(value) => void run("calendar", () => saveSettings({
          businessId: workspace.businessId,
          enabled: value,
          minNoticeMinutes: Number(rules.minNotice),
          horizonDays: Number(rules.horizon),
          slotStepMinutes: Number(rules.step),
          maxPerDay: Number(rules.maxPerDay),
          autoConfirm: rules.autoConfirm,
          remindersEnabled: rules.reminders,
        }), value ? "Booking is on. Customers can book in WhatsApp." : "Booking is off. Existing appointments are kept.")}
      />}
    >
      {googleResult === "connected" && <SettingsNote icon={Check}>Google Calendar connected. Choose the calendar Pipelixr should use.</SettingsNote>}
      {googleResult === "error" && <SettingsNote tone="warning">Google Calendar wasn&apos;t connected{googleError ? ` (${googleError.replaceAll("_", " ").toLowerCase()})` : ""}. Try again.</SettingsNote>}
      <div>
        <SettingsRow
          title="Google Calendar"
          description={connected ? (google?.accountEmail ?? undefined) : "Needed to check availability and avoid double-booking."}
          control={<SettingsPill dot tone={connected ? "positive" : google?.state === "error" ? "danger" : "neutral"}>{connected ? "Connected" : google?.state === "error" ? "Needs attention" : "Not connected"}</SettingsPill>}
        />
        {connected && <SettingsRow title="Calendar" control={<span className={styles.rowValue}>{google?.calendarName || google?.calendarId}</span>} />}
        <SettingsRow title="Services" control={<span className={styles.rowValue}>{settings.services.length}</span>} />
        <SettingsRow title="Open days each week" control={<span className={styles.rowValue}>{settings.availability.length}</span>} />
      </div>
      {!settings.googleConfigured && <SettingsNote tone="warning">Google Calendar isn&apos;t configured for this deployment yet. Ask your administrator to enable it.</SettingsNote>}
      {google?.lastError && <SettingsNote tone="warning">Google last reported a problem ({google.lastError.replaceAll("_", " ").toLowerCase()}). Reconnect if it continues.</SettingsNote>}

      {!connected && <div className={styles.cardFooter}>
        <button className={buttonClass.primary} disabled={busy || !settings.googleConfigured || workspace.readOnly} onClick={() => void run("calendar", async () => {
          const result = await startConnect({ businessId: workspace.businessId });
          window.location.href = result.url;
        }, "Redirecting to Google…")}><Link2 size={14} aria-hidden="true" />Connect Google Calendar</button>
      </div>}
      {connected && <div className={styles.cardFooter}>
        <button className={buttonClass.secondary} disabled={busy} onClick={() => void run("calendar", async () => {
          setCalendars(await listCalendars({ businessId: workspace.businessId }));
        }, "Calendars refreshed.")}><RefreshCw size={14} aria-hidden="true" />Refresh calendars</button>
        <button className={buttonClass.danger} disabled={busy || workspace.readOnly} onClick={() => void run("calendar", () => disconnect({ businessId: workspace.businessId }), "Google Calendar disconnected. Booking is off until you reconnect.")}>Disconnect</button>
      </div>}

      {calendars && connected && (calendars.length === 0 ? <p className={styles.muted}>No writable calendars were returned.</p> : <ul className={styles.detailList} style={{ marginTop: 6 }}>
        {calendars.map((calendar) => <li key={calendar.id}>
          <div className={styles.detailMain}><strong>{calendar.summary}{calendar.primary ? " (primary)" : ""}</strong><span>{calendar.accessRole === "owner" ? "You own this calendar" : "Shared with you — invitations may be blocked"}</span></div>
          <div className={styles.detailActions}><button className={buttonClass.secondary} disabled={busy || calendar.id === google?.calendarId} onClick={() => void run("calendar", () => selectCalendar({ businessId: workspace.businessId, calendarId: calendar.id, calendarName: calendar.summary }), "Calendar selected.")}>{calendar.id === google?.calendarId ? "Selected" : "Use this calendar"}</button></div>
        </li>)}
      </ul>)}
      {connected && calendars && <p className={styles.fieldHelp}>Google only lets a calendar&apos;s owner invite guests. Booking works on a shared calendar, but invites are sent from a calendar you own.</p>}
      <SettingsFeedback feedback={scoped("calendar")} />
    </SettingsCard>

    <SettingsCard
      title="Services"
      description="Each service has its own length and clean-up time."
      icon={Sparkles}
      action={!workspace.readOnly ? <button type="button" className={buttonClass.secondary} onClick={() => { setAddingService((value) => !value); if (addingService) { setEditingServiceId(null); setServiceDraft(emptyService()); } }} disabled={busy}>{addingService ? "Close" : "Add service"}</button> : undefined}
    >
      {settings.services.length === 0 ? <p className={styles.muted}>Add your first service to start taking bookings.</p> : <ul className={styles.detailList}>{settings.services.map((service) => <li key={service.id}>
        <div className={styles.detailMain}><strong>{service.name}</strong><span>{service.durationMinutes} min{service.bufferMinutes ? ` + ${service.bufferMinutes} min buffer` : ""} · {service.locationType.replaceAll("_", " ")}{service.requiresApproval ? " · needs your approval" : ""}{service.isActive ? "" : " · archived"}</span></div>
        {!workspace.readOnly && <div className={styles.detailActions}>
          <button className={buttonClass.ghost} disabled={busy} onClick={() => chooseService(service.id)}>Edit</button>
          <button className={buttonClass.ghost} disabled={busy} onClick={() => void run("service", () => archiveService({ businessId: workspace.businessId, serviceId: service.id }), service.isActive ? "Service archived. Existing appointments are unaffected." : "Service removed.")}><Trash2 size={13} aria-hidden="true" />{service.isActive ? "Archive" : "Remove"}</button>
        </div>}
      </li>)}</ul>}
      {addingService && !workspace.readOnly && <form className={styles.form} style={{ marginTop: 14 }} onSubmit={(event) => { event.preventDefault(); void submitService(); }}>
        <div className={styles.fieldGrid}>
          <label className={styles.field}>Service name<input className={styles.input} value={serviceDraft.name} maxLength={80} disabled={busy} onChange={(event) => setServiceDraft({ ...serviceDraft, name: event.target.value })} required /></label>
          <label className={styles.field}>Where<select className={styles.input} value={serviceDraft.locationType} disabled={busy} onChange={(event) => setServiceDraft({ ...serviceDraft, locationType: event.target.value as ServiceDraft["locationType"] })}><option value="in_person">In person</option><option value="phone">Phone call</option><option value="video">Video call</option></select></label>
          <label className={styles.field}>Length (minutes)<input className={styles.input} type="number" min="5" max="480" step="5" value={serviceDraft.durationMinutes} disabled={busy} onChange={(event) => setServiceDraft({ ...serviceDraft, durationMinutes: event.target.value })} required /></label>
          <label className={styles.field}>Clean-up after (minutes)<input className={styles.input} type="number" min="0" max="120" step="5" value={serviceDraft.bufferMinutes} disabled={busy} onChange={(event) => setServiceDraft({ ...serviceDraft, bufferMinutes: event.target.value })} /></label>
          {serviceDraft.locationType === "in_person" && <label className={`${styles.field} ${styles.fullWidth}`}>Address or directions<input className={styles.input} value={serviceDraft.locationDetail} maxLength={200} disabled={busy} onChange={(event) => setServiceDraft({ ...serviceDraft, locationDetail: event.target.value })} /></label>}
        </div>
        <SettingsRow title="Approve each booking" description="Confirm only after you review it." control={<Switch label="Approve each booking" checked={serviceDraft.requiresApproval} onChange={(value) => setServiceDraft({ ...serviceDraft, requiresApproval: value })} />} />
        <SettingsRow title="Available for new bookings" control={<Switch label="Available for new bookings" checked={serviceDraft.isActive} onChange={(value) => setServiceDraft({ ...serviceDraft, isActive: value })} />} />
        <div className={styles.cardFooter} style={{ marginTop: 0 }}>
          {editingServiceId && <button type="button" className={buttonClass.ghost} disabled={busy} onClick={() => { setEditingServiceId(null); setServiceDraft(emptyService()); setAddingService(false); }}>Cancel</button>}
          <button type="submit" className={buttonClass.primary} disabled={busy}>{editingServiceId ? "Save service" : "Add service"}</button>
        </div>
      </form>}
      <SettingsFeedback feedback={scoped("service")} />
    </SettingsCard>

    <SettingsCard title="Weekly hours" description="The local hours customers can book. Busy times in Google Calendar are excluded automatically." icon={Clock3}>
      <div className={styles.week}>
        {windows.map((entry, weekday) => <div key={weekdayNames[weekday]} className={styles.dayRow} data-open={entry.enabled}>
          <label className={styles.dayToggle}>
            <Switch label={weekdayNames[weekday]} checked={entry.enabled} disabled={busy || workspace.readOnly} onChange={(value) => setWindows(windows.map((item, index) => index === weekday ? { ...item, enabled: value } : item))} />
            <span>{weekdayNames[weekday]}</span>
          </label>
          <div className={styles.dayTimes}>
            <input className={styles.timeInput} type="time" aria-label={`${weekdayNames[weekday]} start`} value={entry.start} disabled={busy || workspace.readOnly || !entry.enabled} onChange={(event) => setWindows(windows.map((item, index) => index === weekday ? { ...item, start: event.target.value } : item))} />
            <span className={styles.dayDash}>to</span>
            <input className={styles.timeInput} type="time" aria-label={`${weekdayNames[weekday]} end`} value={entry.end} disabled={busy || workspace.readOnly || !entry.enabled} onChange={(event) => setWindows(windows.map((item, index) => index === weekday ? { ...item, end: event.target.value } : item))} />
          </div>
        </div>)}
      </div>
      {!availabilityValid && <SettingsNote tone="warning">Each open day needs an end time after its start time.</SettingsNote>}
      <div className={styles.cardFooter}>
        <button type="button" className={buttonClass.primary} disabled={busy || workspace.readOnly || !availabilityValid} onClick={() => void run("hours", () => saveAvailability({ businessId: workspace.businessId, windows: availabilityWindows }), "Weekly hours saved.")}>Save hours</button>
        <span className={styles.fieldHelp}>{openDays === 0 ? "All days are closed right now." : `${openDays} open ${openDays === 1 ? "day" : "days"} each week.`}</span>
      </div>
      <SettingsFeedback feedback={scoped("hours")} />
    </SettingsCard>

    <SettingsCard title="Booking rules" description="Booking stays inside these limits. Customers never see a time outside them." icon={ShieldCheck}>
      <form className={styles.form} onSubmit={(event) => {
        event.preventDefault();
        const minNotice = Number(rules.minNotice);
        const horizon = Number(rules.horizon);
        const step = Number(rules.step);
        const maxPerDay = Number(rules.maxPerDay);
        if (![minNotice, horizon, step, maxPerDay].every(Number.isInteger) || minNotice < 0 || horizon < 1 || horizon > 180 || step < 0 || step > 240 || maxPerDay < 1 || maxPerDay > 100) {
          setFeedback({ scope: "rules", text: "Check the booking limits and try again.", error: true });
          return;
        }
        void run("rules", () => saveSettings({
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
        <div className={styles.fieldGrid}>
          <label className={styles.field}>Shortest notice (minutes)<input className={styles.input} type="number" min="0" max="10080" step="15" value={rules.minNotice} disabled={busy || workspace.readOnly} onChange={(event) => setRules({ ...rules, minNotice: event.target.value })} /></label>
          <label className={styles.field}>Book up to (days ahead)<input className={styles.input} type="number" min="1" max="180" step="1" value={rules.horizon} disabled={busy || workspace.readOnly} onChange={(event) => setRules({ ...rules, horizon: event.target.value })} /></label>
          <label className={styles.field}>Slot interval (0 = service length)<input className={styles.input} type="number" min="0" max="240" step="5" value={rules.step} disabled={busy || workspace.readOnly} onChange={(event) => setRules({ ...rules, step: event.target.value })} /></label>
          <label className={styles.field}>Most appointments per day<input className={styles.input} type="number" min="1" max="100" step="1" value={rules.maxPerDay} disabled={busy || workspace.readOnly} onChange={(event) => setRules({ ...rules, maxPerDay: event.target.value })} /></label>
        </div>
        <SettingsRow title="Confirm automatically" description="When the slot is free and inside these rules." control={<Switch label="Confirm automatically" checked={rules.autoConfirm} disabled={busy || workspace.readOnly} onChange={(value) => setRules({ ...rules, autoConfirm: value })} />} />
        <SettingsRow title="Send reminders" description="2 hours, 1 hour, 30 minutes, and 10 minutes before." control={<Switch label="Send reminders" checked={rules.reminders} disabled={busy || workspace.readOnly} onChange={(value) => setRules({ ...rules, reminders: value })} />} />
        <SettingsNote icon={ShieldCheck}>Pipelixr sends every confirmation and reminder through WhatsApp, so customers see them even if Google notifications are off.</SettingsNote>
        <div className={styles.cardFooter} style={{ marginTop: 0 }}>
          <button type="submit" className={buttonClass.primary} disabled={busy || workspace.readOnly}>Save rules</button>
          {settings.enabled && <button type="button" className={buttonClass.ghost} disabled={busy || workspace.readOnly} onClick={() => void run("rules", () => saveSettings({
            businessId: workspace.businessId,
            enabled: false,
            minNoticeMinutes: Number(rules.minNotice),
            horizonDays: Number(rules.horizon),
            slotStepMinutes: Number(rules.step),
            maxPerDay: Number(rules.maxPerDay),
            autoConfirm: rules.autoConfirm,
            remindersEnabled: rules.reminders,
          }), "Booking is off. Existing appointments are kept.")}>Turn booking off</button>}
        </div>
        <SettingsFeedback feedback={scoped("rules")} />
      </form>
    </SettingsCard>
  </div>;
}
