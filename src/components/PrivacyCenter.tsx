"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { signOut } from "next-auth/react";
import { useAction, useMutation, useQuery } from "convex/react";
import { Download, FileLock2, ShieldAlert, Trash2 } from "lucide-react";
import { api } from "../../convex/_generated/api";
import type { Workspace } from "@/types/workspace";
import { billingSupportHref, formatDate, titleCase } from "@/lib/workspace-ui";
import { convexErrorCode } from "@/lib/convex-errors";
import { buttonClass } from "./dashboard-ui";
import type { Feedback } from "./WorkspaceFeedback";
import { SettingsFeedback, SettingsCard, SettingsNote, SettingsPill, settingsStyles as styles } from "./SettingsUI";

type RequestType = "access" | "correction" | "restriction" | "objection" | "erasure";

const requestLabels: Record<RequestType, string> = {
  access: "Get a copy of my data",
  correction: "Correct something",
  restriction: "Limit how my data is used",
  objection: "Object to how my data is used",
  erasure: "Delete my data",
};

export default function PrivacyCenter({ workspace }: { workspace: Workspace }) {
  const requests = useQuery(api.compliance.privacyRequests, { businessId: workspace.businessId });
  const deletion = useQuery(api.compliance.deletionStatus, { businessId: workspace.businessId });
  const exportWorkspace = useQuery(api.compliance.exportWorkspace, { businessId: workspace.businessId });
  const createRequest = useMutation(api.compliance.createPrivacyRequest);
  const requestDeletion = useAction(api.compliance.requestAccountDeletion);
  const [requestType, setRequestType] = useState<RequestType>("access");
  const [details, setDetails] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState<"request" | "delete" | null>(null);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [deletionFeedback, setDeletionFeedback] = useState<Feedback>(null);
  const exportJson = useMemo(() => exportWorkspace ? JSON.stringify(exportWorkspace, null, 2) : null, [exportWorkspace]);

  function downloadExport() {
    if (!exportJson) return;
    const url = URL.createObjectURL(new Blob([exportJson], { type: "application/json" }));
    const link = document.createElement("a"); link.href = url; link.download = `pipelixr-${workspace.businessId}-export.json`; link.click(); URL.revokeObjectURL(url);
  }

  async function deleteAccount() {
    if (busy || confirmation !== workspace.name || !window.confirm("Permanently delete this account and workspace? This cannot be undone.")) return;
    setBusy("delete"); setDeletionFeedback(null);
    try {
      await requestDeletion({ businessId: workspace.businessId, confirmation });
      await signOut({ callbackUrl: "/" });
    } catch (error) {
      const code = convexErrorCode(error);
      setDeletionFeedback({ text: code === "BILLING_CHECKOUT_REVIEW_REQUIRED" ? "Check the open checkout in Billing before deleting. If it can’t be resolved, contact billing support." : code === "BILLING_REFUND_REVIEW_REQUIRED" ? "A refund is still being checked. Contact billing support before deleting your workspace." : code === "BILLING_PROVIDER_SYNC_PENDING" ? "We couldn’t confirm that renewal is turned off. Contact billing support. Your workspace has not been deleted." : "Deletion could not be started. Check the confirmation or contact support.", error: true });
    } finally { setBusy(null); }
  }

  return <div className={styles.stack}>
    <SettingsCard title="Download your data" description="A full copy of what this workspace holds." icon={Download}>
      <SettingsNote icon={Download}>Your export includes up to 500 customers, 500 orders, and 2,000 messages. It tells you if anything was left out. Keep the file somewhere safe.</SettingsNote>
      <div className={styles.cardFooter} style={{ marginTop: 14 }}>
        <button type="button" className={buttonClass.secondary} disabled={!exportJson} onClick={downloadExport}><Download size={14} aria-hidden="true" />{exportJson ? "Download JSON file" : "Preparing your file…"}</button>
      </div>
    </SettingsCard>

    <SettingsCard title="Data-rights requests" description="Ask us to show, correct, or remove your data. We aim to respond within 30 days." icon={FileLock2}>
      <form className={styles.form} onSubmit={async (event) => {
        event.preventDefault();
        if (busy) return;
        setBusy("request"); setFeedback(null);
        try {
          await createRequest({ businessId: workspace.businessId, requestType, ...(details.trim() ? { details: details.trim() } : {}) });
          setDetails("");
          setFeedback({ text: "Request recorded. You'll see its status below." });
        } catch {
          setFeedback({ text: "The request could not be recorded. Try again.", error: true });
        } finally { setBusy(null); }
      }}>
        <div className={styles.field}>
          <span>What do you need?</span>
          <div className={styles.chipRow} role="group" aria-label="Request type">
            {(Object.keys(requestLabels) as RequestType[]).map((value) => (
              <button key={value} type="button" className={styles.chip} aria-pressed={requestType === value} onClick={() => setRequestType(value)}>
                {requestLabels[value]}
              </button>
            ))}
          </div>
        </div>
        <label className={styles.field}>
          Details <span className={styles.fieldHelp} style={{ fontWeight: 400 }}>(optional)</span>
          <textarea className={`${styles.input} ${styles.textarea}`} maxLength={2000} value={details} onChange={(event) => setDetails(event.target.value)} placeholder="Tell us which records or conversations this is about." />
        </label>
        <div className={styles.cardFooter} style={{ marginTop: 0 }}>
          <button className={buttonClass.primary} disabled={busy !== null}>{busy === "request" ? "Submitting…" : "Submit request"}</button>
        </div>
        <SettingsFeedback feedback={feedback} />
      </form>
      {requests !== undefined && requests.length > 0 && <div className={styles.tableScroll} style={{ marginTop: 14 }}><table className={styles.table}><thead><tr><th>Request</th><th>Status</th><th>Submitted</th><th>Target date</th></tr></thead><tbody>{requests.map((request) => <tr key={request.requestId}><td>{titleCase(request.requestType)}</td><td><SettingsPill tone={request.status === "completed" ? "positive" : "neutral"}>{titleCase(request.status)}</SettingsPill></td><td>{formatDate(request.requestedAt, workspace.timezone)}</td><td>{formatDate(request.dueAt, workspace.timezone)}</td></tr>)}</tbody></table></div>}
    </SettingsCard>

    <SettingsCard title="Delete account and workspace" description="This is permanent. Your subscription is cancelled first." icon={ShieldAlert} tone="danger">
      {deletion ? <SettingsNote tone="warning" icon={ShieldAlert}>Deletion is <strong>{titleCase(deletion.state).toLowerCase()}</strong>. {deletion.deletedRecords} records removed so far.{deletion.errorCode ? ` Our team is reviewing it (${deletion.errorCode}).` : ""}</SettingsNote> : <>
        <SettingsNote tone="danger" icon={Trash2}>
          Download a copy first. Deleting immediately closes the workspace, disconnects WhatsApp, and removes stored records in batches. It cannot be undone.
        </SettingsNote>
        <label className={styles.field} style={{ marginTop: 14 }}>
          Type <strong>{workspace.name}</strong> to confirm
          <input className={styles.input} value={confirmation} onChange={(event) => setConfirmation(event.target.value)} autoComplete="off" aria-label="Business name confirmation" />
        </label>
        <div className={styles.cardFooter} style={{ marginTop: 14 }}>
          <button type="button" className={buttonClass.danger} disabled={busy !== null || confirmation !== workspace.name} onClick={() => void deleteAccount()}>{busy === "delete" ? "Starting deletion…" : "Permanently delete account"}</button>
        </div>
        {deletionFeedback && <><SettingsFeedback feedback={deletionFeedback} /><div className={styles.cardFooter} style={{ marginTop: 10 }}><Link className={buttonClass.secondary} href="/billing">Open billing</Link><Link className={buttonClass.secondary} href={billingSupportHref}>Contact billing support</Link></div></>}
      </>}
    </SettingsCard>
  </div>;
}
