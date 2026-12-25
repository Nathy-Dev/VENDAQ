"use client";

import { useState } from "react";
import { useQuery } from "convex/react";
import { Clock3, Sparkles } from "lucide-react";
import { api } from "../../convex/_generated/api";
import type { FollowUpSettingsData, Workspace } from "@/types/workspace";
import { useOptimisticFollowUpSettings } from "@/lib/optimistic";
import { buttonClass } from "./dashboard-ui";
import { LoadingRows, type Feedback } from "./WorkspaceFeedback";
import { SettingsFeedback, SettingsCard, SettingsNote, SettingsPill, SettingsRow, Switch, settingsStyles as styles } from "./SettingsUI";

export default function FollowUpRules({ workspace }: { workspace: Workspace }) {
  const settings = useQuery(api.followUps.settings, { businessId: workspace.businessId });
  if (settings === undefined) return <LoadingRows label="Loading follow-up rules" />;
  return <RulesForm workspace={workspace} settings={settings} />;
}

function RulesForm({ workspace, settings }: { workspace: Workspace; settings: FollowUpSettingsData }) {
  const update = useOptimisticFollowUpSettings();
  const [form, setForm] = useState(settings);
  const [cooldown, setCooldown] = useState(String(settings.cooldownMinutes));
  const [dailyCap, setDailyCap] = useState(String(settings.dailyCap));
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);
  function field<Key extends keyof FollowUpSettingsData>(key: Key, value: FollowUpSettingsData[Key]) { setForm((current) => ({ ...current, [key]: value })); }
  const automaticOn = form.automaticEnabled && settings.automaticAvailable;

  return <div className={styles.stack}>
    <SettingsCard
      title="Follow-ups"
      description="Pipelixr writes and sends a short nudge when a conversation goes quiet — no setup needed."
      icon={Sparkles}
      action={<SettingsPill dot tone={automaticOn ? "positive" : "neutral"}>{automaticOn ? "Automatic" : "Paused"}</SettingsPill>}
    >
      <SettingsRow
        title="Send follow-ups automatically"
        description={settings.automaticAvailable
          ? "When a customer goes quiet after showing interest, Pipelixr sends one short, personalised message from your WhatsApp number, within the times below."
          : "Automatic follow-ups are turned off for this deployment. You can still see suggestions and send them yourself."}
        control={<Switch label="Send follow-ups automatically" checked={automaticOn} disabled={busy || !settings.automaticAvailable} onChange={(value) => field("automaticEnabled", value)} />}
      />

      <SettingsNote>
        Every follow-up is checked before it is sent: it never mentions prices, payment details, links, or stock, and it is skipped the moment the customer replies or you message them first.
      </SettingsNote>

      <div className={styles.divider} />

      <form className={styles.form} onSubmit={async (event) => {
        event.preventDefault();
        if (busy) return;
        const cooldownMinutes = Number(cooldown);
        const cap = Number(dailyCap);
        if (!Number.isInteger(cooldownMinutes) || cooldownMinutes < 15 || cooldownMinutes > 43200 || !Number.isInteger(cap) || cap < 1 || cap > 100) {
          setFeedback({ text: "Set a gap of 15 to 43,200 minutes between follow-ups, and no more than 1 to 100 a day.", error: true });
          return;
        }
        setBusy(true); setFeedback(null);
        try {
          await update({ businessId: workspace.businessId, template: form.template.trim(), cooldownMinutes, dailyCap: cap, workHoursEnabled: form.workHoursEnabled, workHoursStart: form.workHoursStart, workHoursEnd: form.workHoursEnd, quietHoursEnabled: form.quietHoursEnabled, quietHoursStart: form.quietHoursStart, quietHoursEnd: form.quietHoursEnd, aiEnabled: form.aiEnabled, automaticEnabled: form.automaticEnabled });
          setFeedback({ text: form.automaticEnabled && settings.automaticAvailable ? "Follow-up settings saved. Pipelixr will send them for you." : "Follow-up settings saved. Automatic sending is paused." });
        } catch {
          setFeedback({ text: "We couldn't save these settings. Keep the wording conversational, avoid payment or promotional claims, and check your time settings.", error: true });
        } finally { setBusy(false); }
      }}>
        <label className={styles.field}>
          Fallback wording
          <textarea className={`${styles.input} ${styles.textarea}`} required minLength={10} maxLength={1000} value={form.template} disabled={busy} onChange={(event) => field("template", event.target.value)} />
          <span className={styles.fieldHelp}>Used only when Pipelixr can&apos;t write a tailored message. Use {"{name}"} for the customer&apos;s name; wording is checked before saving.</span>
        </label>

        <div className={styles.fieldGrid}>
          <label className={styles.field}>
            Minimum gap between follow-ups (minutes)
            <input className={styles.input} type="number" min="15" max="43200" step="1" required disabled={busy} value={cooldown} onChange={(event) => setCooldown(event.target.value)} />
            <span className={styles.fieldHelp}>How long a thread must sit unanswered before the same customer can be nudged again.</span>
          </label>
          <label className={styles.field}>
            Daily limit
            <input className={styles.input} type="number" min="1" max="100" step="1" required disabled={busy} value={dailyCap} onChange={(event) => setDailyCap(event.target.value)} />
            <span className={styles.fieldHelp}>The most follow-ups per day for this workspace.</span>
          </label>
        </div>

        <div className={styles.divider} />

        <p className={styles.field} style={{ gap: 8 }}>
          When to send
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
          title="Personalised wording"
          description={settings.aiAvailable ? "Write a fresh message for each customer from your recent conversation, with a safe fallback." : "On by default. Write a fresh message for each customer from your recent conversation, with a safe fallback."}
          control={<Switch label="Personalised wording" checked={form.aiEnabled} disabled={busy} onChange={(value) => field("aiEnabled", value)} />}
        />

        <div className={styles.cardFooter} style={{ marginTop: 0 }}>
          <button type="submit" className={buttonClass.primary} disabled={busy}>{busy ? "Saving…" : "Save follow-up settings"}</button>
          <span className={styles.fieldHelp}>Changes apply to new and pending follow-ups.</span>
        </div>
        <SettingsFeedback feedback={feedback} />
      </form>
    </SettingsCard>
    <SettingsNote icon={Clock3}>Follow-ups stop the moment the conversation moves on. Each one is sent at most once, and you can pause them here at any time.</SettingsNote>
  </div>;
}

function timeValue(minutes: number): string { return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`; }
function minuteValue(value: string): number { const [hours, minutes] = value.split(":").map(Number); return hours * 60 + minutes; }
