"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { CircleAlert, Check, CheckCheck, ExternalLink, Send } from "lucide-react";
import { api } from "../../convex/_generated/api";
import type { Workspace, WorkspaceContact } from "@/types/workspace";
import { whatsappLink } from "@/lib/workspace-ui";
import { buttonClass } from "./dashboard-ui";
import styles from "./FoundationWorkspace.module.css";

const MAX_LENGTH = 4096;

const statusText = {
  queued: "Sending to WhatsApp…", accepted: "Accepted by Meta. Awaiting delivery.", sent: "Sent to WhatsApp.", delivered: "Delivered.", read: "Read.",
  failed: "Meta reported a send or delivery failure. Check WhatsApp before trying again.",
  unknown: "WhatsApp did not confirm delivery. Check the chat in WhatsApp before sending anything else.",
  cancelled: "This reply was not sent because eligibility changed. Check the connection and reply window.",
};

const statusIcon = {
  queued: <Check size={12} aria-hidden="true" />, accepted: <Check size={12} aria-hidden="true" />, sent: <Check size={12} aria-hidden="true" />,
  delivered: <CheckCheck size={12} aria-hidden="true" />, read: <CheckCheck size={12} aria-hidden="true" />,
  failed: <CircleAlert size={12} aria-hidden="true" />, unknown: <CircleAlert size={12} aria-hidden="true" />, cancelled: <CircleAlert size={12} aria-hidden="true" />,
};

export default function MetaWhatsAppReply({ workspace, contact }: { workspace: Workspace; contact: WorkspaceContact }) {
  const args = { businessId: workspace.businessId, customerId: contact.customerId };
  const info = useQuery(api.assistantReply.sellerReplyInfo, args);
  const send = useMutation(api.assistantReply.queueSellerReply);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [expiredWindow, setExpiredWindow] = useState<number | null>(null);
  const inFlight = useRef(false);
  const request = useRef<{ id: string; content: string } | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fieldId = useId();
  const expiresAt = info?.expiresAt;
  const whatsapp = whatsappLink(contact.identity, contact.isGroup);

  useEffect(() => {
    if (!expiresAt) return;
    const timer = window.setTimeout(() => setExpiredWindow(expiresAt), Math.max(0, expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [expiresAt]);

  // Grow the field with its content, up to a comfortable height.
  useEffect(() => {
    const node = textareaRef.current;
    if (!node) return;
    node.style.height = "auto";
    node.style.height = `${Math.min(node.scrollHeight, 132)}px`;
  }, [draft]);

  const eligible = !!expiresAt && expiredWindow !== expiresAt;
  const blocked = busy || info?.latest === "queued" || info?.latest === "unknown";
  const canSend = eligible && !blocked && draft.trim().length > 0;

  async function submit() {
    const content = draft.trim();
    if (!eligible || blocked || !content || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(false);
    if (request.current?.content !== content) request.current = { id: crypto.randomUUID(), content };
    try {
      await send({ ...args, requestId: request.current.id, content });
      request.current = null;
      setDraft("");
      textareaRef.current?.focus();
    } catch { setError(true); }
    finally { inFlight.current = false; setBusy(false); }
  }

  if (!eligible) return <div className={styles.composerBody}>
    <div className={styles.composerLocked}>
      <span className={styles.composerLockedText}>{info ? "Inbox replies need an eligible recent customer message and an active Meta connection. You can still reply in the WhatsApp Business app." : "Checking whether this chat can accept an inbox reply…"}</span>
      {info && whatsapp && <a href={whatsapp} className={buttonClass.secondary} target="_blank" rel="noopener noreferrer">Open WhatsApp<ExternalLink size={13} /></a>}
    </div>
  </div>;

  return <div className={styles.composerBody}>
    <form className={styles.composerForm} onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <label className="sr-only" htmlFor={fieldId}>Reply via WhatsApp</label>
      <div className={styles.composerBar} data-blocked={blocked || undefined}>
        <textarea
          ref={textareaRef}
          id={fieldId}
          className={styles.composerField}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void submit();
            }
          }}
          placeholder={blocked ? "Waiting for WhatsApp to confirm the last reply…" : "Type a message"}
          maxLength={MAX_LENGTH}
          rows={1}
          disabled={blocked}
        />
        <button type="submit" className={styles.composerSend} disabled={!canSend} aria-label="Send reply" title="Send reply">
          <Send size={18} aria-hidden="true" />
        </button>
      </div>
      <div className={styles.composerMeta}>
        <span role={error ? "alert" : "status"} data-alert={error || info?.latest === "failed" || info?.latest === "unknown" || info?.latest === "cancelled" || undefined}>
          {error ? "Could not confirm that the reply was queued. Check WhatsApp before editing or sending a new reply."
            : info?.latest ? <>{statusIcon[info.latest]}{statusText[info.latest]}</>
            : "Enter to send · Shift + Enter for a new line"}
        </span>
        {draft.length > MAX_LENGTH - 400 && <span className={styles.composerCount}>{draft.length.toLocaleString()} / {MAX_LENGTH.toLocaleString()}</span>}
      </div>
    </form>
  </div>;
}
