"use client";

import { useState } from "react";
import Link from "next/link";
import { useMutation, useQuery } from "convex/react";
import { Activity, CircleCheck, HeartPulse, LifeBuoy, RefreshCw, ShieldCheck, Trash2 } from "lucide-react";
import { api } from "../../convex/_generated/api";
import type { Workspace } from "@/types/workspace";
import type { Id } from "../../convex/_generated/dataModel";
import { formatDate, titleCase } from "@/lib/workspace-ui";
import { buttonClass } from "./dashboard-ui";
import { SettingsFeedback, SettingsCard, SettingsEmpty, SettingsNote, SettingsPill, SettingsRow, settingsStyles as styles } from "./SettingsUI";
import { LoadingRows, type Feedback } from "./WorkspaceFeedback";

export default function WorkspaceHealth({ workspace }: { workspace: Workspace }) {
  const readiness = useQuery(api.extensions.readiness, { businessId: workspace.businessId });
  const jobs = useQuery(api.foundation.privacyJobs, { businessId: workspace.businessId });
  const failures = useQuery(api.foundation.failures, { businessId: workspace.businessId });
  const incidents = useQuery(api.productAnalytics.incidents, { businessId: workspace.businessId });
  const retryDeletion = useMutation(api.foundation.retryDeletion);
  const retryEvent = useMutation(api.foundation.retryEvent);
  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<Feedback>(null);

  async function retry(kind: "deletion", id: Id<"deletionJobs">): Promise<void>;
  async function retry(kind: "event", id: Id<"inboundEvents">): Promise<void>;
  async function retry(kind: "deletion" | "event", id: Id<"deletionJobs"> | Id<"inboundEvents">) {
    if (busy || kind === "event" && workspace.readOnly) return;
    setBusy(id); setFeedback(null);
    try {
      if (kind === "deletion") await retryDeletion({ businessId: workspace.businessId, jobId: id as Id<"deletionJobs"> });
      else await retryEvent({ businessId: workspace.businessId, eventId: id as Id<"inboundEvents"> });
      setFeedback({ text: kind === "deletion" ? "Deletion retry queued. Its progress will update here." : "Retry queued. Your current reply permissions still apply." });
    } catch { setFeedback({ text: "We couldn't queue the retry. The record may have expired or changed. Please try again.", error: true }); }
    finally { setBusy(null); }
  }

  return <div className={styles.stack}>
    <SettingsCard title="At a glance" description="How your connection and automation are doing right now." icon={Activity}>
      {readiness === undefined ? <LoadingRows label="Loading workspace health" /> : <div>
        <SettingsRow
          title="Automatic replies"
          description={readiness.dispatchQualified ? "Ready for the customer and group scopes you enabled." : "Paused until the connection, playbook, and permissions are ready."}
          control={<SettingsPill dot tone={readiness.dispatchQualified ? "positive" : "neutral"}>{readiness.dispatchQualified ? "Ready" : "Paused"}</SettingsPill>}
        />
        <SettingsRow
          title="Safety switch"
          description={readiness.killSwitch ? "Automatic sending is blocked." : "Off. Daily and per-person limits still apply."}
          control={<SettingsPill tone={readiness.killSwitch ? "warning" : "neutral"}>{readiness.killSwitch ? "Active" : "Off"}</SettingsPill>}
        />
        <SettingsRow
          title="Recent issues"
          description={readiness.warning ? "Something needs your attention." : "Provider errors and failed messages appear here."}
          control={<SettingsPill tone={readiness.warning ? "warning" : "positive"}>{readiness.recentRiskEvents}</SettingsPill>}
        />
        <details className={styles.details}><summary>See what these mean</summary><ul className={styles.noteList}>{readiness.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul></details>
      </div>}
    </SettingsCard>
    <SettingsCard title="Connection issues" description="Interruptions are recorded automatically, so nothing is missed." icon={HeartPulse}>
      {incidents === undefined ? <LoadingRows label="Loading connection incidents" /> : incidents.length === 0 ? <SettingsEmpty icon={CircleCheck} title="No connection issues recorded" description="If WhatsApp drops or reports an error, it shows up here." /> : <ul className={styles.auditList}>{incidents.map((incident) => <li key={incident.id}><div className={styles.auditHead}><div><strong>{titleCase(incident.kind)}</strong><p>{incident.code ?? "Connection state changed"} · {formatDate(incident.startedAt, workspace.timezone)}</p></div><SettingsPill tone={incident.status === "active" ? "danger" : "positive"}>{titleCase(incident.status)}</SettingsPill></div></li>)}</ul>}
      <SettingsNote icon={ShieldCheck}>If a send is uncertain, check the chat in WhatsApp before sending again. Pipelixr never retries an uncertain send by itself.</SettingsNote>
    </SettingsCard>

    <SettingsCard title="Data retention" description="What we keep, and for how long." icon={ShieldCheck}>
      <ul className={styles.noteList}>
        <li>Eligible message content is kept for {workspace.retentionDays} days. Some audit records follow their own rules.</li>
        <li>You can delete a contact and its records from the inbox. Deletion runs in the background.</li>
        <li>Deleting here never removes messages from anyone&apos;s WhatsApp app.</li>
      </ul>
    </SettingsCard>

    <SettingsCard title="Deletion requests" description="Your latest requests and where each one stands." icon={Trash2}>
      {jobs === undefined ? <LoadingRows label="Loading deletion requests" /> : jobs.length === 0 ? <SettingsEmpty icon={ShieldCheck} title="No deletion requests" description="Requests appear here after you delete a contact." /> : <ul className={styles.auditList}>{jobs.map((job) => <li key={job.jobId}><div className={styles.auditHead}><div><strong>{job.state === "dead_letter" ? "Deletion needs a retry" : job.state === "done" ? "Deletion complete" : "Deletion in progress"}</strong><p>Requested {formatDate(job.requestedAt, workspace.timezone)}</p></div><SettingsPill tone={job.state === "done" ? "positive" : job.state === "dead_letter" ? "danger" : "neutral"}>{job.state === "dead_letter" ? "Needs attention" : titleCase(job.state)}</SettingsPill></div>{job.state === "dead_letter" && <div className={styles.cardFooter} style={{ marginTop: 10, paddingTop: 0, borderTop: 0 }}><button type="button" className={buttonClass.secondary} disabled={busy !== null} onClick={() => void retry("deletion", job.jobId)}><RefreshCw size={13} aria-hidden="true" />{busy === job.jobId ? "Retrying…" : "Retry deletion"}</button></div>}</li>)}</ul>}
    </SettingsCard>

    <SettingsCard title="Message issues" description="Recent messages that couldn't be processed." icon={Activity}>
      {workspace.readOnly && <p className={styles.muted}>Retries are paused while the workspace is read-only. You can still retry deletions.</p>}
      {failures === undefined ? <LoadingRows label="Loading processing issues" /> : failures.length === 0 ? <SettingsEmpty icon={CircleCheck} title="Everything processed cleanly" description="Messages that need attention will appear here." /> : <ul className={styles.auditList}>{failures.map((failure) => <li key={failure.eventId}><strong>Message processing failed</strong><p>{formatDate(failure.receivedAt, workspace.timezone)} · {failure.attempts} attempts</p>{!workspace.readOnly && <div className={styles.cardFooter} style={{ marginTop: 10, paddingTop: 0, borderTop: 0 }}><button type="button" className={buttonClass.secondary} disabled={busy !== null || !failure.retryable} onClick={() => void retry("event", failure.eventId)}><RefreshCw size={13} aria-hidden="true" />{busy === failure.eventId ? "Retrying…" : failure.retryable ? "Retry" : "Content unavailable"}</button></div>}<details className={styles.details}><summary>Details for support</summary><p className={styles.muted}>Reference: {failure.correlationId}<br />Code: {failure.code}</p></details></li>)}</ul>}
      <SettingsFeedback feedback={feedback} />
    </SettingsCard>

    <SettingsCard title="Still stuck?" description="Describe the problem and we'll take a look." icon={LifeBuoy}>
      <Link href="/settings?section=support" className={buttonClass.secondary}><LifeBuoy size={15} aria-hidden="true" />Contact support</Link>
    </SettingsCard>
  </div>;
}
