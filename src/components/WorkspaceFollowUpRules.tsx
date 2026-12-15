"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { Clock3 } from "lucide-react";
import { api } from "../../convex/_generated/api";
import type { FollowUpSettingsData, Workspace } from "@/types/workspace";
import { buttonClass } from "./dashboard-ui";
import { LoadingRows, type Feedback } from "./WorkspaceFeedback";
import { SettingsFeedback, SettingsCard, SettingsNote, SettingsRow, Switch, settingsStyles as styles } from "./SettingsUI";

export default function FollowUpRules({ workspace }: { workspace: Workspace }) {
  const settings = useQuery(api.followUps.settings, { businessId: workspace.businessId });
  if (settings === undefined) return <LoadingRows label="Loading follow-up rules" />;
  return <RulesForm workspace={workspace} settings={settings} />;
}

function RulesForm({ workspace, settings }: { workspace: Workspace; settings: FollowUpSettingsData }) {
  const update = useMutation(api.followUps.updateSettings);
  const [form, setForm] = useState(settings);
  const [cooldown, setCooldown] = useState(String(settings.cooldownMinutes));
  const [dailyCap, setDailyCap] = useState(String(settings.dailyCap));
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);
  function field<Key extends keyof FollowUpSettingsData>(key: Key, value: FollowUpSettingsData[Key]) { setForm((current) => ({ ...current, [key]: value })); }

  return <div className={styles.stack}>
    <SettingsCard title="Follow-up rules" description="Gentle reminders, at the right time. You still send every message yourself." icon={Clock3}>
      <form className={styles.form} onSubmit={async (event) => {
        event.preventDefault();
        if (busy) return;
        const cooldownMinutes = Number(cooldown);
        const cap = Number(dailyCap);
        if (!Number.isInteger(cooldownMinutes) || cooldownMinutes < 15 || cooldownMinutes > 43200 || !Number.isInteger(cap) || cap < 1 || cap > 100) {
          setFeedback({ text: "Set a gap of 15 to 43,200 minutes between reminders, and no more than 1 to 100 suggestions a day.", error: true });
          return;
        }
        setBusy(true); setFeedback(null);
        try {
          await update({ businessId: workspace.businessId, template: form.template.trim(), cooldownMinutes, dailyCap: cap, workHoursEnabled: form.workHoursEnabled, workHoursStart: form.workHoursStart, workHoursEnd: form.workHoursEnd, quietHoursEnabled: form.quietHoursEnabled, quietHoursStart: form.quietHoursStart, quietHoursEnd: form.quietHoursEnd, aiEnabled: form.aiEnabled });
          setFeedback({ text: "Follow-up rules saved. No messages have been sent." });
        } catch {
          setFeedback({ text: "We couldn't save these rules. Keep the wording conversational, avoid payment or promotional claims, and check your time settings.", error: true });
        } finally { setBusy(false); }
      }}>
        <label className={styles.field}>
          Default reminder
          <textarea className={`${styles.input} ${styles.textarea}`} required minLength={10} maxLength={1000} value={form.template} disabled={busy} onChange={(event) => field("template", event.target.value)} />
          <span className={styles.fieldHelp}>Use {"{name}"} for the customer&apos;s name. Keep it short and relevant; wording is checked before saving.</span>
        </label>

        <div className={styles.fieldGrid}>
          <label className={styles.field}>
            Wait between reminders (minutes)
            <input className={styles.input} type="number" min="15" max="43200" step="1" required disabled={busy} value={cooldown} onChange={(event) => setCooldown(event.target.value)} />
            <span className={styles.fieldHelp}>The shortest gap before suggesting another reminder to the same customer.</span>
          </label>
          <label className={styles.field}>
            Daily suggestion limit
            <input className={styles.input} type="number" min="1" max="100" step="1" required disabled={busy} value={dailyCap} onChange={(event) => setDailyCap(event.target.value)} />
            <span className={styles.fieldHelp}>Caps suggestions, not messages sent.</span>
          </label>
        </div>

        <div className={styles.divider} />

        <p className={styles.field} style={{ gap: 8 }}>
          When to suggest
          <span className={styles.fieldHelp}>Times use your {workspace.timezone.replaceAll("_", " ")} timezone.</span>
        </p>

        <div>
          <SettingsRow
            title="Only during working hours"
            control={<Switch label="Only during working hours" checked={form.workHoursEnabled} onChange={(value) => field("workHoursEnabled", value)} />}
          />
          {form.workHoursEnabled && (
            <div className={styles.fieldGrid} style={{ padding: "0 0 14px" }}>
              <label className={styles.field}>Work starts<input className={styles.input} type="time" required disabled={busy} value={timeValue(form.workHoursStart)} onChange={(event) => { if (event.target.value) field("workHoursStart", minuteValue(event.target.value)); }} /></label>
              <label className={styles.field}>Work ends<input className={styles.input} type="time" required disabled={busy} value={timeValue(form.workHoursEnd)} onChange={(event) => { if (event.target.value) field("workHoursEnd", minuteValue(event.target.value)); }} /></label>
            </div>
          )}
          <SettingsRow
            title="Pause during quiet hours"
            description="Useful for overnight windows that cross midnight."
            control={<Switch label="Pause during quiet hours" checked={form.quietHoursEnabled} onChange={(value) => field("quietHoursEnabled", value)} />}
          />
          {form.quietHoursEnabled && (
            <div className={styles.fieldGrid} style={{ padding: "0 0 4px" }}>
              <label className={styles.field}>Quiet from<input className={styles.input} type="time" required disabled={busy} value={timeValue(form.quietHoursStart)} onChange={(event) => { if (event.target.value) field("quietHoursStart", minuteValue(event.target.value)); }} /></label>
              <label className={styles.field}>Quiet until<input className={styles.input} type="time" required disabled={busy} value={timeValue(form.quietHoursEnd)} onChange={(event) => { if (event.target.value) field("quietHoursEnd", minuteValue(event.target.value)); }} /></label>
            </div>
          )}
        </div>

        <SettingsRow
          title="Helpful wording"
          description={settings.aiAvailable ? "Wording can vary slightly, with a safe fallback. You still review and send every message." : "Not available on this deployment. Your default reminder is used instead."}
          control={<Switch label="Helpful wording" checked={form.aiEnabled} disabled={busy || (!settings.aiAvailable && !form.aiEnabled)} onChange={(value) => field("aiEnabled", value)} />}
        />

        <div className={styles.cardFooter} style={{ marginTop: 0 }}>
          <button type="submit" className={buttonClass.primary} disabled={busy}>{busy ? "Saving…" : "Save rules"}</button>
          <span className={styles.fieldHelp}>Changes apply to new suggestions.</span>
        </div>
        <SettingsFeedback feedback={feedback} />
      </form>
    </SettingsCard>
    <SettingsNote>Reminders are suggestions for you, not automatic messages. Pipelixr never sends one on its own.</SettingsNote>
  </div>;
}

function timeValue(minutes: number): string { return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`; }
function minuteValue(value: string): number { const [hours, minutes] = value.split(":").map(Number); return hours * 60 + minutes; }
