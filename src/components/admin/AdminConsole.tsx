"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { signOut, useSession } from "next-auth/react";
import { useAction, useMutation, useQuery } from "convex/react";
import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import {
  Activity,
  AlertCircle,
  ArrowDownRight,
  ArrowUpRight,
  Banknote,
  Bot,
  Brain,
  Building2,
  CheckCircle2,
  ChevronRight,
  Clock3,
  CircleDollarSign,
  Download,
  ExternalLink,
  Gauge,
  LayoutDashboard,
  LifeBuoy,
  LogOut,
  Menu,
  MessageCircleMore,
  RefreshCw,
  Search,
  ShieldCheck,
  TrendingUp,
  Trash2,
  UsersRound,
  WalletCards,
  Wifi,
  WifiOff,
  X,
  type LucideIcon,
} from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { nairaFromKobo as money } from "@/lib/plan-presentation";
import Brand from "../Brand";
import DocumentLink from "../DocumentLink";
import AdminSupportQueue from "./AdminSupportQueue";
import AdminBilling from "./AdminBilling";
import styles from "./AdminConsole.module.css";

type RangeDays = 7 | 30 | 90;
type Section = "overview" | "learning" | "businesses" | "operations" | "billing";

const navItems: Array<{ section: Section; label: string; icon: LucideIcon }> = [
  { section: "overview", label: "Overview", icon: LayoutDashboard },
  { section: "learning", label: "Learning", icon: Brain },
  { section: "businesses", label: "Businesses", icon: Building2 },
  { section: "operations", label: "Operations", icon: Activity },
  { section: "billing", label: "Billing", icon: WalletCards },
];

function currentSection(pathname: string): Section {
  const value = pathname.split("/")[2];
  return navItems.some((item) => item.section === value) ? value as Section : "overview";
}

export default function AdminConsole() {
  const pathname = usePathname();
  const { data: session } = useSession();
  const access = useQuery(api.admin.access, {});
  const section = currentSection(pathname);
  const [mobileOpen, setMobileOpen] = useState(false);

  if (access === undefined) return <AdminLoading label="Verifying admin access" />;
  if (!access.configured) return <AccessState title="Admin access is not configured" description="Add one or more authenticated user subjects to ADMIN_USER_IDS in the Convex deployment environment, then redeploy." />;
  if (access.needsSignIn) return <AccessState title="Sign in again to continue" description="Admin access expires eight hours after sign-in. Sign out, then sign in again to reopen the console." />;
  if (access.needsMfa) return <AccessState title="Verify your admin access" description="Enter the current six-digit code from your Pipelixr authenticator entry. Contact your security administrator if you don’t have one."><AdminCodeForm /></AccessState>;
  if (!access.isAdmin) return <AccessState title="You don’t have admin access" description="This console is restricted to explicitly authorized Pipelixr operators." />;

  return (
    <div className={styles.shell}>
      <a className="skip-link" href="#admin-content">Skip to content</a>
      <aside className={`${styles.sidebar} ${mobileOpen ? styles.sidebarOpen : ""}`}>
        <div className={styles.brandRow}>
          <Link href="/admin" className={styles.brand}><Brand compact /><span>Pipelixr</span><em>ADMIN</em></Link>
          <button className={styles.mobileClose} onClick={() => setMobileOpen(false)} aria-label="Close menu"><X size={20} /></button>
        </div>
        <nav className={styles.nav} aria-label="Admin navigation">
          <p className={styles.navLabel}>Workspace</p>
          {navItems.map(({ section: itemSection, label, icon: Icon }) => (
            <Link key={itemSection} href={itemSection === "overview" ? "/admin" : `/admin/${itemSection}`} onClick={() => setMobileOpen(false)} aria-current={section === itemSection ? "page" : undefined} className={`${styles.navItem} ${section === itemSection ? styles.navItemActive : ""}`}>
              <Icon size={18} /><span>{label}</span>{itemSection === "operations" && <i />}
            </Link>
          ))}
          <p className={styles.navLabel}>Product</p>
          <DocumentLink href="/dashboard" className={styles.navItem}><ExternalLink size={18} /><span>Seller workspace</span></DocumentLink>
          <a href="mailto:support@pipelixr.com" className={styles.navItem}><LifeBuoy size={18} /><span>Email support</span></a>
        </nav>
        <div className={styles.operator}>
          <span className={styles.avatar}>{initials(session?.user?.name ?? session?.user?.email ?? "Admin")}</span>
          <div><strong>{session?.user?.name ?? "Administrator"}</strong><span>{session?.user?.email ?? "Authorized operator"}</span></div>
          <button onClick={() => void signOut({ callbackUrl: "/login" })} aria-label="Sign out" title="Sign out"><LogOut size={17} /></button>
        </div>
      </aside>
      {mobileOpen && <button className={styles.backdrop} onClick={() => setMobileOpen(false)} aria-label="Close menu" />}
      <main id="admin-content" tabIndex={-1} className={styles.main}>
        <header className={styles.topbar}>
          <button className={styles.menuButton} onClick={() => setMobileOpen(true)} aria-label="Open menu"><Menu size={21} /></button>
          <div><span className={styles.eyebrow}>Pipelixr Control Center</span><strong>{navItems.find((item) => item.section === section)?.label}</strong></div>
          <div className={styles.topActions}>
            {section !== "billing" && <span className={styles.live}><i /> Live</span>}
            <span className={styles.topAvatar}>{initials(session?.user?.name ?? "Admin")}</span>
          </div>
        </header>
        <div className={styles.content}>
          {section === "overview" && <Overview />}
          {section === "learning" && <Learning />}
          {section === "businesses" && <Businesses />}
          {section === "operations" && <Operations />}
          {section === "billing" && <div className={styles.page}>
            <PageHeading title="Billing" description="Manage what customers pay, help businesses with their subscriptions, and review payments from one place." />
            <AdminBilling overview={(openBusiness) => <BillingOverview openBusiness={openBusiness} />} verify={(onVerified) => <AdminCodeForm onVerified={onVerified} />} />
          </div>}
        </div>
      </main>
    </div>
  );
}

function Overview() {
  const [rangeDays, setRangeDays] = useState<RangeDays>(30);
  const data = useQuery(api.admin.overview, { rangeDays });
  if (data === undefined) return <AdminLoading label="Loading platform overview" embedded />;
  const connectedRate = data.businesses.total ? Math.round((data.businesses.connected / data.businesses.total) * 100) : 0;
  const activeSubscriptions = data.subscriptions.active + data.subscriptions.trialing;
  const maxTrend = Math.max(1, ...data.revenueTrend.map((item) => item.grossKobo));
  return (
    <div className={styles.page}>
      <PageHeading title="Platform overview" description="Workspace health and recorded subscription activity across Pipelixr." controls={<RangeControl value={rangeDays} onChange={setRangeDays} />} />
      {!data.dataComplete && <DataNotice />}
      <section className={styles.metricsGrid}>
        <MetricCard label="Estimated recurring revenue" value={money(data.subscriptions.mrrKobo)} helper="Monthly equivalent of current renewing subscriptions" icon={CircleDollarSign} tone="green" />
        <MetricCard label="Total businesses" value={number(data.businesses.total)} helper={`+${data.businesses.newInRange} in this period`} icon={Building2} tone="blue" />
        <MetricCard label="Connected workspaces" value={`${connectedRate}%`} helper={`${data.businesses.connected} healthy connections`} icon={Wifi} tone="violet" />
        <MetricCard label="Recorded successful charges" value={money(data.revenue.grossKobo)} helper={`${data.revenue.successfulPayments} successful charges; not net settlements`} icon={TrendingUp} tone="amber" />
      </section>
      <section className={styles.dashboardGrid}>
        <article className={`${styles.card} ${styles.chartCard}`}>
          <CardHeader title="Payment volume" description={`Recorded successful charges · ${rangeDays} calendar days (UTC)`} icon={Banknote} />
          <div className={styles.chartTotal}><strong>{money(data.revenue.grossKobo)}</strong><span><ArrowUpRight size={14} /> gross volume</span></div>
          <div className={styles.barChart} role="img" aria-label={`Daily payment volume over ${rangeDays} calendar days. Total recorded successful charges: ${money(data.revenue.grossKobo)}.`}>
            {data.revenueTrend.map((item, index) => <div key={item.day} className={styles.barColumn} title={`${shortDate(item.day)}: ${money(item.grossKobo)}`}><span style={{ height: `${(item.grossKobo / maxTrend) * 100}%` }} /><i>{index % Math.max(1, Math.floor(rangeDays / 6)) === 0 ? shortDate(item.day) : ""}</i></div>)}
          </div>
          <details className={styles.chartTable}><summary>View daily totals</summary><div className={styles.tableWrap}><table className={styles.table}><thead><tr><th scope="col">Recorded date (UTC)</th><th scope="col">Charges</th><th scope="col">Amount</th></tr></thead><tbody>{data.revenueTrend.map((item) => <tr key={item.day}><th scope="row">{shortDate(item.day)}</th><td>{number(item.payments)}</td><td>{money(item.grossKobo)}</td></tr>)}</tbody></table></div></details>
        </article>
        <article className={styles.card}>
          <CardHeader title="Workspace health" description="Live connection distribution" icon={Gauge} />
          <div className={styles.healthRing} style={{ "--health": `${connectedRate * 3.6}deg` } as React.CSSProperties}><div><strong>{connectedRate}%</strong><span>connected</span></div></div>
          <div className={styles.legend}>
            <LegendItem label="Connected" value={data.businesses.connected} tone="green" />
            <LegendItem label="Disconnected" value={data.businesses.disconnected} tone="gray" />
            <LegendItem label="Pending" value={data.businesses.pending} tone="amber" />
            <LegendItem label="Error" value={data.businesses.error} tone="red" />
          </div>
        </article>
        <article className={styles.card}>
          <CardHeader title="Subscriptions" description="Current account state" icon={WalletCards} />
          <div className={styles.statusRows}>
            <StatusRow label="Active" value={data.subscriptions.active} total={Math.max(1, activeSubscriptions + data.subscriptions.pastDue + data.subscriptions.cancelling)} tone="green" />
            <StatusRow label="Trialing" value={data.subscriptions.trialing} total={Math.max(1, activeSubscriptions + data.subscriptions.pastDue + data.subscriptions.cancelling)} tone="blue" />
            <StatusRow label="Past due" value={data.subscriptions.pastDue} total={Math.max(1, activeSubscriptions + data.subscriptions.pastDue + data.subscriptions.cancelling)} tone="red" />
            <StatusRow label="Cancelling" value={data.subscriptions.cancelling} total={Math.max(1, activeSubscriptions + data.subscriptions.pastDue + data.subscriptions.cancelling)} tone="amber" />
          </div>
          <Link className={styles.cardLink} href="/admin/billing">View billing details <ChevronRight size={15} /></Link>
        </article>
        <article className={styles.card}>
          <CardHeader title="Operations queue" description="Items that may need attention" icon={AlertCircle} />
          <div className={styles.attentionList}>
            <AttentionItem icon={WifiOff} label="Connection errors" value={data.businesses.error} tone="red" />
            <AttentionItem icon={RefreshCw} label="Dead-letter events" value={data.operations.deadLetters} tone="amber" />
            <AttentionItem icon={WalletCards} label="Failed billing webhooks" value={data.operations.failedWebhooks} tone="red" />
            <AttentionItem icon={UsersRound} label="Qualified outcomes" value={data.operations.qualifiedOutcomes} tone="blue" />
          </div>
          <Link className={styles.cardLink} href="/admin/operations">Open operations <ChevronRight size={15} /></Link>
        </article>
      </section>
    </div>
  );
}

function Businesses() {
  const data = useQuery(api.admin.businesses, {});
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [selectedId, setSelectedId] = useState<Id<"businesses"> | null>(null);
  const filtered = useMemo(() => {
    if (!data) return [];
    const normalized = query.trim().toLowerCase();
    return data.businesses.filter((business) => (status === "all" || business.whatsappStatus === status) && (!normalized || business.name.toLowerCase().includes(normalized) || business.ownerId.toLowerCase().includes(normalized) || business.plan.toLowerCase().includes(normalized)));
  }, [data, query, status]);
  if (data === undefined) return <AdminLoading label="Loading businesses" embedded />;
  function exportCsv() {
    const rows = [["Business", "Owner ID", "Connection", "Plan", "Subscription", "Created"], ...filtered.map((item) => [item.name, item.ownerId, item.whatsappStatus, item.plan, item.subscriptionStatus, new Date(item.createdAt).toISOString()])];
    const csv = rows.map((row) => row.map((cell) => {
      const value = /^[=+\-@]/u.test(cell.trimStart().normalize("NFKC")) || /^[\t\r\n]/u.test(cell) ? `'${cell}` : cell;
      return `"${value.replaceAll('"', '""')}"`;
    }).join(",")).join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    const link = document.createElement("a"); link.href = url; link.download = `pipelixr-businesses-${new Date().toISOString().slice(0, 10)}.csv`; link.click(); URL.revokeObjectURL(url);
  }
  return (
    <div className={styles.page}>
      <PageHeading title="Businesses" description="Monitor onboarding, subscriptions, and WhatsApp health across every workspace." controls={<button className={styles.secondaryButton} onClick={exportCsv}><Download size={16} /> Export CSV</button>} />
      {!data.dataComplete && <DataNotice />}
      <section className={styles.listStats}>
        <MiniStat label="All businesses" value={data.businesses.length} icon={Building2} />
        <MiniStat label="Connected" value={data.businesses.filter((item) => item.whatsappStatus === "connected").length} icon={Wifi} />
        <MiniStat label="Needs attention" value={data.businesses.filter((item) => item.whatsappStatus === "error" || item.whatsappStatus === "disconnected").length} icon={AlertCircle} />
        <MiniStat label="Assistant enabled" value={data.businesses.filter((item) => item.assistantEnabled).length} icon={Bot} />
      </section>
      <section className={styles.card}>
        <div className={styles.tableToolbar}>
          <label className={styles.search}><Search size={17} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search name, owner, or plan" /></label>
          <select value={status} onChange={(event) => setStatus(event.target.value)} aria-label="Filter connection status"><option value="all">All connections</option><option value="connected">Connected</option><option value="disconnected">Disconnected</option><option value="pending">Pending</option><option value="error">Error</option></select>
          <span className={styles.resultCount}>{filtered.length} results</span>
        </div>
        <div className={styles.tableWrap}>
          <table className={styles.table}><thead><tr><th>Business</th><th>Connection</th><th>Plan</th><th>Assistant</th><th>Last health</th><th>Created</th><th /></tr></thead><tbody>
            {filtered.map((business) => <tr key={business.id} onClick={() => setSelectedId(business.id)}>
              <td><div className={styles.entity}><span>{initials(business.name)}</span><div><strong>{business.name}</strong><small>{business.industry ?? compactId(business.ownerId)}</small></div></div></td>
              <td><Badge value={business.whatsappStatus} /></td><td><div className={styles.planCell}><strong>{title(business.plan)}</strong><small>{title(business.subscriptionStatus)}</small></div></td>
              <td>{business.assistantEnabled ? <span className={styles.enabled}><CheckCircle2 size={14} /> Enabled</span> : <span className={styles.muted}>Off</span>}</td>
              <td>{business.sessionLastHealthAt ? relative(business.sessionLastHealthAt) : "Never"}</td><td>{date(business.createdAt)}</td><td><button aria-label={`Open ${business.name}`}><ChevronRight size={17} /></button></td>
            </tr>)}
          </tbody></table>
          {!filtered.length && <EmptyState title="No businesses found" description="Try a different search term or connection filter." />}
        </div>
      </section>
      {selectedId && <BusinessDrawer id={selectedId} onClose={() => setSelectedId(null)} />}
    </div>
  );
}

function BusinessDrawer({ id, onClose }: { id: Id<"businesses">; onClose: () => void }) {
  const data = useQuery(api.admin.businessDetail, { businessId: id });
  const access = useQuery(api.admin.access, {});
  const deletion = useQuery(api.admin.deletionStatus, { businessId: id });
  const approval = useQuery(api.admin.deletionApproval, access?.canDelete ? { businessId: id } : "skip");
  const requestDeletion = useMutation(api.admin.requestAccountDeletion);
  const approveDeletion = useAction(api.admin.approveAccountDeletion);
  const [confirming, setConfirming] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [refreshCode, setRefreshCode] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  async function deleteAccount() {
    if (!data || confirmation !== data.business.name || deleting) return;
    setDeleting(true); setDeleteError(null);
    try {
      if (approval?.canApprove) await approveDeletion({ businessId: id, confirmation });
      else if (approval === null) await requestDeletion({ businessId: id, confirmation });
      setConfirming(false); setConfirmation(""); setRefreshCode(false);
    } catch {
      setRefreshCode(true);
      setDeleteError("The request couldn’t be completed. Verify a fresh code and check that the approval is still open. For paid accounts, also check the subscription in Paystack.");
    }
    finally { setDeleting(false); }
  }
  return <div className={styles.drawerLayer}><button className={styles.drawerBackdrop} onClick={onClose} aria-label="Close details" /><aside className={styles.drawer} aria-label="Business details">
    <div className={styles.drawerHeader}><div><span className={styles.eyebrow}>Business profile</span><h2>{data?.business.name ?? "Loading…"}</h2></div><button onClick={onClose} aria-label="Close"><X size={20} /></button></div>
    {data === undefined ? <AdminLoading label="Loading business details" embedded /> : !data ? <EmptyState title="Business unavailable" description="This workspace may have been removed." /> : <>
      <div className={styles.drawerHero}><span className={styles.largeAvatar}>{initials(data.business.name)}</span><div><Badge value={data.business.whatsappStatus} /><p>{data.business.industry ?? "Industry not specified"}</p></div></div>
      <dl className={styles.details}><div><dt>Owner ID</dt><dd>{data.business.ownerId}</dd></div><div><dt>Plan</dt><dd>{title(data.business.plan)} · {title(data.business.subscriptionStatus)}</dd></div><div><dt>Session</dt><dd>{title(data.business.sessionState ?? "not created")}</dd></div><div><dt>Created</dt><dd>{dateTime(data.business.createdAt)}</dd></div><div><dt>Last sync</dt><dd>{data.business.lastHistorySyncAt ? relative(data.business.lastHistorySyncAt) : "Never"}</dd></div></dl>
      <div className={styles.drawerMetrics}><MiniStat label="Customers" value={data.counts.customers} icon={UsersRound} /><MiniStat label="Conversations" value={data.counts.conversations} icon={MessageCircleMore} /><MiniStat label="Orders" value={data.counts.orders} icon={WalletCards} /><MiniStat label="Open issues" value={data.counts.openExceptions + data.counts.openRescues} icon={AlertCircle} /></div>
      <h3 className={styles.subheading}>Latest orders</h3>
      <div className={styles.orderList}>{data.latestOrders.map((order) => <div key={order.id}><span><strong>{money(order.totalAmount * 100)}</strong><small>{dateTime(order.createdAt)}</small></span><Badge value={order.status} /></div>)}{!data.latestOrders.length && <p className={styles.muted}>No orders recorded yet.</p>}</div>
      <section className={styles.dangerZone}>
        <div><span><Trash2 size={17} /></span><div><h3>Delete account</h3><p>Permanently removes the business, workspace data, and credential-login account. Google identities remain with Google but lose their Pipelixr workspace.</p></div></div>
        {deletion && deletion.state !== "done" ? <div className={styles.deletionProgress}><RefreshCw size={15} /><span><strong>{deletion.state === "dead_letter" ? "Deletion needs operator review" : "Deletion in progress"}</strong><small>{deletion.state === "dead_letter" ? deletion.errorCode ?? "Cleanup stopped safely." : `${deletion.deletedRecords} records removed. The account is already disabled.`}</small></span></div> : !access?.canDelete ? <p>Only operators with deletion permission can request or approve this action.</p> : approval === undefined ? <p>Checking deletion approval…</p> : approval && !approval.canApprove ? <p role="status">Waiting for a different authorized operator. This request expires at {dateTime(approval.expiresAt)}.</p> : !confirming ? <button className={styles.dangerButton} onClick={() => setConfirming(true)}><Trash2 size={15} /> {approval ? "Review deletion request" : "Request account deletion"}</button> : <div className={styles.confirmDelete}>
          <p>{approval ? "Approving starts permanent deletion." : "A different authorized operator must approve this request within 30 minutes. This step does not delete anything."}</p>
          <p>Type <strong>{data.business.name}</strong> to confirm. This action cannot be undone.</p>
          <input aria-label="Confirm business name" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} placeholder={data.business.name} autoComplete="off" />
          {(!access.deletionFresh || refreshCode) && <AdminCodeForm onVerified={() => { setRefreshCode(false); setDeleteError(null); }} />}
          {deleteError && <span className={styles.deleteError} role="alert">{deleteError}</span>}
          <div><button className={styles.secondaryButton} onClick={() => { setConfirming(false); setConfirmation(""); setDeleteError(null); setRefreshCode(false); }} disabled={deleting}>Cancel</button><button className={styles.dangerButton} onClick={() => void deleteAccount()} disabled={confirmation !== data.business.name || !access.deletionFresh || refreshCode || deleting}>{deleting ? "Saving…" : approval ? "Approve permanent deletion" : "Submit for approval"}</button></div>
        </div>}
      </section>
    </>}
  </aside></div>;
}

function Operations() {
  const data = useQuery(api.admin.operations, {});
  if (data === undefined) return <AdminLoading label="Loading operations" embedded />;
  return <div className={styles.page}>
    <PageHeading title="Operations" description="Connection health, provider uncertainty, support requests, and processing diagnostics." controls={<span className={styles.liveLarge}><i /> Realtime monitoring</span>} />
    <section className={styles.metricsGridThree}>
      <MetricCard label="Unhealthy workspaces" value={number(data.unhealthyBusinesses.length)} helper="Disconnected, pending, or errored" icon={WifiOff} tone="red" />
      <MetricCard label="Dead-letter events" value={number(data.deadLetters.length)} helper="Exhausted ingestion retries" icon={RefreshCw} tone="amber" />
      <MetricCard label="Unknown or duplicate sends" value={number(data.unknownDispatches.length + data.duplicateDispatches.length)} helper="Never auto-retried; verify in WhatsApp" icon={AlertCircle} tone="violet" />
    </section>
    <section className={styles.opsGrid}>
      <article className={styles.card}><CardHeader title="Connection incidents" description="Workspaces outside a connected state" icon={WifiOff} />
        <div className={styles.incidentList}>{data.unhealthyBusinesses.map((item) => <Link href={`/admin/businesses`} key={item.id} className={styles.incident}><span className={styles.incidentIcon}><WifiOff size={17} /></span><div><strong>{item.name}</strong><small>{item.lastError ?? `${title(item.sessionState ?? item.status)} session`}</small></div><span><Badge value={item.status} /><small>{item.updatedAt ? relative(item.updatedAt) : "No session"}</small></span></Link>)}{!data.unhealthyBusinesses.length && <HealthyState label="All workspaces are connected" />}</div>
      </article>
      <article className={styles.card}><CardHeader title="Dead-letter queue" description="Events that exhausted processing retries" icon={RefreshCw} />
        <div className={styles.compactTable}>{data.deadLetters.map((item) => <div key={item.id}><span><strong>{item.businessName}</strong><small>{item.errorCode ?? "Unclassified failure"}</small></span><span><b>{item.attempts} attempts</b><small>{relative(item.receivedAt)}</small></span></div>)}{!data.deadLetters.length && <HealthyState label="No dead-letter events" />}</div>
      </article>
      <article className={styles.card}><CardHeader title="Send uncertainty" description="Unknown outcomes and duplicate-provider evidence" icon={AlertCircle} />
        <div className={styles.compactTable}>{data.unknownDispatches.map((item) => <div key={item.id}><span><strong>{item.businessName}</strong><small>{item.errorCode ?? "Provider did not confirm delivery"}</small></span><span><b>Unknown</b><small>{relative(item.createdAt)}</small></span></div>)}{data.duplicateDispatches.map((item) => <div key={item.id}><span><strong>{item.businessName}</strong><small>{item.providerMessageId ?? "Repeated provider message ID"}</small></span><span><b>Duplicate</b><small>{relative(item.detectedAt)}</small></span></div>)}{!data.unknownDispatches.length && !data.duplicateDispatches.length && <HealthyState label="No uncertain or duplicate sends" />}</div>
      </article>
      <article className={styles.card}><CardHeader title="Active connection incidents" description="Provider interruptions tracked by the workspace" icon={Activity} />
        <div className={styles.compactTable}>{data.activeIncidents.map((item) => <div key={item.id}><span><strong>{item.businessName}</strong><small>{item.code ?? title(item.kind)}</small></span><span><b>Incident</b><small>{relative(item.startedAt)}</small></span></div>)}{!data.activeIncidents.length && <HealthyState label="No active connection incidents" />}</div>
      </article>
      <AdminSupportQueue />
      <article className={`${styles.card} ${styles.fullWidth}`}><CardHeader title="Failed billing webhooks" description="Sanitized provider event metadata; payment secrets are never exposed" icon={ShieldCheck} />
        <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Business</th><th>Event</th><th>Error code</th><th>Received</th></tr></thead><tbody>{data.failedWebhooks.map((item) => <tr key={item.id}><td>{item.businessName}</td><td><code>{item.eventType}</code></td><td><Badge value={item.code ?? "unknown"} /></td><td>{dateTime(item.receivedAt)}</td></tr>)}</tbody></table>{!data.failedWebhooks.length && <HealthyState label="No failed webhooks" />}</div>
      </article>
    </section>
  </div>;
}

function Learning() {
  const [rangeDays, setRangeDays] = useState<RangeDays>(30);
  const data = useQuery(api.admin.learning, { rangeDays });
  if (data === undefined) return <AdminLoading label="Loading product learning metrics" embedded />;
  const metric = data.metrics;
  return <div className={styles.page}>
    <PageHeading title="Learning & safer growth" description="Real usage evidence to guide automation quality, activation, and provider operations." controls={<RangeControl value={rangeDays} onChange={setRangeDays} />} />
    {!data.dataComplete && <DataNotice />}
    <section className={styles.metricsGrid}>
      <MetricCard label="WhatsApp connection completion" value={percent(metric.connectionCompletion)} helper={`${metric.connectedBusinesses} of ${metric.totalBusinesses} businesses`} icon={Wifi} tone="green" />
      <MetricCard label="Time to first useful opportunity" value={duration(metric.averageTimeToFirstOpportunityMs)} helper={`${metric.opportunityBusinesses} businesses reached one`} icon={TrendingUp} tone="blue" />
      <MetricCard label="Completed a suggested action" value={percent(metric.suggestedActionCompletion)} helper={`${metric.businessesCompletingActions} of ${metric.businessesReceivingSuggestions} with suggestions`} icon={CheckCircle2} tone="violet" />
      <MetricCard label="Weekly retained businesses" value={number(metric.weeklyRetainedBusinesses)} helper={`${metric.previousWeekActiveBusinesses} active in the prior week`} icon={UsersRound} tone="amber" />
      <MetricCard label="Buying-signal precision" value={nullablePercent(metric.buyingSignalPrecision)} helper={`${metric.labeledMessages} labelled · ${nullablePercent(metric.falsePositiveRate)} false positive`} icon={Gauge} tone="green" />
      <MetricCard label="Response-time reduction" value={signedPercent(metric.responseTimeReduction)} helper={`${duration(metric.earlierResponseMs)} earlier → ${duration(metric.recentResponseMs)} recent`} icon={Clock3} tone="blue" />
      <MetricCard label="Automation opt-in rate" value={percent(metric.automationOptInRate)} helper={`${metric.automationOptedIn} businesses explicitly opted in`} icon={Bot} tone="violet" />
      <MetricCard label="Wrong / unsupported replies" value={nullablePercent(metric.wrongUnsupportedReplyRate)} helper={`${metric.replyFeedbackSamples} seller-rated assistant replies`} icon={AlertCircle} tone="red" />
    </section>
    <section className={styles.metricsGridThree}>
      <MetricCard label="Connection incidents" value={number(metric.connectionIncidents)} helper={`Recorded in the last ${rangeDays} days`} icon={WifiOff} tone="red" />
      <MetricCard label="Duplicate sends" value={number(metric.duplicateSends)} helper="Provider-message duplication evidence" icon={RefreshCw} tone="amber" />
      <MetricCard label="Response samples" value={number(metric.responseSamples)} helper="Inbound-to-reply pairs" icon={MessageCircleMore} tone="blue" />
    </section>
    <section className={styles.opsGrid}>
      <article className={styles.card}><CardHeader title="Language and ambiguity evidence" description="Labels collected while businesses use automation" icon={Brain} /><div className={styles.evidenceGrid}><Evidence label="English" value={data.evidence.english} /><Evidence label="Pidgin" value={data.evidence.pidgin} /><Evidence label="Mixed language" value={data.evidence.mixed} /><Evidence label="Ambiguous buying language" value={data.evidence.ambiguousLanguage} /></div></article>
      <article className={styles.card}><CardHeader title="Media evidence" description="Real-world samples reviewed by sellers" icon={MessageCircleMore} /><div className={styles.evidenceGrid}><Evidence label="Voice notes" value={data.evidence.voiceNotes} /><Evidence label="Product images" value={data.evidence.productImages} /><Evidence label="Payment receipts" value={data.evidence.paymentReceipts} /></div></article>
      <article className={`${styles.card} ${styles.fullWidth}`}><CardHeader title="Seller vertical coverage" description="Use this to choose the next one or two focused verticals" icon={Building2} /><div className={styles.verticalList}>{data.evidence.sellerVerticals.map((item) => <div key={item.vertical}><strong>{item.vertical}</strong><span>{number(item.samples)} labelled samples</span></div>)}{!data.evidence.sellerVerticals.length && <HealthyState label="Vertical labels will appear as sellers review messages" />}</div></article>
    </section>
  </div>;
}

function BillingOverview({ openBusiness }: { openBusiness: (id: Id<"businesses">) => void }) {
  const [rangeDays, setRangeDays] = useState<RangeDays>(30);
  const data = useQuery(api.admin.billing, { rangeDays });
  if (data === undefined) return <AdminLoading label="Loading billing" embedded />;
  const maxPlanMrr = Math.max(1, ...data.planMix.map((item) => item.mrrKobo));
  return <div className={`${styles.page} ${styles.billingOverview}`}>
    <div className={styles.headingControls}><RangeControl value={rangeDays} onChange={setRangeDays} /></div>
    {!data.dataComplete && <DataNotice />}
    <section className={styles.metricsGrid}>
      <MetricCard label="Estimated recurring revenue" value={money(data.summary.mrrKobo)} helper="Monthly equivalent of current renewing subscriptions" icon={CircleDollarSign} tone="green" />
      <MetricCard label="Payments after confirmed refunds" value={money(data.summary.netKobo)} helper={`${money(data.summary.grossKobo)} in charges less refunds recorded over ${rangeDays} days, before Paystack fees`} icon={ArrowUpRight} tone="blue" />
      <MetricCard label="Active paid plans" value={number(data.summary.active)} helper="Includes prepaid plans; excludes trials and plans ending" icon={Banknote} tone="violet" />
      <MetricCard label="At risk" value={number(data.summary.pastDue + data.summary.cancelling)} helper={`${data.summary.pastDue} past due · ${data.summary.cancelling} cancelling`} icon={ArrowDownRight} tone="red" />
    </section>
    <section className={styles.billingGrid}>
      <article className={styles.card}><CardHeader title="Revenue by plan" description="Monthly recurring revenue contribution" icon={TrendingUp} /><div className={styles.planBars}>{data.planMix.map((item) => <div key={item.plan}><span><strong>{title(item.plan)}</strong><small>{item.subscriptions} subscriptions</small></span><div><i style={{ width: `${(item.mrrKobo / maxPlanMrr) * 100}%` }} /></div><b>{money(item.mrrKobo)}</b></div>)}{!data.planMix.length && <EmptyState title="No subscriptions yet" description="Plan revenue will appear after the first subscription is created." />}</div></article>
      <article className={styles.card}><CardHeader title="Subscriptions to follow up" description="Open a business to review access or help with payment." icon={AlertCircle} /><div className={styles.attentionAccounts}>{data.attention.map((item) => <div key={item.id}><span className={styles.entityMini}>{initials(item.businessName)}</span><div><button type="button" className={styles.secondaryButton} onClick={() => openBusiness(item.businessId)}>{item.businessName}</button><small>{title(item.plan)} · {item.periodEnd ? `${item.status === "cancel_at_period_end" ? "Paid period ends" : "Scheduled period end"} ${date(item.periodEnd)}` : "No period end"}</small></div><Badge value={item.status} /></div>)}{!data.attention.length && <HealthyState label="No at-risk subscriptions" />}</div></article>
      <article className={`${styles.card} ${styles.fullWidth}`}>
        <CardHeader title="Recent payments" description="Latest verified and recorded transactions" icon={WalletCards} />
        {data.recentPayments.length ? <div className={styles.tableWrap} role="region" aria-label="Recent payment results" tabIndex={0}>
          <table className={styles.table}><thead><tr><th scope="col">Business</th><th scope="col">Amount</th><th scope="col">Status</th><th scope="col">Method</th><th scope="col">Recorded date</th></tr></thead><tbody>{data.recentPayments.map((payment) => <tr key={payment.id}><td><strong>{payment.businessName}</strong></td><td className={styles.moneyCell}>{money(payment.amountKobo)}</td><td><Badge value={payment.status} /></td><td>{title(payment.channel ?? "unknown")}</td><td>{dateTime(payment.paidAt)}</td></tr>)}</tbody></table>
        </div> : <EmptyState title="No payments in this period" description="Try a longer date range." />}
      </article>
    </section>
  </div>;
}

function PageHeading({ title: heading, description, controls }: { title: string; description: string; controls?: ReactNode }) { return <div className={styles.pageHeading}><div><h1>{heading}</h1><p>{description}</p></div>{controls && <div className={styles.headingControls}>{controls}</div>}</div>; }
function RangeControl({ value, onChange }: { value: RangeDays; onChange: (value: RangeDays) => void }) { return <div className={styles.rangeControl} role="group" aria-label="Reporting range">{([7, 30, 90] as RangeDays[]).map((days) => <button key={days} type="button" aria-pressed={value === days} onClick={() => onChange(days)} className={value === days ? styles.rangeActive : ""}>{days} days</button>)}</div>; }
function MetricCard({ label, value, helper, icon: Icon, tone }: { label: string; value: string; helper: string; icon: LucideIcon; tone: string }) { return <article className={styles.metricCard} data-tone={tone}><div className={styles.metricIcon}><Icon size={20} /></div><span>{label}</span><strong>{value}</strong><small>{helper}</small></article>; }
function MiniStat({ label, value, icon: Icon }: { label: string; value: number; icon: LucideIcon }) { return <article className={styles.miniStat}><Icon size={18} /><div><strong>{number(value)}</strong><span>{label}</span></div></article>; }
function CardHeader({ title: heading, description, icon: Icon }: { title: string; description: string; icon: LucideIcon }) { return <div className={styles.cardHeader}><div><span className={styles.cardIcon}><Icon size={17} aria-hidden="true" /></span><div><h2>{heading}</h2><p>{description}</p></div></div></div>; }
function LegendItem({ label, value, tone }: { label: string; value: number; tone: string }) { return <div className={styles.legendItem} data-tone={tone}><span><i />{label}</span><strong>{number(value)}</strong></div>; }
function StatusRow({ label, value, total, tone }: { label: string; value: number; total: number; tone: string }) { return <div className={styles.statusRow} data-tone={tone}><span><i />{label}</span><div><b style={{ width: `${(value / total) * 100}%` }} /></div><strong>{value}</strong></div>; }
function AttentionItem({ icon: Icon, label, value, tone }: { icon: LucideIcon; label: string; value: number; tone: string }) { return <div className={styles.attentionItem} data-tone={tone}><span><Icon size={16} /></span><strong>{label}</strong><b>{value}</b></div>; }
function Evidence({ label, value }: { label: string; value: number }) { return <div className={styles.evidenceItem}><strong>{number(value)}</strong><span>{label}</span></div>; }
function Badge({ value }: { value: string }) { const normalized = value.toLowerCase(); return <span className={styles.badge} data-status={normalized}>{title(value)}</span>; }
function HealthyState({ label }: { label: string }) { return <div className={styles.healthy}><CheckCircle2 size={19} /><span>{label}</span></div>; }
function EmptyState({ title: heading, description }: { title: string; description: string }) { return <div className={styles.empty}><Search size={21} /><strong>{heading}</strong><p>{description}</p></div>; }
function DataNotice() { return <div className={styles.dataNotice}><AlertCircle size={16} /><span>This view reached its safety limit. Totals are a bounded operational snapshot, not a full export.</span></div>; }
function AdminLoading({ label, embedded = false }: { label: string; embedded?: boolean }) { return <div className={`${styles.loading} ${embedded ? styles.loadingEmbedded : ""}`}><span /><strong>{label}</strong></div>; }
function AccessState({ title: heading, description, children }: { title: string; description: string; children?: ReactNode }) { return <main className={styles.accessState}><div className={styles.accessIcon}><ShieldCheck size={30} /></div><span className={styles.eyebrow}>Pipelixr Admin</span><h1>{heading}</h1><p>{description}</p>{children}<div><DocumentLink href="/dashboard" className={styles.primaryButton}>Return to workspace</DocumentLink><button className={styles.secondaryButton} onClick={() => void signOut({ callbackUrl: "/login" })}>Sign out</button></div></main>; }

function AdminCodeForm({ onVerified }: { onVerified?: () => void }) {
  const verify = useAction(api.auth.verifyAdmin);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !/^\d{6}$/.test(code)) return;
    setBusy(true); setError(false);
    try {
      if (await verify({ code })) onVerified?.();
      else setError(true);
    } catch { setError(true); }
    finally { setCode(""); setBusy(false); }
  }
  return <form className={styles.adminCode} onSubmit={(event) => void submit(event)}>
    <label>Authenticator code<input type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required value={code} onChange={(event) => setCode(event.target.value)} /></label>
    <button className={styles.primaryButton} disabled={busy || code.length !== 6}>{busy ? "Verifying…" : "Verify code"}</button>
    {error && <p role="alert">Code not accepted. Wait for a new code or try again later.</p>}
  </form>;
}

function initials(value: string) { return value.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase()).join("") || "A"; }
function title(value: string) { return value.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase()); }
function compactId(value: string) { return value.length > 24 ? `${value.slice(0, 12)}…${value.slice(-6)}` : value; }
function number(value: number) { return new Intl.NumberFormat("en-NG").format(value); }
function percent(value: number) { return `${Math.round(value * 100)}%`; }
function nullablePercent(value: number | null) { return value === null ? "N/A" : percent(value); }
function signedPercent(value: number | null) { return value === null ? "N/A" : `${value < 0 ? "−" : ""}${Math.abs(Math.round(value * 100))}%`; }
function duration(value: number | null) { if (value === null) return "N/A"; const minutes = Math.round(value / 60_000); if (minutes < 60) return `${minutes}m`; const hours = Math.round(minutes / 60); if (hours < 48) return `${hours}h`; return `${Math.round(hours / 24)}d`; }
function date(timestamp: number) { return new Intl.DateTimeFormat("en-NG", { day: "2-digit", month: "short", year: "numeric" }).format(timestamp); }
function shortDate(timestamp: number) { return new Intl.DateTimeFormat("en-NG", { day: "numeric", month: "short", timeZone: "UTC" }).format(timestamp); }
function dateTime(timestamp: number) { return new Intl.DateTimeFormat("en-NG", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }).format(timestamp); }
function relative(timestamp: number) { const seconds = Math.round((timestamp - Date.now()) / 1000); const formatter = new Intl.RelativeTimeFormat("en", { numeric: "auto" }); const abs = Math.abs(seconds); if (abs < 60) return formatter.format(seconds, "second"); if (abs < 3600) return formatter.format(Math.round(seconds / 60), "minute"); if (abs < 86400) return formatter.format(Math.round(seconds / 3600), "hour"); return formatter.format(Math.round(seconds / 86400), "day"); }
