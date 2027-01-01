"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useMutation, useQuery } from "convex/react";
import { ArrowLeft, Bot, BotOff, Brain, Check, CheckCheck, ChevronDown, ExternalLink, FileText, ImageIcon, Info, Lightbulb, MapPin, Megaphone, MessageCircle, Mic, Search, ShieldCheck, Tags, ThumbsDown, ThumbsUp, Trash2, TrendingUp, UsersRound, Video, X } from "lucide-react";
import { api } from "../../convex/_generated/api";
import { avatarTone, chatListTime, dayLabel, dayStamp, displayIdentity, formatDate, initials, timeOf, titleCase, whatsappLink } from "@/lib/workspace-ui";
import {
  useOptimisticCompleteCommitment,
  useOptimisticRecordOpportunityOutcome,
  useOptimisticReplyFeedback,
  useOptimisticReviewKnowledge,
  useOptimisticSetConversationAi,
  useOptimisticSetLabel,
  useOptimisticSetPrivateHandoff,
  useOptimisticUpdateOpportunity,
  useOptimisticVerifyMemory,
} from "@/lib/optimistic";
import type { LabelEntry, MessageClass, Workspace, WorkspaceContact } from "@/types/workspace";
import type { Id } from "../../convex/_generated/dataModel";
import { buttonClass, EmptyState, Pill, Segmented } from "./dashboard-ui";
import { ConfirmDialog, LoadingRows, Notice, type Feedback } from "./WorkspaceFeedback";
import styles from "./FoundationWorkspace.module.css";
import MetaWhatsAppReply from "./MetaWhatsAppReply";
import { previewIcon } from "./MessagePreviewIcon";
import ConversationAppointments from "./ConversationAppointments";

const messageLabels: { value: MessageClass; label: string }[] = [
  { value: "buying_signal", label: "Buying signal" }, { value: "inquiry", label: "Inquiry" },
  { value: "payment_related", label: "Payment related" }, { value: "casual_noise", label: "Casual / noise" }, { value: "manual_review", label: "Manual review" },
];

const conversationOutcomes = [
  { value: "paid", label: "Sale paid" },
  { value: "booked", label: "Appointment booked" },
  { value: "qualified", label: "Qualified lead, manually confirmed" },
  { value: "abandoned", label: "Conversation abandoned" },
  { value: "lost_price", label: "Lost because of price" },
  { value: "lost_stock", label: "Lost because of stock" },
  { value: "lost_delivery", label: "Lost because of delivery" },
  { value: "resolved_support", label: "Support issue resolved" },
  { value: "unresolved_support", label: "Support issue unresolved" },
] as const;

type ConversationOutcome = typeof conversationOutcomes[number]["value"];

function outcomeLabel(value: ConversationOutcome): string {
  return conversationOutcomes.find((option) => option.value === value)?.label ?? titleCase(value);
}

/* ── Inbox shell ──────────────────────────────────────────── */

type ChatFilter = "all" | "needs_reply" | "direct" | "groups" | "ai_off";
type InboxTab = "conversations" | "opportunities" | "insights" | "review";

const inboxTabFromParam = (value: string | null): InboxTab => value === "opportunities" || value === "insights" || value === "review" ? value : "conversations";

export default function WorkspaceInbox({ workspace }: { workspace: Workspace }) {
  return (
    <Suspense fallback={<LoadingRows label="Loading conversations" />}>
      <InboxBody workspace={workspace} />
    </Suspense>
  );
}

function InboxBody({ workspace }: { workspace: Workspace }) {
  const searchParams = useSearchParams();
  const viewParam = searchParams.get("view");
  const requestedTab = inboxTabFromParam(viewParam);
  // The address bar is authoritative, so keep local selection aligned with it
  // during render — an effect here would paint the old tab first and cascade.
  const [selection, setSelection] = useState<{ param: string | null; tab: InboxTab }>({ param: viewParam, tab: requestedTab });
  if (selection.param !== viewParam) setSelection({ param: viewParam, tab: requestedTab });
  const tab = selection.tab;

  function setTab(next: InboxTab) {
    setSelection({ param: viewParam, tab: next });
    const url = new URL(window.location.href);
    if (next === "conversations") url.searchParams.delete("view");
    else url.searchParams.set("view", next);
    window.history.replaceState(null, "", url);
  }

  return <div className={styles.inboxScreen} data-tab={tab}>
    <div className={styles.inboxHeading}>
      <h1>Inbox</h1>
      <Segmented label="Inbox view" value={tab} onChange={setTab} options={[{ value: "conversations", label: "Conversations" }, { value: "opportunities", label: "Opportunities" }, { value: "insights", label: "Insights" }, { value: "review", label: "Review" }]} />
      <span className={styles.inboxHeadingStatus}><Pill dot>{workspace.aiEnabled ? "Live WhatsApp activity" : "AI off · Human-only inbox"}</Pill></span>
    </div>
    {!workspace.aiEnabled && <div className={styles.infoBanner}><ShieldCheck size={17} aria-hidden="true" /><p>Messages still arrive without AI analysis. Use WhatsApp to open attachments and reply.</p></div>}
    {tab === "conversations" ? <Conversations workspace={workspace} /> : tab === "opportunities" ? <Opportunities workspace={workspace} /> : tab === "insights" ? <CommunityInsights workspace={workspace} /> : <MessageReview workspace={workspace} />}
  </div>;
}

function Conversations({ workspace }: { workspace: Workspace }) {
  const contacts = useQuery(api.foundation.customers, { businessId: workspace.businessId });
  const searchParams = useSearchParams();
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<ChatFilter>("all");
  const selectedId = searchParams.get("contact");
  const listedContact = contacts?.find((contact) => contact.customerId === selectedId);
  const lookup = useQuery(api.foundation.contact, selectedId && contacts && !listedContact ? { businessId: workspace.businessId, selection: selectedId } : "skip");
  const selectedContact = listedContact ?? lookup;

  const counts = useMemo(() => {
    const all = contacts ?? [];
    return {
      all: all.length,
      needs_reply: all.filter((contact) => contact.lastMessageRole === "customer").length,
      direct: all.filter((contact) => !contact.isGroup).length,
      groups: all.filter((contact) => contact.isGroup).length,
      ai_off: all.filter((contact) => contact.aiPaused === true).length,
    } satisfies Record<ChatFilter, number>;
  }, [contacts]);

  const filtered = useMemo(() => {
    if (!contacts) return undefined;
    const query = search.trim().toLowerCase();
    return contacts
      .filter((contact) => filter === "all"
        || (filter === "needs_reply" && contact.lastMessageRole === "customer")
        || (filter === "direct" && !contact.isGroup)
        || (filter === "groups" && contact.isGroup)
        || (filter === "ai_off" && contact.aiPaused === true))
      .filter((contact) => !query || `${contact.name} ${displayIdentity(contact.identity, contact.isGroup)} ${contact.lastMessageText ?? ""}`.toLowerCase().includes(query));
  }, [contacts, filter, search]);

  function returnToList() {
    const url = new URL(window.location.href);
    url.searchParams.delete("contact");
    window.history.replaceState(null, "", url);
  }

  const filters: { value: ChatFilter; label: string }[] = [
    { value: "all", label: "All" },
    { value: "needs_reply", label: "Needs reply" },
    { value: "direct", label: "Direct" },
    { value: "groups", label: "Groups" },
    { value: "ai_off", label: "AI off" },
  ];

  return <div className={styles.inbox} data-selected={Boolean(selectedContact)}>
    <section className={styles.contactPane} aria-label="Conversations">
      <div className={styles.contactPaneHeader}>
        <div className={styles.chatListHeading}>
          <strong>Chats</strong>
          {contacts !== undefined && <span className={styles.chatCount}>{counts.needs_reply > 0 ? `${counts.needs_reply} needing a reply` : `${counts.all} ${counts.all === 1 ? "chat" : "chats"}`}</span>}
        </div>
        <label className={styles.search}><Search size={16} aria-hidden="true" /><span className="sr-only">Search conversations</span><input type="search" placeholder="Search name, number, or message" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
        <div className={styles.chatFilters} role="group" aria-label="Filter conversations">
          {filters.map((option) => <button key={option.value} type="button" className={styles.chatFilter} aria-pressed={filter === option.value} onClick={() => setFilter(option.value)}>{option.label}{counts[option.value] > 0 && <span>{counts[option.value]}</span>}</button>)}
        </div>
      </div>
      {contacts === undefined ? <LoadingRows label="Loading contacts" rows={6} /> : filtered?.length === 0 ? <EmptyState icon={MessageCircle} title={search ? "No matches" : filter === "needs_reply" ? "Nothing waiting on you" : "No conversations yet"} description={search ? "Try a different name, number, or word from the conversation." : filter === "needs_reply" ? "Every recent customer message has a reply recorded." : "New messages appear after you connect WhatsApp."} action={!search && filter === "all" && !workspace.readOnly && workspace.state !== "connected" ? <Link href="/settings?section=connection" className={buttonClass.secondary}>Connect WhatsApp</Link> : undefined} /> : <ul className={styles.contacts}>{filtered?.map((contact) => <li key={contact.customerId}><Link className={styles.contactButton} href={`/pipeline?contact=${encodeURIComponent(contact.customerId)}`} aria-current={selectedId === contact.customerId ? "page" : undefined} data-active={selectedId === contact.customerId} scroll={false} prefetch={false}>
        <span className={styles.avatar} data-tone={avatarTone(contact.name)} aria-hidden="true">{contact.isGroup ? <UsersRound size={17} aria-hidden="true" /> : initials(contact.name)}</span>
        <div className={styles.contactText}>
          <div className={styles.contactTop}><strong>{contact.name}</strong><time dateTime={new Date(contact.lastActivityAt).toISOString()}>{chatListTime(contact.lastActivityAt, workspace.timezone)}</time></div>
          <div className={styles.contactBottom}>
            <p data-awaiting={contact.lastMessageRole === "customer" || undefined}>
              {contact.lastMessageText ? <>{previewIcon(contact.lastMessageType)}<span className={styles.contactPreview}>{contact.lastMessageRole === "owner" ? "You: " : ""}{contact.lastMessageText}</span></> : <span className={styles.contactEmpty}>No retained messages</span>}
            </p>
            {contact.aiPaused && <span className={styles.chatAiBadge} data-source={contact.aiPausedSource ?? "manual"} title={contact.aiPausedSource === "auto_non_business" ? (contact.aiPausedReason || "Automatically paused because this looks like a personal conversation") : "AI is turned off for this conversation"}>{contact.aiPausedSource === "auto_non_business" ? "Personal" : "AI off"}</span>}
          </div>
        </div>
      </Link></li>)}</ul>}
      {contacts !== undefined && filtered && filtered.length > 0 && <p className={styles.listFootnote}>{contacts.length > 50 ? "Showing the 50 most recent chats." : `${filtered.length} of ${contacts.length} shown`}</p>}
    </section>
    {selectedContact ? <Conversation key={selectedContact.customerId} workspace={workspace} contact={selectedContact} onBack={returnToList} /> : selectedId ? <div className={styles.conversationEmpty} data-feedback>{lookup === null ? <EmptyState title="Conversation unavailable" description="Choose a recent conversation or check whether the contact was removed." action={<Link href="/pipeline" replace scroll={false} className={buttonClass.secondary}>Back to recent conversations</Link>} /> : <LoadingRows label="Opening conversation" rows={5} />}</div> : <div className={styles.conversationEmpty}><EmptyState icon={MessageCircle} title="Your conversations, together" description="Select a customer or group to read the captured history, reply, and record what happened." /></div>}
  </div>;
}

type InboxMessage = NonNullable<ReturnType<typeof useQuery<typeof api.foundation.messages>>>[number];
type ConversationIntelligence = NonNullable<ReturnType<typeof useQuery<typeof api.commerceIntelligence.conversationIntelligence>>>;
type CustomerCommunication = NonNullable<ReturnType<typeof useQuery<typeof api.compliance.customerCommunication>>>;
type SaveConversationOutcome = ReturnType<typeof useMutation<typeof api.commerceIntelligence.recordOutcome>>;

/* ── Conversation thread ──────────────────────────────────── */

function Conversation({ workspace, contact, onBack }: { workspace: Workspace; contact: WorkspaceContact; onBack: () => void }) {
  const messages = useQuery(api.foundation.messages, { businessId: workspace.businessId, customerId: contact.customerId });
  const intelligence = useQuery(api.commerceIntelligence.conversationIntelligence, contact.isGroup ? "skip" : { businessId: workspace.businessId, customerId: contact.customerId });
  const communication = useQuery(api.compliance.customerCommunication, contact.isGroup ? "skip" : { businessId: workspace.businessId, customerId: contact.customerId });
  const deleteCustomer = useMutation(api.foundation.deleteCustomer);
  const recordOutcome = useMutation(api.commerceIntelligence.recordOutcome);
  const setConversationAi = useOptimisticSetConversationAi();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [togglingAi, setTogglingAi] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [atBottom, setAtBottom] = useState(true);
  const messagesRef = useRef<HTMLOListElement>(null);
  const whatsapp = whatsappLink(contact.identity, contact.isGroup);
  const opportunitiesHref = contact.conversationId ? `/pipeline?view=opportunities&chat=${encodeURIComponent(contact.customerId)}&conversation=${encodeURIComponent(contact.conversationId)}` : null;
  const aiPaused = contact.aiPaused === true;
  const autoPausedPersonal = aiPaused && contact.aiPausedSource === "auto_non_business";
  const canToggleAi = Boolean(contact.conversationId) && !togglingAi && !(aiPaused && workspace.readOnly);

  async function toggleConversationAi(nextEnabled: boolean) {
    if (!contact.conversationId || togglingAi) return;
    if (nextEnabled && workspace.readOnly) return;
    setTogglingAi(true);
    setFeedback(null);
    try {
      await setConversationAi({
        businessId: workspace.businessId,
        conversationId: contact.conversationId,
        enabled: nextEnabled,
      });
      setFeedback({
        text: nextEnabled
          ? "AI turned back on for this conversation. Pipelixr will remember your choice."
          : "AI turned off for this conversation. Messages will still sync.",
      });
    } catch {
      setFeedback({ text: "We couldn't update AI for this conversation. Please try again.", error: true });
    } finally {
      setTogglingAi(false);
    }
  }

  const ordered = useMemo(() => (messages ? messages.slice().reverse() : []), [messages]);

  useEffect(() => {
    if (!atBottom) return;
    const list = messagesRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [ordered.length, atBottom]);

  function trackScroll() {
    const list = messagesRef.current;
    if (!list) return;
    setAtBottom(list.scrollHeight - list.scrollTop - list.clientHeight < 140);
  }

  function jumpToLatest() {
    const list = messagesRef.current;
    if (list) list.scrollTo({ top: list.scrollHeight, behavior: "smooth" });
    setAtBottom(true);
  }

  async function removeContact() {
    if (deleting) return;
    setDeleting(true);
    setFeedback(null);
    try { await deleteCustomer({ businessId: workspace.businessId, customerId: contact.customerId }); setConfirmDelete(false); onBack(); }
    catch { setFeedback({ text: "We couldn't request deletion. Please try again.", error: true }); setConfirmDelete(false); }
    finally { setDeleting(false); }
  }

  return <section className={styles.conversation} aria-label={`Conversation with ${contact.name}`} data-details={detailsOpen ? "true" : "false"}>
    <div className={styles.threadPane}>
      <header className={styles.chatHeader}>
        <button className={styles.mobileBack} aria-label="Back to conversations" onClick={onBack}><ArrowLeft size={20} aria-hidden="true" /></button>
        <span className={styles.chatAvatar} data-tone={avatarTone(contact.name)} aria-hidden="true">{contact.isGroup ? <UsersRound size={19} aria-hidden="true" /> : initials(contact.name)}</span>
        <div className={styles.chatIdentity}>
          <strong>{contact.name}</strong>
          <p>{contact.isGroup ? "Group conversation" : displayIdentity(contact.identity)} · {messages ? `${messages.length} retained ${messages.length === 1 ? "message" : "messages"}` : "Loading…"}</p>
        </div>
        <div className={styles.chatActions}>
          {contact.conversationId && (
            <button
              type="button"
              className={styles.chatAiToggle}
              data-state={aiPaused ? (autoPausedPersonal ? "personal" : "off") : "on"}
              aria-pressed={!aiPaused}
              disabled={!canToggleAi}
              title={aiPaused
                ? (autoPausedPersonal
                  ? `Auto-paused: ${contact.aiPausedReason || "looks like a personal chat"}. Click to turn AI back on.`
                  : "AI is off for this conversation. Click to turn AI back on.")
                : "AI is enabled for this conversation. Click to turn AI off."}
              onClick={() => void toggleConversationAi(aiPaused)}
            >
              {aiPaused ? <BotOff size={14} aria-hidden="true" /> : <Bot size={14} aria-hidden="true" />}
              <span>{aiPaused ? (autoPausedPersonal ? "Personal · AI off" : "AI off") : "AI on"}</span>
            </button>
          )}
          {opportunitiesHref && <Link href={opportunitiesHref} className={styles.chatIconButton} aria-label="View opportunities from this conversation" title="Opportunities"><TrendingUp size={17} aria-hidden="true" /></Link>}
          {whatsapp && <a href={whatsapp} className={styles.chatIconButton} target="_blank" rel="noopener noreferrer" aria-label="Open this chat in WhatsApp" title="Open in WhatsApp"><ExternalLink size={17} aria-hidden="true" /></a>}
          <button type="button" className={styles.chatIconButton} aria-label={detailsOpen ? "Hide conversation details" : "Show conversation details"} aria-expanded={detailsOpen} aria-controls="conversation-details" title="Conversation details" onClick={() => setDetailsOpen((open) => !open)}>{detailsOpen ? <X size={18} aria-hidden="true" /> : <Info size={18} aria-hidden="true" />}</button>
        </div>
      </header>
      {aiPaused && (
        <div className={styles.threadNotice}>
          <div className={styles.aiPausedBanner} data-source={autoPausedPersonal ? "personal" : "manual"} role="status">
            <BotOff size={15} aria-hidden="true" />
            <p>
              {autoPausedPersonal ? (
                <><strong>Pipelixr turned off AI here</strong> because this looks like a personal conversation{contact.aiPausedReason ? ` (${contact.aiPausedReason.toLowerCase()})` : ""}. Messages still sync.</>
              ) : (
                <><strong>AI is turned off for this conversation.</strong> New messages still sync, and automated replies and follow-ups are paused.</>
              )}
            </p>
            {contact.conversationId && !workspace.readOnly && (
              <button type="button" className={styles.aiPausedAction} disabled={togglingAi} onClick={() => void toggleConversationAi(true)}>
                Turn AI on
              </button>
            )}
          </div>
        </div>
      )}
      {feedback && <div className={styles.threadNotice}><Notice feedback={feedback} /></div>}
      <div className={styles.threadBody}>
        {messages === undefined ? <LoadingRows label="Loading messages" rows={5} /> : messages.length === 0 ? <EmptyState icon={MessageCircle} title="No retained messages" description="Older messages may have been removed under your retention policy." /> : <>
          <ol ref={messagesRef} className={styles.messages} aria-label="Message history" onScroll={trackScroll}>
            {ordered.map((message, index) => {
              const previous = ordered[index - 1] as InboxMessage | undefined;
              const next = ordered[index + 1] as InboxMessage | undefined;
              const newDay = !previous || dayStamp(previous.timestamp, workspace.timezone) !== dayStamp(message.timestamp, workspace.timezone);
              const continuesPrevious = !newDay && previous?.role === message.role && message.timestamp - previous.timestamp < 5 * 60_000;
              const continuesNext = next?.role === message.role && next.timestamp - message.timestamp < 5 * 60_000 && dayStamp(next.timestamp, workspace.timezone) === dayStamp(message.timestamp, workspace.timezone);
              return <FragmentWithDivider key={message.messageId} divider={newDay ? dayLabel(message.timestamp, workspace.timezone) : null}>
                <MessageBubble message={message} contact={contact} workspace={workspace} grouped={continuesPrevious} tail={!continuesNext} />
              </FragmentWithDivider>;
            })}
          </ol>
          {!atBottom && <button type="button" className={styles.jumpToLatest} onClick={jumpToLatest}><ChevronDown size={14} aria-hidden="true" />Jump to latest</button>}
        </>}
      </div>
      {!workspace.readOnly && workspace.connectionProvider === "meta" && !contact.isGroup
        ? <div className={styles.composer}><MetaWhatsAppReply workspace={workspace} contact={contact} /></div>
        : <ComposerFallback workspace={workspace} contact={contact} whatsapp={whatsapp} />}
    </div>
    {detailsOpen && <ConversationDetails id="conversation-details" workspace={workspace} contact={contact} togglingAi={togglingAi} onToggleAi={(nextEnabled) => void toggleConversationAi(nextEnabled)} onClose={() => setDetailsOpen(false)} onRequestDelete={() => setConfirmDelete(true)} intelligence={intelligence} communication={communication} recordOutcome={recordOutcome} />}
    <ConfirmDialog open={confirmDelete} onClose={() => setConfirmDelete(false)} onConfirm={() => void removeContact()} busy={deleting} title="Delete stored contact data?" description="This removes the stored conversation from Pipelixr and prevents re-import. It does not delete messages from WhatsApp." confirmLabel="Delete contact data" />
  </section>;
}

function FragmentWithDivider({ divider, children }: { divider: string | null; children: ReactNode }) {
  return <>{divider && <li className={styles.dayDivider}><span>{divider}</span></li>}{children}</>;
}

function MessageBubble({ message, contact, workspace, grouped, tail }: { message: InboxMessage; contact: WorkspaceContact; workspace: Workspace; grouped: boolean; tail: boolean }) {
  const replyFeedback = useOptimisticReplyFeedback();
  const media = message.type !== "text" && message.type !== "unsupported";
  const note = message.type === "audio"
    ? (message.transcriptionState === "pending" ? "Transcribing voice note" : message.transcriptionState === "completed" ? "Voice note transcribed" : message.transcriptionState === "failed" ? "Transcription needs review" : null)
    : message.type === "image"
      ? (message.imageAnalysisState === "pending" ? "Analyzing image" : message.imageAnalysisState === "completed" ? "Image analyzed" : message.imageAnalysisState === "failed" ? "Image needs review" : null)
      : message.manualReview ? "Media or shortened message · review in WhatsApp" : null;

  return <li className={styles.message} data-role={message.role} data-grouped={grouped} data-tail={tail} data-media={media}>
    <div className={styles.messageBubble}>
      {contact.isGroup && message.role === "customer" && message.senderName && <span className={styles.senderName}>{message.senderName}</span>}
      {message.type === "audio" ? <div className={styles.mediaBody}>
        <span className={styles.mediaLabel}><Mic size={14} aria-hidden="true" />Voice note</span>
        {message.transcript ? <p className={styles.transcript}>{message.transcript}</p> : <p className={styles.mediaPlaceholder}>Open in WhatsApp to listen.</p>}
      </div> : message.type === "image" ? <div className={styles.mediaBody}>
        <span className={styles.mediaLabel}><ImageIcon size={14} aria-hidden="true" />Photo</span>
        {message.mediaUrl && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={message.mediaUrl} alt="Photo" loading="lazy" className={styles.mediaImage} />
        )}
        {message.text && <p className={styles.transcript}>{message.text}</p>}
      </div> : message.type === "video" || message.type === "document" || message.type === "location" ? <div className={styles.mediaBody}>
        <span className={styles.mediaLabel}>
          {message.type === "video" ? <Video size={14} aria-hidden="true" /> : message.type === "document" ? <FileText size={14} aria-hidden="true" /> : <MapPin size={14} aria-hidden="true" />}
          {message.type === "video" ? "Video" : message.type === "document" ? (message.fileName || "Document") : "Location"}
        </span>
        {message.type === "video" && message.mediaUrl && <video src={message.mediaUrl} controls preload="metadata" playsInline className={styles.mediaVideo} />}
        {message.text && <p className={styles.transcript}>{message.text}</p>}
      </div> : message.text ? <p className={styles.messageText}>{message.text}</p> : <p className={styles.mediaPlaceholder}>[{message.type} message. View in WhatsApp]</p>}
      {note && <span className={styles.messageNote}>{note}</span>}
      <span className={styles.bubbleMeta}>
        <span className={styles.messageAuthor}>{message.role === "owner" ? (message.assistantGenerated ? "Pipelixr" : "You") : message.role === "customer" ? "" : "System"}</span>
        <time dateTime={new Date(message.timestamp).toISOString()} title={formatDate(message.timestamp, workspace.timezone)}>{timeOf(message.timestamp, workspace.timezone)}</time>
        {message.role === "owner" && <Check size={13} aria-hidden="true" />}
      </span>
    </div>
    {message.assistantGenerated && <div className={styles.replyRating} aria-label="Rate this automated reply">
      <span>Playbook reply</span>
      <button type="button" aria-pressed={message.replyFeedback === "correct"} aria-label="Correct" title="Correct" onClick={() => void replyFeedback({ businessId: workspace.businessId, interactionId: message.messageId, rating: "correct" })}><ThumbsUp size={12} aria-hidden="true" /></button>
      <button type="button" aria-pressed={message.replyFeedback === "wrong"} aria-label="Wrong" title="Wrong" onClick={() => void replyFeedback({ businessId: workspace.businessId, interactionId: message.messageId, rating: "wrong" })}><ThumbsDown size={12} aria-hidden="true" /></button>
      <button type="button" aria-pressed={message.replyFeedback === "unsupported"} onClick={() => void replyFeedback({ businessId: workspace.businessId, interactionId: message.messageId, rating: "unsupported" })}>Unsupported</button>
    </div>}
  </li>;
}

function ComposerFallback({ workspace, contact, whatsapp }: { workspace: Workspace; contact: WorkspaceContact; whatsapp: string | null }) {
  const reason = workspace.readOnly ? "Your workspace is read-only. You can still read past messages." : contact.isGroup ? "Pipelixr doesn't send group replies. Answer in WhatsApp to keep the group flow." : "Reply in the WhatsApp Business app. Inbox replies are available on Meta-connected numbers.";
  return <div className={styles.composer}>
    <div className={styles.composerLocked}>
      <span className={styles.composerLockedText}>{reason}</span>
      {whatsapp && <a href={whatsapp} className={buttonClass.secondary} target="_blank" rel="noopener noreferrer">Open WhatsApp<ExternalLink size={13} aria-hidden="true" /></a>}
    </div>
  </div>;
}

/* ── Conversation details ─────────────────────────────────── */

function ConversationDetails({ id, workspace, contact, intelligence, communication, togglingAi, onToggleAi, onClose, onRequestDelete, recordOutcome }: {
  id: string; workspace: Workspace; contact: WorkspaceContact; intelligence: ConversationIntelligence | undefined; communication: CustomerCommunication | undefined;
  togglingAi: boolean; onToggleAi: (nextEnabled: boolean) => void;
  onClose: () => void; onRequestDelete: () => void; recordOutcome: SaveConversationOutcome;
}) {
  const aiPaused = contact.aiPaused === true;
  const autoPausedPersonal = aiPaused && contact.aiPausedSource === "auto_non_business";
  const verifyMemory = useOptimisticVerifyMemory();
  const completeCommitment = useOptimisticCompleteCommitment();
  const recordCommunication = useMutation(api.compliance.recordCustomerCommunication);
  const [evidence, setEvidence] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);

  async function setCommunication(decision: "marketing_granted" | "marketing_withdrawn") {
    if (busy) return;
    if (decision === "marketing_withdrawn" && !window.confirm("Suppress automated messages to this customer? This records an opt-out.")) return;
    setBusy(true);
    setFeedback(null);
    try {
      await recordCommunication({ businessId: workspace.businessId, customerId: contact.customerId, decision, ...(decision === "marketing_granted" ? { evidence: evidence.trim() } : {}) });
      if (decision === "marketing_granted") setEvidence("");
      setFeedback({ text: decision === "marketing_granted" ? "Marketing consent recorded with evidence." : "Communication opt-out recorded. Automated replies are suppressed." });
    } catch { setFeedback({ text: decision === "marketing_granted" ? "Consent could not be recorded. Include clear evidence and try again." : "The opt-out could not be recorded. Try again.", error: true }); }
    finally { setBusy(false); }
  }

  return <aside id={id} className={styles.conversationDetails} aria-label="Conversation details">
    <header className={styles.detailsHeader}>
      <strong>Conversation details</strong>
      <button type="button" className={styles.chatIconButton} onClick={onClose} aria-label="Close conversation details"><X size={17} aria-hidden="true" /></button>
    </header>
    <div className={styles.detailsScroll}>
      <section className={styles.detailsProfile}>
        <span className={styles.detailsAvatar} data-tone={avatarTone(contact.name)} aria-hidden="true">{contact.isGroup ? <UsersRound size={24} aria-hidden="true" /> : initials(contact.name)}</span>
        <strong>{contact.name}</strong>
        <p>{displayIdentity(contact.identity, contact.isGroup)}</p>
      </section>

      <dl className={styles.detailsFacts}>
        <div><dt>Contact type</dt><dd>{contact.isGroup ? "WhatsApp group" : "Direct chat"}</dd></div>
        <div><dt>First inbound</dt><dd>{contact.firstInboundAt ? formatDate(contact.firstInboundAt, workspace.timezone) : "Not recorded"}</dd></div>
        <div><dt>Last activity</dt><dd>{formatDate(contact.lastActivityAt, workspace.timezone)}</dd></div>
      </dl>

      {contact.conversationId && <section className={styles.detailsSection}>
        <div className={styles.detailsSectionHead}>
          <h3>{aiPaused ? <BotOff size={14} aria-hidden="true" /> : <Bot size={14} aria-hidden="true" />}AI for this chat</h3>
          <Pill tone={aiPaused ? (autoPausedPersonal ? "warning" : "neutral") : "positive"}>{aiPaused ? (autoPausedPersonal ? "Auto-paused" : "Turned off") : "Active"}</Pill>
        </div>
        <p className={styles.helper}>
          {autoPausedPersonal
            ? `Pipelixr paused AI automatically because this looks like a personal conversation${contact.aiPausedReason ? ` (${contact.aiPausedReason})` : ""}. Turn it back on if this is a customer.`
            : aiPaused
              ? "Automated replies, follow-ups, voice-note transcription, and image analysis are paused for this thread. Messages still sync."
              : contact.aiManualOverride
                ? "You chose to keep AI on for this conversation. Pipelixr will not auto-pause it as personal."
                : "Pipelixr watches this chat and automatically pauses AI if it looks like a personal conversation with family or friends."}
        </p>
        <div className={styles.actions}>
          <button
            type="button"
            className={aiPaused ? buttonClass.primary : buttonClass.secondary}
            disabled={togglingAi || (aiPaused && workspace.readOnly)}
            onClick={() => onToggleAi(aiPaused)}
          >
            {aiPaused ? <Bot size={14} aria-hidden="true" /> : <BotOff size={14} aria-hidden="true" />}
            {aiPaused ? "Turn AI back on" : "Turn AI off"}
          </button>
        </div>
      </section>}

      {!contact.isGroup && communication && <section className={styles.detailsSection}>
        <div className={styles.detailsSectionHead}><h3><Megaphone size={14} aria-hidden="true" />Communication permission</h3><Pill tone={communication.state === "marketing_opted_in" ? "positive" : communication.state === "opted_out" ? "danger" : "neutral"}>{communication.state === "marketing_opted_in" ? "Marketing consent" : communication.state === "opted_out" ? "Opted out" : communication.state === "service_only" ? "Service replies only" : "No recorded permission"}</Pill></div>
        <p className={styles.helper}>Inbound messages allow relevant service replies only. Status views, inferred interest, or having a phone number do not establish marketing consent. STOP and similar keywords immediately suppress automated replies.</p>
        {communication.marketingEvidence && <p className={styles.helper}><strong>Recorded evidence:</strong> {communication.marketingEvidence}</p>}
        {!workspace.readOnly && <>
          <label className={styles.field}>Evidence of explicit marketing consent<textarea className={`${styles.input} ${styles.textarea}`} value={evidence} maxLength={500} disabled={busy} onChange={(event) => setEvidence(event.target.value)} placeholder="Where, when, and what the customer agreed to. Do not use a status view as evidence." /><span className={styles.fieldHelp}>At least 10 characters. This creates an immutable consent record.</span></label>
          <div className={styles.actions}>
            <button type="button" className={buttonClass.secondary} disabled={busy || evidence.trim().length < 10} onClick={() => void setCommunication("marketing_granted")}>Record marketing consent</button>
            <button type="button" className={buttonClass.danger} disabled={busy || communication.state === "opted_out"} onClick={() => void setCommunication("marketing_withdrawn")}>Suppress communication</button>
          </div>
        </>}
        <Notice feedback={feedback} />
      </section>}

      {!contact.isGroup && intelligence?.qualification && <section className={styles.detailsSection}>
        <div className={styles.detailsSectionHead}><h3><ShieldCheck size={14} aria-hidden="true" />Lead qualification</h3><Pill tone={intelligence.qualification.status === "qualified" ? "positive" : intelligence.qualification.status === "not_qualified" ? "danger" : "neutral"}>{titleCase(intelligence.qualification.status)}</Pill></div>
        <p className={styles.detailsLead}><strong>{intelligence.qualification.score}% complete</strong> · {intelligence.qualification.fitReason || "Pipelixr is gathering the details your business requires."}</p>
        {intelligence.qualification.answers.length > 0 && <ul className={styles.detailList}>{intelligence.qualification.answers.map((answer) => <li key={answer.field}><span>{titleCase(answer.field)}</span><strong>{answer.value}</strong></li>)}</ul>}
        {intelligence.qualification.missingFields.length > 0 && <p className={styles.helper}><strong>Still needed:</strong> {intelligence.qualification.missingFields.map(titleCase).join(", ")}</p>}
      </section>}

      {!contact.isGroup && <ConversationAppointments businessId={workspace.businessId} customerId={contact.customerId} timezone={workspace.timezone} />}

      {!contact.isGroup && intelligence && (intelligence.memories.length > 0 || intelligence.commitments.length > 0 || intelligence.payments.length > 0) && <section className={styles.detailsSection}>
        <div className={styles.detailsSectionHead}><h3><Brain size={14} aria-hidden="true" />What Pipelixr remembers</h3></div>
        {intelligence.memories.length > 0 && <div className={styles.detailGroup}>
          <h4>Customer details to confirm</h4>
          <ul className={styles.detailList}>{intelligence.memories.map((memory) => <li key={memory.id}>
            <div className={styles.detailItemMain}><span>{titleCase(memory.key)}</span><strong>{memory.value}</strong></div>
            <Pill tone={memory.state === "verified" ? "positive" : "neutral"}>{titleCase(memory.state)}</Pill>
            {memory.state !== "verified" && memory.state !== "forgotten" && <div className={styles.detailItemActions}><button className={buttonClass.secondary} onClick={() => void verifyMemory({ businessId: workspace.businessId, memoryId: memory.id, state: "verified" })}>Confirm</button><button className={buttonClass.ghost} onClick={() => void verifyMemory({ businessId: workspace.businessId, memoryId: memory.id, state: "forgotten" })}>Forget</button></div>}
          </li>)}</ul>
        </div>}
        {intelligence.commitments.length > 0 && <div className={styles.detailGroup}>
          <h4>Open promises</h4>
          <ul className={styles.detailList}>{intelligence.commitments.map((item) => <li key={item.id}>
            <div className={styles.detailItemMain}><span>{item.dueAt ? formatDate(item.dueAt, workspace.timezone) : "No due time detected"}</span><strong>{item.summary}</strong></div>
            <Pill tone={item.state === "overdue" ? "danger" : "neutral"}>{titleCase(item.state)}</Pill>
            <div className={styles.detailItemActions}><button className={buttonClass.secondary} onClick={() => void completeCommitment({ businessId: workspace.businessId, commitmentId: item.id, state: "completed" })}><CheckCheck size={13} aria-hidden="true" />Done</button></div>
          </li>)}</ul>
        </div>}
        {intelligence.payments.length > 0 && <div className={styles.detailGroup}>
          <h4>Payment receipts</h4>
          <ul className={styles.detailList}>{intelligence.payments.map((proof) => <li key={proof.id}><div className={styles.detailItemMain}><strong>{proof.verificationState === "verified" ? "Independently verified" : "Not verified"}</strong><span>{proof.reason || "Receipt saved for review."}</span></div></li>)}</ul>
        </div>}
      </section>}

      {!contact.isGroup && intelligence?.conversationId && <ConversationOutcomeEditor key={`${intelligence.latestOutcome?.id ?? "new"}:${intelligence.latestOutcome?.occurredAt ?? 0}`} workspace={workspace} contact={contact} intelligence={intelligence} save={recordOutcome} />}

      <section className={styles.detailsSection}>
        <div className={styles.detailsSectionHead}><h3>Stored data</h3></div>
        <p className={styles.helper}>Deleting removes the stored conversation from Pipelixr and prevents re-import. Messages stay in WhatsApp.</p>
        <button type="button" className={buttonClass.danger} onClick={onRequestDelete}><Trash2 size={14} aria-hidden="true" />Delete stored contact data</button>
      </section>
    </div>
  </aside>;
}

function ConversationOutcomeEditor({ workspace, contact, intelligence, save }: { workspace: Workspace; contact: WorkspaceContact; intelligence: ConversationIntelligence; save: SaveConversationOutcome }) {
  const current = intelligence.latestOutcome;
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const [outcome, setOutcome] = useState<ConversationOutcome | "">(current?.outcome ?? "");
  const [value, setValue] = useState(current?.value ? String(current.value) : "");
  const [objection, setObjection] = useState(current?.objection ?? "");
  const [campaign, setCampaign] = useState(current?.sourceCampaignId ?? current?.sourceAdId ?? "");
  const [busy, setBusy] = useState(false);
  const [resultFeedback, setResultFeedback] = useState<Feedback>(null);

  if (workspace.readOnly) return current ? <section className={styles.detailsSection}><div className={styles.detailsSectionHead}><h3><TrendingUp size={14} aria-hidden="true" />Recorded result</h3></div><p className={styles.detailsLead}><strong>{outcomeLabel(current.outcome)}</strong></p></section> : null;

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!outcome || busy || !intelligence.conversationId) return;
    const parsedValue = value.trim() ? Number(value) : undefined;
    if (outcome === "paid" && parsedValue !== undefined && (!Number.isFinite(parsedValue) || parsedValue < 0)) {
      setResultFeedback({ text: "Enter a valid sale value.", error: true });
      return;
    }
    setBusy(true);
    setResultFeedback(null);
    try {
      await save({
        businessId: workspace.businessId,
        customerId: contact.customerId,
        conversationId: intelligence.conversationId,
        outcome,
        ...(outcome === "paid" && parsedValue !== undefined ? { value: Math.round(parsedValue) } : {}),
        ...(objection.trim() ? { objection: objection.trim() } : {}),
        ...(campaign.trim() ? { sourceCampaignId: campaign.trim() } : {}),
      });
      setResultFeedback({ text: current ? "Result updated." : "Result recorded." });
    } catch {
      setResultFeedback({ text: "We couldn't save this result. Please try again.", error: true });
      if (detailsRef.current) detailsRef.current.open = true;
    } finally {
      setBusy(false);
    }
  }

  return <details ref={detailsRef} className={`${styles.detailsSection} ${styles.outcomeSection}`}>
    <summary className={styles.outcomeSummary}><TrendingUp size={14} aria-hidden="true" /><span className={styles.disclosureLabel}>Record result</span>{current && <Pill tone={current.outcome === "paid" ? "positive" : "neutral"}>{outcomeLabel(current.outcome)}</Pill>}<ChevronDown className={styles.disclosureChevron} size={15} aria-hidden="true" /></summary>
    <form className={`${styles.form} ${styles.outcomeForm}`} onSubmit={submit}>
      <label className={styles.field}>Result<select className={styles.input} value={outcome} disabled={busy} onChange={(event) => setOutcome(event.target.value as ConversationOutcome | "")}><option value="">Choose what happened</option>{conversationOutcomes.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select><span className={styles.fieldHelp}>Qualified means your business has personally confirmed the lead is a real fit.</span></label>
      {outcome === "paid" && <label className={styles.field}>Sale value, optional<input className={styles.input} inputMode="numeric" placeholder="For example, 25000" value={value} disabled={busy} onChange={(event) => setValue(event.target.value.replace(/[^0-9]/g, ""))} /></label>}
      <label className={styles.field}>Reason or objection, optional<input className={styles.input} placeholder="For example, delivery fee" value={objection} disabled={busy} onChange={(event) => setObjection(event.target.value)} /></label>
      <label className={styles.field}>Ad or campaign name, optional<input className={styles.input} placeholder="For example, Black Friday Instagram" value={campaign} disabled={busy} onChange={(event) => setCampaign(event.target.value)} /></label>
      <div className={styles.formFooter}><button className={buttonClass.primary} disabled={busy || !outcome}>{busy ? "Saving…" : current ? "Update result" : "Save result"}</button></div>
      <p className={styles.fieldHelp}>This updates the result for this conversation and your Insights report.</p>
      <Notice feedback={resultFeedback} />
    </form>
  </details>;
}

/* ── Opportunities ────────────────────────────────────────── */

type OpportunityCategory = "all" | "opportunity" | "question" | "complaint" | "commitment";
type OpportunityFilter = "all" | "open" | "in_progress" | "attention";

function Opportunities({ workspace }: { workspace: Workspace }) {
  const opportunities = useQuery(api.communityEngine.list, { businessId: workspace.businessId, includeClosed: false });
  const searchParams = useSearchParams();
  const focusConversation = searchParams.get("conversation");
  const focusChat = searchParams.get("chat");
  const focusKey = focusConversation ?? focusChat;
  // A limited queue could hide the linked card, so a fresh deep link starts
  // from the unfiltered list. Adjust during render rather than in an effect.
  const [filters, setFilters] = useState<{ focus: string | null; filter: OpportunityFilter; category: OpportunityCategory }>({ focus: focusKey, filter: "all", category: "all" });
  if (filters.focus !== focusKey) setFilters({ focus: focusKey, filter: "all", category: "all" });
  const { filter, category } = filters;

  const counts = useMemo(() => {
    const all = opportunities ?? [];
    return {
      all: all.length,
      open: all.filter((item) => item.state === "open").length,
      in_progress: all.filter((item) => item.state === "in_progress").length,
      attention: all.filter((item) => item.urgency === "high" || item.category === "complaint").length,
    } satisfies Record<OpportunityFilter, number>;
  }, [opportunities]);

  const setFilter = (next: OpportunityFilter) => setFilters((current) => ({ ...current, filter: next }));
  const setCategory = (next: OpportunityCategory) => setFilters((current) => ({ ...current, category: next }));

  const filtered = useMemo(() => (opportunities ?? [])
    .filter((item) => filter === "all" || (filter === "attention" ? item.urgency === "high" || item.category === "complaint" : item.state === filter))
    .filter((item) => category === "all" || item.category === category)
    .sort((a, b) => Number(isFocused(b, focusChat, focusConversation)) - Number(isFocused(a, focusChat, focusConversation))), [opportunities, filter, category, focusChat, focusConversation]);

  if (opportunities === undefined) return <LoadingRows label="Loading opportunities" />;

  const categoryOptions: { value: OpportunityCategory; label: string }[] = [
    { value: "all", label: "All types" }, { value: "opportunity", label: "Sales" }, { value: "question", label: "Questions" },
    { value: "complaint", label: "Complaints" }, { value: "commitment", label: "Commitments" },
  ];
  const stateOptions: { value: OpportunityFilter; label: string }[] = [
    { value: "all", label: "All" }, { value: "open", label: "Open" }, { value: "in_progress", label: "Handling" }, { value: "attention", label: "Needs care" },
  ];

  return <section className={styles.opportunityScreen} aria-label="Opportunity inbox">
    <div className={styles.tabIntro}>
      <div><h2>Opportunity inbox</h2><p>Buying interest, questions, commitments, and complaints from enabled groups and private chats — with the original message as evidence.</p></div>
      <div className={styles.tabStats}>
        <div className={styles.tabStat}><strong>{counts.open}</strong><span>Open</span></div>
        <div className={styles.tabStat} data-tone="warning"><strong>{counts.attention}</strong><span>Need care</span></div>
        <div className={styles.tabStat} data-tone="positive"><strong>{counts.in_progress}</strong><span>Handling</span></div>
      </div>
    </div>
    <div className={styles.filterBar}>
      <div className={styles.chatFilters} role="group" aria-label="Filter opportunities by state">
        {stateOptions.map((option) => <button key={option.value} type="button" className={styles.chatFilter} aria-pressed={filter === option.value} onClick={() => setFilter(option.value)}>{option.label}{counts[option.value] > 0 && <span>{counts[option.value]}</span>}</button>)}
      </div>
      <div className={styles.chatFilters} role="group" aria-label="Filter opportunities by type">
        {categoryOptions.map((option) => <button key={option.value} type="button" className={styles.chatFilter} aria-pressed={category === option.value} onClick={() => setCategory(option.value)}>{option.label}</button>)}
      </div>
    </div>
    {filtered.length === 0 ? <div className={styles.card}><EmptyState icon={TrendingUp} title={opportunities.length === 0 ? "No opportunities need attention" : "Nothing matches this filter"} description={opportunities.length === 0 ? "Relevant WhatsApp messages will appear here automatically." : "Try a different state or type to see more."} /></div>
      : <div className={styles.opportunityList}>{filtered.map((opportunity) => <OpportunityCard key={opportunity.opportunityId} workspace={workspace} opportunity={opportunity} focused={isFocused(opportunity, focusChat, focusConversation)} />)}</div>}
  </section>;
}

function isFocused(opportunity: Opportunity, chat: string | null, conversation: string | null) {
  if (conversation) return opportunity.conversationId === conversation;
  if (chat) return opportunity.customerId === chat;
  return false;
}

type Opportunity = NonNullable<ReturnType<typeof useQuery<typeof api.communityEngine.list>>>[number];

function OpportunityCard({ workspace, opportunity, focused = false }: { workspace: Workspace; opportunity: Opportunity; focused?: boolean }) {
  const update = useOptimisticUpdateOpportunity();
  const recordOutcome = useOptimisticRecordOpportunityOutcome();
  const setPrivateHandoff = useOptimisticSetPrivateHandoff();
  const consentCandidates = useQuery(api.communityEngine.handoffConsentCandidates, opportunity.sourceType === "group" ? { businessId: workspace.businessId, opportunityId: opportunity.opportunityId } : "skip");
  const [busy, setBusy] = useState(false);
  const [value, setValue] = useState("");
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [consentMessageId, setConsentMessageId] = useState("");
  const cardRef = useRef<HTMLElement>(null);
  const handoffLink = opportunity.participantJid ? whatsappLink(opportunity.participantJid) : null;

  useEffect(() => {
    if (focused) cardRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [focused]);

  async function run(action: () => Promise<unknown>, success: string) { if (busy) return; setBusy(true); setFeedback(null); try { await action(); setFeedback({ text: success }); } catch { setFeedback({ text: "We couldn't save that update. Please try again.", error: true }); } finally { setBusy(false); } }
  const categoryText = opportunity.category === "opportunity" ? "Sales opportunity" : titleCase(opportunity.category);
  const stateText = opportunity.state === "in_progress" ? "Being handled" : titleCase(opportunity.state);
  return <article ref={cardRef} className={styles.opportunityCard} data-urgency={opportunity.urgency} data-state={opportunity.state} data-focused={focused || undefined}>
    <div className={styles.opportunityTop}>
      <span className={styles.avatar}>{opportunity.sourceType === "group" ? <UsersRound size={15} aria-hidden="true" /> : initials(opportunity.customerName)}</span>
      <div className={styles.opportunityIdentity}>
        <strong>{opportunity.participantName || opportunity.customerName}</strong>
        <p>{opportunity.sourceType === "group" ? <><UsersRound size={12} aria-hidden="true" />From {opportunity.sourceName}</> : "Private chat"} · {formatDate(opportunity.createdAt, workspace.timezone)}</p>
      </div>
      <div className={styles.opportunityBadges}>
        {opportunity.urgency === "high" && <Pill tone="danger">High urgency</Pill>}
        <Pill tone={opportunity.category === "complaint" ? "warning" : opportunity.category === "opportunity" ? "positive" : "neutral"}>{categoryText}</Pill>
        <Pill>{stateText}</Pill>
      </div>
    </div>
    <blockquote className={styles.opportunityQuote}>{opportunity.evidenceText}</blockquote>
    {opportunity.isTranscript && <p className={styles.opportunityNote}><Mic size={12} aria-hidden="true" />Transcribed from a voice note</p>}
    <div className={styles.opportunityReasons}>
      <div><span>Why it matters</span><p>{opportunity.reason}</p></div>
      <div data-next="true"><span>Suggested next step</span><p>{opportunity.suggestedNextStep}</p></div>
    </div>
    {opportunity.privateHandoffState === "suggested" && <label className={styles.field}>Message where they agreed<select className={styles.input} value={consentMessageId} onChange={(event) => setConsentMessageId(event.target.value)}><option value="">{consentCandidates?.length ? "Choose their consent message" : "No clear consent message yet"}</option>{consentCandidates?.map((candidate) => <option key={candidate.interactionId} value={candidate.interactionId}>{candidate.text}</option>)}</select><span className={styles.fieldHelp}>Ask in the group first. Pipelixr records their clear “yes” before private chat is allowed.</span></label>}
    <div className={styles.opportunityActions}>
      {opportunity.state === "open" && <button className={buttonClass.secondary} disabled={busy} onClick={() => void run(() => update({ businessId: workspace.businessId, opportunityId: opportunity.opportunityId, state: "in_progress" }), "Marked as being handled.")}>I’m handling this</button>}
      {opportunity.privateHandoffState === "suggested" && <><button className={buttonClass.secondary} disabled={busy || !consentMessageId} onClick={() => void run(() => setPrivateHandoff({ businessId: workspace.businessId, opportunityId: opportunity.opportunityId, state: "consented", consentInteractionId: consentMessageId as Id<"interactions"> }), "Consent evidence recorded. You can now move the conversation privately.")}>Confirm private-chat consent</button><button className={buttonClass.ghost} disabled={busy} onClick={() => void run(() => setPrivateHandoff({ businessId: workspace.businessId, opportunityId: opportunity.opportunityId, state: "declined" }), "Kept in the group.")}>Keep it in the group</button></>}
      {opportunity.privateHandoffState === "consented" && handoffLink && <a className={buttonClass.secondary} href={handoffLink} target="_blank" rel="noopener noreferrer">Open private chat<ExternalLink size={13} aria-hidden="true" /></a>}
      <Link href={`/pipeline?contact=${encodeURIComponent(opportunity.customerId)}`} scroll={false} prefetch={false} className={styles.opportunityChatLink} aria-label={`Open the chat with ${opportunity.customerName}`}><MessageCircle size={13} aria-hidden="true" />Open chat</Link>
      <details className={styles.recordOutcome}>
        <summary>Record outcome<ChevronDown size={14} aria-hidden="true" /></summary>
        <div className={styles.recordOutcomeBody}>
          <form className={styles.inlineForm} onSubmit={(event) => { event.preventDefault(); const amount = value.trim() ? Math.round(Number(value)) : 0; void run(() => recordOutcome({ businessId: workspace.businessId, opportunityId: opportunity.opportunityId, outcome: "won", value: amount }), "Recorded as won and attributed to its source."); }}><label>Sale value, optional<input className={styles.input} inputMode="numeric" placeholder="Optional amount" value={value} onChange={(event) => setValue(event.target.value.replace(/[^0-9]/g, ""))} /></label><button className={buttonClass.primary} disabled={busy}>Mark won</button></form>
          <button className={buttonClass.ghost} disabled={busy} onClick={() => void run(() => recordOutcome({ businessId: workspace.businessId, opportunityId: opportunity.opportunityId, outcome: "lost" }), "Recorded as lost.")}>Mark lost</button>
          <button className={buttonClass.ghost} disabled={busy} onClick={() => void run(() => update({ businessId: workspace.businessId, opportunityId: opportunity.opportunityId, state: "dismissed" }), "Dismissed.")}>Not relevant</button>
        </div>
      </details>
    </div>
    <Notice feedback={feedback} />
  </article>;
}

/* ── Insights ─────────────────────────────────────────────── */

function CommunityInsights({ workspace }: { workspace: Workspace }) {
  const insights = useQuery(api.communityEngine.insights, { businessId: workspace.businessId });
  const privateInsights = useQuery(api.commerceIntelligence.insights, { businessId: workspace.businessId });
  const qualificationInsights = useQuery(api.leadQualification.insights, { businessId: workspace.businessId });
  const suggestions = useQuery(api.communityEngine.knowledge, { businessId: workspace.businessId });
  if (!insights || !privateInsights || !qualificationInsights || suggestions === undefined) return <LoadingRows label="Loading business insights" />;
  const money = (value: number) => new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN", maximumFractionDigits: 0 }).format(value);
  return <div className={styles.insightsScreen}>
    <div className={styles.insightHero}>
      <div className={styles.insightHeroCard} data-tone="accent"><span>Recorded value</span><strong>{money(privateInsights.recordedValue)}</strong><p>Paid private chats</p></div>
      <div className={styles.insightHeroCard}><span>From groups</span><strong>{money(insights.groupRevenue)}</strong><p>Attributed community revenue</p></div>
      <div className={styles.insightHeroCard}><span>Open opportunities</span><strong>{insights.open}</strong><p>{insights.won} won so far</p></div>
      <div className={styles.insightHeroCard} data-tone={insights.complaints > 0 ? "warning" : undefined}><span>Needs care</span><strong>{insights.complaints}</strong><p>{insights.unansweredQuestions} unanswered questions</p></div>
    </div>
    <div className={styles.insightColumns}>
      <section className={styles.stack}>
        <section className={styles.card}>
          <div className={styles.sectionHeading}><div><h2>Automatic lead qualification</h2><p>Pipelixr qualifies one-to-one leads from confirmed conversation details.</p></div><ShieldCheck size={18} aria-hidden="true" /></div>
          <div className={styles.progressRow}>
            <div className={styles.progressTrack} role="img" aria-label={`Average qualification completeness ${qualificationInsights.averageScore}%`}><i style={{ width: `${Math.min(100, Math.max(0, qualificationInsights.averageScore))}%` }} /></div>
            <span>{qualificationInsights.averageScore}% average completion</span>
          </div>
          <div className={styles.metricRows}>
            {[{ label: "Qualified", value: qualificationInsights.qualified, tone: "positive" }, { label: "Still qualifying", value: qualificationInsights.active }, { label: "Not qualified", value: qualificationInsights.notQualified }, { label: "Needs attention", value: qualificationInsights.stalled, tone: "warning" }, { label: "Opted out", value: qualificationInsights.optedOut }].map((metric) => <div className={styles.metricRow} key={metric.label} data-tone={metric.tone}><span>{metric.label}</span><strong>{metric.value}</strong></div>)}
          </div>
          {qualificationInsights.topMissingFields.length > 0 && <div className={styles.qualificationGap}><strong>Most common details still missing</strong><p>{qualificationInsights.topMissingFields.map((item) => `${item.label} (${item.count})`).join(", ")}</p></div>}
        </section>
        <section className={styles.card}>
          <div className={styles.sectionHeading}><div><h2>Private-chat results</h2><p>Results your business or Pipelixr has recorded from one-to-one conversations.</p></div><TrendingUp size={18} aria-hidden="true" /></div>
          <div className={styles.metricRows}>
            {[{ label: "Paid", value: privateInsights.paid, tone: "positive" }, { label: "Booked", value: privateInsights.booked, tone: "positive" }, { label: "Qualified", value: privateInsights.qualified }, { label: "Lost or abandoned", value: privateInsights.lost }, { label: "Support resolved", value: privateInsights.resolvedSupport }, { label: "Support unresolved", value: privateInsights.unresolvedSupport, tone: "warning" }].map((metric) => <div className={styles.metricRow} key={metric.label} data-tone={metric.tone}><span>{metric.label}</span><strong>{metric.value}</strong></div>)}
          </div>
        </section>
        <section className={styles.card}>
          <div className={styles.sectionHeading}><div><h2>What people are asking for</h2><p>Demand seen across enabled groups and private chats.</p></div><TrendingUp size={18} aria-hidden="true" /></div>
          {insights.topDemand.length ? <ul className={styles.rankList}>{insights.topDemand.map((item) => <li key={item.topic}><strong>{item.topic}</strong><span>{item.count} {item.count === 1 ? "message" : "messages"}</span></li>)}</ul> : <EmptyState icon={TrendingUp} title="No demand pattern yet" description="Patterns appear as relevant messages are captured." />}
        </section>
      </section>
      <aside className={styles.stack}>
        <section className={styles.card}>
          <div className={styles.sectionHeading}><div><h2>Ads and campaigns producing results</h2><p>Paid conversations and value attributed to the name entered when recording a result.</p></div><TrendingUp size={18} aria-hidden="true" /></div>
          {privateInsights.topAds.length ? <ul className={styles.rankList}>{privateInsights.topAds.map((source) => <li key={source.adId}><strong>{source.adId}</strong><span>{source.paid} paid · {source.conversations} {source.conversations === 1 ? "conversation" : "conversations"} · {money(source.value)}</span></li>)}</ul> : <EmptyState icon={TrendingUp} title="No ad results recorded yet" description="Add an ad or campaign name when you record a private-chat result." />}
        </section>
        <section className={styles.card}>
          <div className={styles.sectionHeading}><div><h2>Groups driving results</h2><p>Recorded revenue attributed to the original community source.</p></div><UsersRound size={18} aria-hidden="true" /></div>
          {insights.topGroups.length ? <ul className={styles.rankList}>{insights.topGroups.map((group) => <li key={group.groupName}><strong>{group.groupName}</strong><span>{group.opportunities} opportunities · {money(group.revenue)} recorded</span></li>)}</ul> : <EmptyState icon={UsersRound} title="No group outcomes yet" description="Mark opportunities won to see which communities contribute revenue." />}
        </section>
        <section className={styles.card}>
          <div className={styles.sectionHeading}><div><h2>Lost-sale reasons</h2><p>Reasons entered when conversations did not convert.</p></div><TrendingUp size={18} aria-hidden="true" /></div>
          {privateInsights.topObjections.length ? <ul className={styles.rankList}>{privateInsights.topObjections.map((item) => <li key={item.objection}><strong>{item.objection}</strong><span>{item.count} recorded {item.count === 1 ? "conversation" : "conversations"}</span></li>)}</ul> : <EmptyState icon={TrendingUp} title="No reasons recorded yet" description="Add an optional reason when recording a conversation result." />}
        </section>
        <KnowledgeReview workspace={workspace} suggestions={suggestions} />
      </aside>
    </div>
  </div>;
}

function KnowledgeReview({ workspace, suggestions }: { workspace: Workspace; suggestions: NonNullable<ReturnType<typeof useQuery<typeof api.communityEngine.knowledge>>> }) {
  const review = useOptimisticReviewKnowledge();
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<Feedback>(null);
  return <section className={styles.card}><div className={styles.sectionHeading}><div><h2>Teach Pipelixr</h2><p>Unanswered questions wait here. Approve only facts you know are correct.</p></div><Lightbulb size={18} aria-hidden="true" /></div><Notice feedback={feedback} />{suggestions.length === 0 ? <EmptyState icon={Lightbulb} title="Nothing to teach right now" description="Unanswered questions will appear here for your approval." /> : <div className={styles.stack}>{suggestions.map((suggestion) => <form key={suggestion.suggestionId} className={styles.knowledgeItem} onSubmit={async (event) => { event.preventDefault(); setBusy(suggestion.suggestionId); setFeedback(null); try { await review({ businessId: workspace.businessId, suggestionId: suggestion.suggestionId, decision: "approved", answer: answers[suggestion.suggestionId] ?? "" }); setAnswers((current) => ({ ...current, [suggestion.suggestionId]: "" })); setFeedback({ text: "Answer saved to your business knowledge." }); } catch { setFeedback({ text: "That answer couldn’t be saved. Please try again.", error: true }); } finally { setBusy(null); } }}><p className={styles.knowledgeQuestion}><MessageCircle size={13} aria-hidden="true" />{suggestion.question}</p><label className={styles.field}>Your verified answer<textarea className={`${styles.input} ${styles.textarea}`} placeholder="Write the correct answer in simple words" value={answers[suggestion.suggestionId] ?? ""} onChange={(event) => setAnswers((current) => ({ ...current, [suggestion.suggestionId]: event.target.value }))} /></label><div className={styles.actions}><button className={buttonClass.primary} disabled={busy !== null || (answers[suggestion.suggestionId]?.trim().length ?? 0) < 10}>{busy === suggestion.suggestionId ? "Saving…" : "Add to business knowledge"}</button><button type="button" className={buttonClass.ghost} disabled={busy !== null} onClick={async () => { setBusy(suggestion.suggestionId); setFeedback(null); try { await review({ businessId: workspace.businessId, suggestionId: suggestion.suggestionId, decision: "rejected" }); } catch { setFeedback({ text: "That suggestion couldn’t be dismissed. Please try again.", error: true }); } finally { setBusy(null); } }}>Dismiss</button></div></form>)}</div>}</section>;
}

function MessageReview({ workspace }: { workspace: Workspace }) {
  const queue = useQuery(api.readOnly.labelQueue, { businessId: workspace.businessId });
  const evaluation = useQuery(api.readOnly.evaluation, { businessId: workspace.businessId });
  const [remaining, setRemaining] = useState<number | null>(null);
  const pending = queue ?? [];
  const visible = remaining === null ? pending : pending.slice(0, remaining);
  const quality = evaluation ? [
    { label: "Precision", value: evaluation.precision, hint: "Of flagged messages, how many were right." },
    { label: "Recall", value: evaluation.recall, hint: "Of relevant messages, how many were caught." },
    { label: "F1 score", value: evaluation.f1, hint: "Balance of precision and recall." },
  ] : [];
  return <div className={styles.reviewScreen}>
    <section className={styles.reviewQueue} aria-label="Messages to review">
      <div className={styles.tabIntro}>
        <div><h2>Message review</h2><p>Label a message to help keep classification accurate. Labels are used for evaluation only — they never change customer records.</p></div>
        {queue !== undefined && pending.length > 0 && <div className={styles.tabStats}><div className={styles.tabStat}><strong>{pending.length}</strong><span>To review</span></div>{evaluation && <div className={styles.tabStat}><strong>{evaluation.samples}</strong><span>Labeled</span></div>}</div>}
      </div>
      {queue === undefined ? <LoadingRows label="Loading message review queue" /> : pending.length === 0 ? <div className={styles.card}><EmptyState icon={Tags} title="Nothing to review yet" description="Customer messages that can be classified appear here after capture." /></div> : <>
        {visible.map((entry) => <LabelRow key={`${entry.interactionId}:${entry.humanLabel}`} entry={entry} businessId={workspace.businessId} />)}
        {visible.length < pending.length && <button type="button" className={`${buttonClass.secondary} ${styles.showMore}`} onClick={() => setRemaining(pending.length)}>Show {pending.length - visible.length} more</button>}
      </>}
    </section>
    <aside className={styles.reviewAside}>
      <section className={styles.card}>
        <div className={styles.sectionHeading}><div><h2>Classification quality</h2><p>Measured against your labeled sample.</p></div><ShieldCheck size={18} aria-hidden="true" /></div>
        {evaluation ? <>
          <div className={styles.qualityList}>{quality.map((metric) => <div key={metric.label} className={styles.qualityRow}>
            <div className={styles.qualityTop}><span>{metric.label}</span><strong>{percent(metric.value)}</strong></div>
            <div className={styles.progressTrack} role="img" aria-label={`${metric.label} ${percent(metric.value)}`}><i style={{ width: `${Math.min(100, Math.max(0, metric.value * 100))}%` }} /></div>
            <p>{metric.hint}</p>
          </div>)}</div>
          <p className={styles.helper}>Model version {evaluation.version} · {evaluation.samples} labeled {evaluation.samples === 1 ? "message" : "messages"}</p>
        </> : <LoadingRows label="Loading evaluation" rows={3} />}
      </section>
      <section className={styles.card}>
        <div className={styles.sectionHeading}><div><h2>How labels help</h2></div></div>
        <ol className={styles.reviewSteps}><li><span>1</span><p>Pick the label that best matches the customer message.</p></li><li><span>2</span><p>Add language and any evidence tags you can see.</p></li><li><span>3</span><p>Save. Your label joins the quality sample above.</p></li></ol>
      </section>
    </aside>
  </div>;
}

function LabelRow({ entry, businessId }: { entry: LabelEntry; businessId: Id<"businesses"> }) {
  const setLabel = useOptimisticSetLabel();
  const [label, setSelectedLabel] = useState<MessageClass>(entry.humanLabel ?? entry.prediction);
  const [language, setLanguage] = useState(entry.language ?? "english");
  const [sellerVertical, setSellerVertical] = useState(entry.sellerVertical ?? "");
  const [evidenceTags, setEvidenceTags] = useState<Array<"voice_note" | "product_image" | "payment_receipt" | "ambiguous_language">>(entry.evidenceTags);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);
  function toggleTag(tag: "voice_note" | "product_image" | "payment_receipt" | "ambiguous_language") { setEvidenceTags((current) => current.includes(tag) ? current.filter((item) => item !== tag) : [...current, tag]); }
  return <article className={styles.labelRow} data-reviewed={entry.humanLabel ? "true" : undefined}>
    <div className={styles.labelTop}>
      <span className={styles.avatar} data-tone={avatarTone(entry.customerName)}>{initials(entry.customerName)}</span>
      <div className={styles.labelIdentity}><strong>{entry.customerName}</strong><p>{entry.humanLabel ? "Previously reviewed" : "Ready to review"}</p></div>
      <Pill tone={entry.humanLabel ? "positive" : "neutral"}>{messageLabels.find((option) => option.value === entry.prediction)?.label} · {percent(entry.confidence)}</Pill>
    </div>
    <blockquote className={styles.labelQuote}>{entry.message || `[${entry.messageType} message. View in WhatsApp]`}</blockquote>
    <form className={styles.labelForm} onSubmit={async (event) => { event.preventDefault(); if (saving) return; setSaving(true); setFeedback(null); try { await setLabel({ businessId, interactionId: entry.interactionId, label, language, evidenceTags, sellerVertical }); setFeedback({ text: "Label and learning context saved. Thank you for reviewing." }); } catch { setFeedback({ text: "We couldn't save this label. Please retry.", error: true }); } finally { setSaving(false); } }}>
      <div className={styles.labelGrid}>
        <label className={styles.field}>Your label<select className={styles.input} value={label} onChange={(event) => setSelectedLabel(event.target.value as MessageClass)} disabled={saving}>{messageLabels.map((option) => <option value={option.value} key={option.value}>{option.label}</option>)}</select></label>
        <label className={styles.field}>Language<select className={styles.input} value={language} onChange={(event) => setLanguage(event.target.value as typeof language)} disabled={saving}><option value="english">English</option><option value="pidgin">Pidgin</option><option value="mixed">Mixed</option><option value="other">Other</option></select></label>
        <label className={styles.field}>Seller vertical<input className={styles.input} value={sellerVertical} maxLength={80} placeholder="e.g. fashion" onChange={(event) => setSellerVertical(event.target.value)} disabled={saving} /></label>
      </div>
      <div className={styles.labelTags}>{([['voice_note','Voice note'],['product_image','Product image'],['payment_receipt','Payment receipt'],['ambiguous_language','Ambiguous language']] as const).map(([tag, text]) => <label key={tag} data-checked={evidenceTags.includes(tag) || undefined}><input type="checkbox" checked={evidenceTags.includes(tag)} onChange={() => toggleTag(tag)} disabled={saving} />{text}</label>)}</div>
      <div className={styles.labelFooter}><button className={buttonClass.primary} disabled={saving}>{saving ? "Saving…" : entry.humanLabel ? "Update label" : "Save learning label"}</button>{entry.humanLabel && <span className={styles.helper}>Updating replaces your earlier label.</span>}</div>
      <Notice feedback={feedback} />
    </form>
  </article>;
}

function percent(value: number) { return `${Math.round(value * 100)}%`; }
