"use client";

import { useId, useState, type FormEvent } from "react";
import { useMutation, useQuery } from "convex/react";
import { LifeBuoy } from "lucide-react";
import { api } from "../../convex/_generated/api";
import type { Workspace } from "@/types/workspace";
import { convexErrorCode } from "@/lib/convex-errors";
import { supportCategoryLabels, type SupportCategory } from "@/lib/support-ui";
import { formatDate, titleCase } from "@/lib/workspace-ui";
import { buttonClass, EmptyState, Panel, Pill } from "./dashboard-ui";
import { LoadingRows, Notice, type Feedback } from "./WorkspaceFeedback";
import styles from "./FoundationWorkspace.module.css";

export default function WorkspaceSupport({ workspace, initialCategory }: { workspace: Workspace; initialCategory?: SupportCategory }) {
  const requests = useQuery(api.productAnalytics.supportQueue, { businessId: workspace.businessId });
  const createRequest = useMutation(api.productAnalytics.createSupportRequest);
  const [category, setCategory] = useState<SupportCategory | "">(initialCategory ?? "");
  const [summary, setSummary] = useState("");
  const [details, setDetails] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const detailsHelpId = useId();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!category || busy) return;
    setFeedback(null);
    setBusy(true);
    try {
      await createRequest({ businessId: workspace.businessId, category, severity: "normal", summary, details });
      setSummary("");
      setDetails("");
      setFeedback({ text: "Request recorded. You can check its status and read replies in Recent requests." });
    } catch (error) {
      const code = convexErrorCode(error);
      const text = code === "SUPPORT_REQUEST_LIMIT" ? "You’ve reached the hourly limit for new requests. Check Recent requests for updates, or try again later."
        : code === "INVALID_SUPPORT_REQUEST" ? "Enter a summary of 5–120 characters and details of 10–2,000 characters."
        : "We couldn’t record your request. Your draft is still here; try sending it again.";
      setFeedback({ error: true, text });
    } finally {
      setBusy(false);
    }
  }

  return <>
    <Panel title="Contact support" description="Your workspace is attached automatically. Check back here for updates.">
      <form className={styles.form} onSubmit={submit}>
        <label className={styles.field}>Topic<select className={styles.input} required disabled={busy} value={category} onChange={(event) => setCategory(event.target.value as SupportCategory | "")}>
          <option value="" disabled>Choose a topic</option>
          {Object.entries(supportCategoryLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
        <label className={styles.field}>Short summary<input className={styles.input} minLength={5} maxLength={120} required disabled={busy} value={summary} onChange={(event) => setSummary(event.target.value)} placeholder={category === "billing" ? "e.g. Payment not reflected" : "e.g. WhatsApp disconnected twice"} /></label>
        <label className={styles.field}>What happened?<textarea className={`${styles.input} ${styles.textarea}`} minLength={10} maxLength={2000} required disabled={busy} aria-describedby={detailsHelpId} value={details} onChange={(event) => setDetails(event.target.value)} /></label>
        <p id={detailsHelpId} className={styles.fieldHelp}>Include when it happened, what you saw, and any relevant payment reference. Don’t include passwords, verification codes, card details, or private customer messages.</p>
        <div className={styles.formFooter}><button type="submit" className={buttonClass.primary} disabled={busy}><LifeBuoy size={15} aria-hidden="true" />{busy ? "Sending…" : "Send support request"}</button></div>
        <Notice feedback={feedback} />
      </form>
    </Panel>
    <Panel title="Recent requests" description="Your last 20 support requests, with the latest reply on each.">
      {requests === undefined ? <LoadingRows label="Loading support requests" /> : requests.length === 0 ? <EmptyState icon={LifeBuoy} title="No support requests yet" description="Reports you submit and replies from support will appear here." /> : <ul className={styles.auditList}>{requests.map((request) => <li key={request.id}>
        <div className={styles.supportRequestHeader}><div><strong>{request.summary}</strong><p>{supportCategoryLabels[request.category]} · {formatDate(request.createdAt, workspace.timezone)}</p></div><Pill tone={request.status === "resolved" ? "positive" : request.status === "investigating" ? "info" : "neutral"}>{titleCase(request.status)}</Pill></div>
        {request.sellerUpdate && <div className={styles.supportReply}><strong>Support replied · {formatDate(request.updatedAt, workspace.timezone)}</strong><div>{request.sellerUpdate}</div></div>}
      </li>)}</ul>}
    </Panel>
  </>;
}
