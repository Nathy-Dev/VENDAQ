"use client";

import { useId, useState, type FormEvent } from "react";
import { useMutation, useQuery } from "convex/react";
import { LifeBuoy, MessageSquareText, Send } from "lucide-react";
import { api } from "../../convex/_generated/api";
import type { Workspace } from "@/types/workspace";
import { convexErrorCode } from "@/lib/convex-errors";
import { supportCategoryLabels, type SupportCategory } from "@/lib/support-ui";
import { formatDate, titleCase } from "@/lib/workspace-ui";
import { buttonClass } from "./dashboard-ui";
import { LoadingRows, type Feedback } from "./WorkspaceFeedback";
import { SettingsFeedback, SettingsCard, SettingsEmpty, SettingsPill, settingsStyles as styles } from "./SettingsUI";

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
      setFeedback({ text: "Message sent. We'll reply here, and you can check the status below." });
    } catch (error) {
      const code = convexErrorCode(error);
      const text = code === "SUPPORT_REQUEST_LIMIT" ? "You’ve reached the hourly limit for new requests. Check earlier requests for an update, or try again later."
        : code === "INVALID_SUPPORT_REQUEST" ? "Add a short summary (5–120 characters) and a little more detail (10–2,000 characters)."
        : "We couldn’t send your message. Your draft is still here; try again.";
      setFeedback({ error: true, text });
    } finally {
      setBusy(false);
    }
  }

  return <div className={styles.stack}>
    <SettingsCard title="Message support" description="Tell us what happened. Your workspace is attached automatically." icon={MessageSquareText}>
      <form className={styles.form} onSubmit={submit}>
        <label className={styles.field}>Topic<select className={styles.input} required disabled={busy} value={category} onChange={(event) => setCategory(event.target.value as SupportCategory | "")}>
          <option value="" disabled>Choose a topic</option>
          {Object.entries(supportCategoryLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
        <label className={styles.field}>Short summary<input className={styles.input} minLength={5} maxLength={120} required disabled={busy} value={summary} onChange={(event) => setSummary(event.target.value)} placeholder={category === "billing" ? "e.g. Payment not reflected" : "e.g. WhatsApp disconnected twice"} /></label>
        <label className={styles.field}>What happened?<textarea className={`${styles.input} ${styles.textarea}`} minLength={10} maxLength={2000} required disabled={busy} aria-describedby={detailsHelpId} value={details} onChange={(event) => setDetails(event.target.value)} /></label>
        <p id={detailsHelpId} className={styles.fieldHelp}>Include when it happened, what you saw, and any payment reference. Don&apos;t include passwords, verification codes, card details, or private customer messages.</p>
        <div className={styles.cardFooter} style={{ marginTop: 0 }}>
          <button type="submit" className={buttonClass.primary} disabled={busy}><Send size={15} aria-hidden="true" />{busy ? "Sending…" : "Send message"}</button>
        </div>
        <SettingsFeedback feedback={feedback} />
      </form>
    </SettingsCard>

    <SettingsCard title="Your requests" description="Your last 20 requests, with the latest reply on each." icon={LifeBuoy}>
      {requests === undefined ? <LoadingRows label="Loading support requests" /> : requests.length === 0 ? <SettingsEmpty icon={LifeBuoy} title="No requests yet" description="Messages you send and replies from our team will appear here." /> : <ul className={styles.auditList}>{requests.map((request) => <li key={request.id}>
        <div className={styles.auditHead}><div><strong>{request.summary}</strong><p>{supportCategoryLabels[request.category]} · {formatDate(request.createdAt, workspace.timezone)}</p></div><SettingsPill tone={request.status === "resolved" ? "positive" : request.status === "investigating" ? "warning" : "neutral"}>{titleCase(request.status)}</SettingsPill></div>
        {request.sellerUpdate && <div className={styles.reply}><strong>Support replied · {formatDate(request.updatedAt, workspace.timezone)}</strong><div>{request.sellerUpdate}</div></div>}
      </li>)}</ul>}
    </SettingsCard>
  </div>;
}
