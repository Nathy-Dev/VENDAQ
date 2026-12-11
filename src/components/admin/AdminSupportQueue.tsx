"use client";

import { useRef, useState, type FormEvent } from "react";
import { useMutation, usePaginatedQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { LifeBuoy } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import { convexErrorCode } from "@/lib/convex-errors";
import { supportCategoryLabels } from "@/lib/support-ui";
import { formatDate, titleCase } from "@/lib/workspace-ui";
import { EmptyState, Panel, Pill, Segmented, buttonClass } from "../dashboard-ui";
import { LoadingRows, Notice, type Feedback } from "../WorkspaceFeedback";
import styles from "./AdminConsole.module.css";

type Request = FunctionReturnType<typeof api.admin.supportRequests>["page"][number];
type RequestStatus = Request["status"];
type UpdateStatus = Exclude<RequestStatus, "open">;

const pageSize = 15;

export default function AdminSupportQueue() {
  const [filter, setFilter] = useState<RequestStatus>("open");
  const [saved, setSaved] = useState<Feedback>(null);
  const statusRef = useRef<HTMLDivElement>(null);
  const { results, status, loadMore } = usePaginatedQuery(api.admin.supportRequests, { status: filter }, { initialNumItems: pageSize });

  return <Panel className={styles.fullWidth} title="Support requests" description="Read seller reports and publish a status update that appears in their workspace.">
    <Segmented value={filter} label="Support request status" onChange={(next) => { setFilter(next); setSaved(null); }} options={[
      { value: "open", label: "Open" }, { value: "investigating", label: "Investigating" }, { value: "resolved", label: "Resolved" },
    ]} />
    <div ref={statusRef} tabIndex={-1} className={saved ? styles.supportStatus : undefined}><Notice feedback={saved} /></div>
    {status === "LoadingFirstPage" ? <LoadingRows label="Loading support requests" /> : results.length === 0 && status === "Exhausted" ? <EmptyState icon={LifeBuoy} title={`No ${filter} requests`} description="Requests appear here when they reach this status." /> : <ul className={styles.supportQueue}>
      {results.map((request) => <SupportRequest key={request.id} request={request} onSaved={(next) => {
        setSaved({ text: next === "resolved" ? "Request resolved. The seller can read your reply." : "Investigation update published to the seller." });
        statusRef.current?.focus();
      }} />)}
    </ul>}
    {(status === "CanLoadMore" || status === "LoadingMore") && <button type="button" className={buttonClass.secondary} disabled={status === "LoadingMore"} onClick={() => loadMore(pageSize)}>{status === "LoadingMore" ? "Loading…" : "Load more requests"}</button>}
  </Panel>;
}

function SupportRequest({ request, onSaved }: { request: Request; onSaved: (status: UpdateStatus) => void }) {
  return <li><details className={styles.supportRequest}>
    <summary>
      <span><strong>{request.summary}</strong><small>{request.businessName} · {supportCategoryLabels[request.category]} · {formatDate(request.createdAt)}</small></span>
      <span className={styles.supportBadges}><Pill tone={request.status === "resolved" ? "positive" : request.status === "investigating" ? "info" : "neutral"}>{titleCase(request.status)}</Pill>{request.severity === "urgent" && <Pill tone="warning">Urgent</Pill>}</span>
    </summary>
    <div className={styles.supportBody}>
      <div><strong>Seller’s report</strong><p>{request.details}</p></div>
      {request.sellerUpdate && <div><strong>Latest reply · {formatDate(request.updatedAt)}</strong><p>{request.sellerUpdate}</p></div>}
      {request.status !== "resolved" && <SupportReply request={request} onSaved={onSaved} />}
    </div>
  </details></li>;
}

function SupportReply({ request, onSaved }: { request: Request; onSaved: (status: UpdateStatus) => void }) {
  const updateRequest = useMutation(api.admin.updateSupportRequest);
  const [draft, setDraft] = useState<{ reply: string; updatedAt: number; status: UpdateStatus } | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const stale = draft !== null && draft.updatedAt !== request.updatedAt;

  async function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || busy || stale) return;
    setBusy(true);
    setFeedback(null);
    try {
      await updateRequest({ requestId: request.id, expectedUpdatedAt: draft.updatedAt, status: draft.status, sellerUpdate: draft.reply });
      setDraft(null);
      onSaved(draft.status);
    } catch (error) {
      const code = convexErrorCode(error);
      const text = code === "SUPPORT_REQUEST_CHANGED" ? "Another operator updated or closed this request. Review the latest reply before publishing again."
        : code === "INVALID_SUPPORT_UPDATE" ? "Enter a reply of 10–1,000 characters."
        : code === "ADMIN_FORBIDDEN" ? "Your admin access needs to be verified again before you can publish."
        : "The update could not be saved. Your draft is still here; try again.";
      setFeedback({ text, error: true });
    } finally {
      setBusy(false);
    }
  }

  if (!draft) return <button type="button" className={buttonClass.secondary} onClick={() => setDraft({ reply: "", updatedAt: request.updatedAt, status: "investigating" })}>Write an update</button>;

  return <form className={styles.supportForm} onSubmit={publish}>
    <label>Status after publishing<select value={draft.status} disabled={busy} onChange={(event) => setDraft({ ...draft, status: event.target.value === "resolved" ? "resolved" : "investigating" })}><option value="investigating">Investigating</option><option value="resolved">Resolved</option></select></label>
    <label>Reply to seller<textarea value={draft.reply} onChange={(event) => setDraft({ ...draft, reply: event.target.value })} minLength={10} maxLength={1000} required disabled={busy} /></label>
    <p>Don’t include credentials, card data, or private operator notes. Resolving closes the request.</p>
    {stale && <div><p role="status">Another operator published an update. Review the latest reply above before continuing.</p><button type="button" className={buttonClass.secondary} disabled={busy} onClick={() => { setDraft({ ...draft, updatedAt: request.updatedAt }); setFeedback(null); }}>Continue with latest version</button></div>}
    <div className={styles.supportActions}><button type="button" className={buttonClass.secondary} disabled={busy} onClick={() => { setDraft(null); setFeedback(null); }}>Discard draft</button><button type="submit" className={buttonClass.primary} disabled={busy || stale}>{busy ? "Publishing…" : draft.status === "resolved" ? "Resolve and publish" : "Publish update"}</button></div>
    <Notice feedback={feedback} />
  </form>;
}
