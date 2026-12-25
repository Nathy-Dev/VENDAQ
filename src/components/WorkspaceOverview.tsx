"use client";

import Link from "next/link";
import { useQuery } from "convex/react";
import { useState } from "react";
import { useSession } from "next-auth/react";
import { ArrowRight, CheckCheck, ChevronRight, Clock3, ListTodo, MessageCircle, Settings, ShoppingBag, Sparkles, TriangleAlert, UsersRound, X } from "lucide-react";
import { api } from "../../convex/_generated/api";
import { actionReasonLabel, avatarTone, chatListTime, formatDate, formatMoney, initials } from "@/lib/workspace-ui";
import { useOptimisticRecordDemo } from "@/lib/optimistic";
import type { Workspace } from "@/types/workspace";
import { buttonClass, EmptyState, PageHeader, Panel, Pill, Stat, StatGrid } from "./dashboard-ui";
import DashboardTour from "./DashboardTour";
import { previewIcon } from "./MessagePreviewIcon";
import { LoadingRows, Notice, type Feedback } from "./WorkspaceFeedback";
import styles from "./FoundationWorkspace.module.css";

export default function WorkspaceOverview({ workspace }: { workspace: Workspace }) {
  const { data: session } = useSession();
  const metrics = useQuery(api.measurement.dashboard, { businessId: workspace.businessId });
  const demo = useQuery(api.productAnalytics.demoState, { businessId: workspace.businessId });
  const recordDemo = useOptimisticRecordDemo();
  const actions = useQuery(api.sellerActions.actionQueue, { businessId: workspace.businessId });
  const contacts = useQuery(api.foundation.customers, { businessId: workspace.businessId });
  const firstName = session?.user?.name?.trim().split(/\s+/)[0];
  const connected = workspace.state === "connected";
  const droppedUpdates = workspace.metaDrops?.dropped ?? 0;
  const [demoFeedback, setDemoFeedback] = useState<Feedback>(null);
  const [demoSaving, setDemoSaving] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const previewSeen = Boolean(demo && (demo.completedAt !== null || demo.dismissedAt !== null));
  const showPreview = previewOpen || Boolean(demo && demo.completedAt === null && demo.dismissedAt === null);

  async function savePreview(outcome: "completed" | "dismissed") {
    if (demoSaving) return;
    setDemoSaving(true); setDemoFeedback(null);
    try { await recordDemo({ businessId: workspace.businessId, outcome }); setPreviewOpen(false); }
    catch { setDemoFeedback({ text: "Your preview progress couldn’t be saved. Try again.", error: true }); }
    finally { setDemoSaving(false); }
  }

  function closePreview() {
    setDemoFeedback(null);
    if (previewSeen) setPreviewOpen(false);
    else void savePreview("dismissed");
  }

  const queueHref = "/revenue?tab=queue";
  const ordersHref = "/revenue?tab=orders";
  const inboxHref = "/pipeline?view=conversations";

  return (
    <>
      <PageHeader title={firstName ? `Hey, ${firstName}.` : "Your day, at a glance."} description="A little less catching up. A little more moving forward."
        actions={<><DashboardTour key={workspace.businessId} businessId={workspace.businessId} />{previewSeen && !previewOpen && <button type="button" className={buttonClass.ghost} onClick={() => setPreviewOpen(true)}><Sparkles size={15} aria-hidden="true" />Workflow preview</button>}<Link href={inboxHref} className={buttonClass.secondary}><MessageCircle size={15} aria-hidden="true" />Open inbox</Link></>} />
      <StatGrid tourTarget="metrics">
        <Stat label="Captured contacts" value={metrics?.leadsCaptured ?? "—"} hint="Unique contacts in the workspace" icon={UsersRound} />
        <Stat label="Actions to review" value={actions?.length ?? "—"} hint="Ready for your attention" icon={ListTodo} tone={actions && actions.length > 0 ? "warning" : "neutral"} />
        <Stat label="Recorded orders" value={metrics?.orders ?? "—"} hint="Entered by you" icon={ShoppingBag} />
        <Stat label="Claimed revenue" value={metrics ? formatMoney(metrics.claimedRecoveredRevenue) : "—"} hint="Seller-recorded, not independently verified" />
      </StatGrid>
      {metrics?.mayBeTruncated && <p className={styles.statNote} role="status">These numbers reached the {metrics.recordLimit}-record review limit and may be incomplete.</p>}
      {metrics && metrics.claimedRecoveredRevenue === 0 && metrics.paidOrders > 0 && <p className={styles.statNote}>Paid orders count as claimed revenue only when they’re linked to a manual follow-up. <Link href="/revenue?tab=revenue" className={styles.textLink}>Review revenue evidence</Link></p>}
      <div className={styles.overviewGrid}>
        <div className={styles.stack}>
          {!connected && !workspace.readOnly && <div className={styles.infoBanner}><MessageCircle size={18} aria-hidden="true" /><div><strong>{workspace.state === "pending" ? "Finish connecting WhatsApp." : workspace.state === "disconnected" ? "Connect WhatsApp to see new conversations." : "Check your WhatsApp connection."}</strong><br /><Link href="/settings?section=connection" className={styles.textLink}>Open connection settings</Link></div></div>}
          {connected && droppedUpdates > 0 && <div className={styles.infoBanner} data-tone="warning"><TriangleAlert size={18} aria-hidden="true" /><div><strong>Some WhatsApp updates didn’t reach Pipelixr.</strong><br />Meta sent {droppedUpdates} update{droppedUpdates === 1 ? "" : "s"} Pipelixr couldn’t accept{workspace.metaDrops?.inactive ? " while the connection was not active" : ""}{workspace.metaDrops?.lastSeenAt ? ` (last ${formatDate(workspace.metaDrops.lastSeenAt, workspace.timezone)})` : ""}. <Link href="/settings?section=connection" className={styles.textLink}>Check the connection</Link></div></div>}
          {connected && droppedUpdates === 0 && workspace.lastError && <div className={styles.infoBanner} data-tone="warning"><TriangleAlert size={18} aria-hidden="true" /><div><strong>WhatsApp reported a connection problem.</strong><br />The last check{workspace.lastHealthAt ? ` on ${formatDate(workspace.lastHealthAt, workspace.timezone)}` : ""} flagged an issue. If messages stop arriving, check your connection. <Link href="/settings?section=connection" className={styles.textLink}>Open connection settings</Link></div></div>}
          {showPreview && <FirstFiveMinutes busy={demoSaving} feedback={demoFeedback} onComplete={() => void savePreview("completed")} onDismiss={closePreview} />}
          {connected && !workspace.aiEnabled && !workspace.readOnly && <div className={styles.infoBanner}><MessageCircle size={18} aria-hidden="true" /><div><strong>AI Assistant is off.</strong><br />WhatsApp messages still sync. <Link href="/pipeline?view=conversations" className={styles.textLink}>Open your inbox</Link></div></div>}
          {connected && !workspace.hasBusinessSystemPrompt && !workspace.readOnly && <div className={styles.infoBanner}><Sparkles size={18} aria-hidden="true" /><div><strong>Set up your reply playbook.</strong><br />Teach Pipelixr about your business before authorizing replies. <Link href="/settings?section=assistant" className={styles.textLink}>Teach Pipelixr</Link></div></div>}
          <Panel title="Your next steps" description={workspace.readOnly ? "Read-only while billing is paused. Restore access to act on these." : "Payment reminders first, then buying signals and quiet inquiries."} tourTarget="actions" flush action={<Link href={queueHref} className={buttonClass.ghost}>View all<ArrowRight size={13} aria-hidden="true" /></Link>}>
            {actions === undefined ? <div className={styles.panelPadding}><LoadingRows label="Loading your actions" /></div> : actions.length === 0 ?
              <EmptyState icon={CheckCheck} title="You're all caught up" description="When a conversation needs attention, your next step appears here." action={<Link href={inboxHref} className={buttonClass.secondary}>Browse your inbox</Link>} /> :
              <ul className={styles.focusList}>{actions.slice(0, 5).map((action) => {
                const body = <>
                  <span className={styles.avatar} data-tone={avatarTone(action.customerName)} aria-hidden="true">{initials(action.customerName)}</span>
                  <div className={styles.focusText}><strong>{action.customerName}</strong><p>{action.reasonText}</p></div>
                  <div className={styles.focusTrailing}><time className={styles.rowTime} dateTime={new Date(action.availableAt).toISOString()}>{chatListTime(action.availableAt, workspace.timezone)}</time>{action.estimatedValue > 0 && <span className={styles.rowValue}>{formatMoney(action.estimatedValue)}</span>}<Pill>{actionReasonLabel(action.reason)}</Pill></div>
                </>;
                return <li key={action.taskId}>{workspace.readOnly ? <div className={styles.focusRow}>{body}</div> : <Link href={queueHref} className={styles.focusRow}>{body}{<ChevronRight size={15} aria-hidden="true" />}</Link>}</li>;
              })}</ul>}
          </Panel>
          <Panel title="Recent conversations" description="Your latest chats, newest first." tourTarget="conversations" flush action={<Link href={inboxHref} className={buttonClass.ghost}>See inbox<ArrowRight size={13} aria-hidden="true" /></Link>}>
            {contacts === undefined ? <div className={styles.panelPadding}><LoadingRows label="Loading conversations" /></div> : contacts.length === 0 ?
              <EmptyState icon={MessageCircle} title="A fresh start" description="New direct messages appear here after you connect WhatsApp and accept the data-processing terms." /> :
              <>
                <ul className={styles.focusList}>{contacts.slice(0, 5).map((contact) => <li key={contact.customerId}><Link href={`/pipeline?view=conversations&contact=${encodeURIComponent(contact.customerId)}`} className={styles.focusRow}>
                  <span className={styles.avatar} data-tone={avatarTone(contact.name)} aria-hidden="true">{initials(contact.name)}</span>
                  <div className={styles.focusText}><strong>{contact.name}</strong><p data-awaiting={contact.lastMessageRole === "customer" || undefined}>{contact.lastMessageText ? <>{previewIcon(contact.lastMessageType)}<span className={styles.focusPreview}>{contact.lastMessageRole === "owner" ? "You: " : ""}{contact.lastMessageText}</span></> : <span className={styles.focusEmpty}>No retained messages</span>}</p></div>
                  <div className={styles.focusTrailing}><time className={styles.rowTime} dateTime={new Date(contact.lastActivityAt).toISOString()}>{chatListTime(contact.lastActivityAt, workspace.timezone)}</time>{contact.lastMessageRole === "customer" && <Pill dot tone="warning">Needs reply</Pill>}<ChevronRight size={15} aria-hidden="true" /></div>
                </Link></li>)}</ul>
                {contacts.length >= 50 && <p className={styles.panelFoot}>Showing the 50 most recent conversations.</p>}
              </>}
          </Panel>
        </div>
        <aside className={styles.summaryRail} aria-label="Business summary">
          <div className={styles.card} data-dashboard-tour="workspace">
            <div className={styles.businessHeader}><span className={styles.avatar} data-tone={avatarTone(workspace.name)} aria-hidden="true">{initials(workspace.name)}</span><div><strong>{workspace.name}</strong><p>Your business workspace</p></div></div>
            <div className={styles.statusLine}><span>WhatsApp</span><Pill dot tone={connected ? "positive" : "neutral"}>{connected ? "Connected" : "Not connected"}</Pill></div>
            {connected && workspace.lastHealthAt && <p className={styles.statusMeta}>Last checked {formatDate(workspace.lastHealthAt, workspace.timezone)}</p>}
            <div className={styles.quickLinks}><Link className={styles.quickLink} href="/settings"><Settings size={16} aria-hidden="true" />Workspace settings<ChevronRight size={14} aria-hidden="true" /></Link><Link className={styles.quickLink} href={queueHref}><ListTodo size={16} aria-hidden="true" />Follow-ups<ChevronRight size={14} aria-hidden="true" /></Link><Link className={styles.quickLink} href={ordersHref}><ShoppingBag size={16} aria-hidden="true" />Orders &amp; outcomes<ChevronRight size={14} aria-hidden="true" /></Link></div>
          </div>
          <p className={styles.finePrint}><Clock3 size={12} aria-hidden="true" style={{ verticalAlign: "middle", marginRight: 4 }} />Your time zone: {workspace.timezone}.<br />Pipelixr replies only where you explicitly authorize it and only after a complete reply playbook is saved. Revenue is seller-recorded unless independently verified.</p>
        </aside>
      </div>
    </>
  );
}

function FirstFiveMinutes({ onComplete, onDismiss, busy, feedback }: { onComplete: () => void; onDismiss: () => void; busy: boolean; feedback: Feedback }) {
  const [step, setStep] = useState(0);
  const steps = [
    { title: "A buyer message arrives", body: '“Hi, I like the blue two-piece. Is medium still available and can you deliver to Surulere?”', badge: "Customer message" },
    { title: "Pipelixr finds the signal", body: "Buying signal · Product and delivery question · Suggested action: confirm stock and delivery terms.", badge: "Opportunity" },
    { title: "A grounded reply is prepared", body: "Yes, medium is available. Delivery to Surulere follows your saved delivery policy. Would you like to place the order?", badge: "Uses your playbook" },
    { title: "You keep the outcome", body: "Record a paid order, qualified lead, follow-up, or lost-sale reason so the workspace learns what moved forward.", badge: "Seller-recorded" },
  ];
  const current = steps[step];
  return <section className={styles.demoCard} aria-label="Sales workflow preview"><div className={styles.demoHeader}><div><span>Sales workflow preview</span><h2>Preview the workflow before real messages arrive.</h2></div><button type="button" onClick={onDismiss} disabled={busy} aria-label="Dismiss preview"><X size={16} aria-hidden="true" /></button></div><div className={styles.demoProgress} aria-hidden="true">{steps.map((example, index) => <i key={example.title} data-current={index <= step} />)}</div><div className={styles.demoScene} aria-live="polite" aria-atomic="true"><span className="sr-only">Step {step + 1} of {steps.length}. </span><Pill>{current.badge}</Pill><h3>{current.title}</h3><p>{current.body}</p></div><div className={styles.demoActions}><button type="button" className={buttonClass.ghost} disabled={busy || step === 0} onClick={() => setStep((value) => Math.max(0, value - 1))}>Back</button>{step < steps.length - 1 ? <button type="button" className={buttonClass.primary} disabled={busy} onClick={() => setStep((value) => Math.min(steps.length - 1, value + 1))}>Next preview<ArrowRight size={13} aria-hidden="true" /></button> : <button type="button" className={buttonClass.primary} disabled={busy} onClick={onComplete}>{busy ? "Saving…" : "Finish preview"}<CheckCheck size={13} aria-hidden="true" /></button>}</div><Notice feedback={feedback} /><p className={styles.finePrint}>This example does not create customers or send messages.</p></section>;
}
