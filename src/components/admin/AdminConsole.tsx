"use client";

import Link from "next/link";
import dynamic from "next/dynamic";
import { usePathname, useSearchParams } from "next/navigation";
import { signOut, useSession } from "next-auth/react";
import { useAction, useMutation, useQuery } from "convex/react";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import {
  Activity,
  AlertCircle,
  ArrowUpRight,
  Banknote,
  Bot,
  Brain,
  Building2,
  CheckCircle2,
  ChevronDown,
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
import {
  AdminLoading,
  AttentionItem,
  Badge,
  CardHeader,
  DataNotice,
  EmptyState,
  Evidence,
  HealthyState,
  LegendItem,
  MetricCard,
  MiniStat,
  PageHeading,
  RangeControl,
  StatusRow,
  compactId,
  date,
  dateTime,
  duration,
  initials,
  nullablePercent,
  number,
  percent,
  relative,
  shortDate,
  signedPercent,
  title,
  type RangeDays,
} from "./AdminUi";
import { billingNavGroups, billingViewHref, billingViewLabel, parseBillingView } from "./AdminBillingUi";
import styles from "./AdminConsole.module.css";

const AdminSupportQueue = dynamic(() => import("./AdminSupportQueue"), {
  loading: () => <AdminLoading label="Loading support requests" embedded />,
});
const AdminBilling = dynamic(() => import("./AdminBilling"), {
  loading: () => <AdminLoading label="Loading billing tools" embedded />,
});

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
  const searchParams = useSearchParams();
  const { data: session } = useSession();
  const access = useQuery(api.admin.access, {});
  const section = currentSection(pathname);
  const billingView = parseBillingView(searchParams.get("view"));
  const [mobileOpen, setMobileOpen] = useState(false);
  const [billingToggle, setBillingToggle] = useState<{ section: Section; open: boolean } | null>(null);
  const billingOpen = billingToggle?.section === section ? billingToggle.open : section === "billing";
  const sidebarRef = useRef<HTMLElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const mobileCloseRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!mobileOpen) return;
    const sidebar = sidebarRef.current;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    mobileCloseRef.current?.focus();
    const desktop = window.matchMedia("(min-width: 801px)");
    const closeOnDesktop = (event: MediaQueryListEvent) => { if (event.matches) setMobileOpen(false); };
    desktop.addEventListener("change", closeOnDesktop);
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") { setMobileOpen(false); menuButtonRef.current?.focus(); return; }
      if (event.key !== "Tab" || !sidebar) return;
      const items = Array.from(sidebar.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input, select, textarea, [tabindex]:not([tabindex="-1"])')).filter((element) => element.offsetParent !== null);
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", onKeyDown);
      desktop.removeEventListener("change", closeOnDesktop);
    };
  }, [mobileOpen]);

  function closeMobile() {
    setMobileOpen(false);
    menuButtonRef.current?.focus();
  }

  if (access === undefined) return <AdminLoading label="Verifying admin access" />;
  if (!access.configured) return <AccessState title="Admin access is not configured" description="Add one or more authenticated user subjects to ADMIN_USER_IDS in the Convex deployment environment, then redeploy." />;
  if (access.needsSignIn) return <AccessState title="Sign in again to continue" description="Admin access expires eight hours after sign-in. Sign out, then sign in again to reopen the console." />;
  if (access.needsMfa) return <AccessState title="Verify your admin access" description="Enter the current six-digit code from your Pipelixr authenticator entry. Contact your security administrator if you don’t have one."><AdminCodeForm /></AccessState>;
  if (!access.isAdmin) return <AccessState title="You don’t have admin access" description="This console is restricted to explicitly authorized Pipelixr operators." />;

  const activeLabel = section === "billing" ? billingViewLabel(billingView) : navItems.find((item) => item.section === section)?.label ?? "Overview";

  return (
    <div className={styles.shell}>
      <a className="skip-link" href="#admin-content">Skip to content</a>
      <aside ref={sidebarRef} id="admin-sidebar" className={`${styles.sidebar} ${mobileOpen ? styles.sidebarOpen : ""}`} aria-label="Admin sidebar">
        <div className={styles.brandRow}>
          <Link href="/admin" className={styles.brand} onClick={() => setMobileOpen(false)}><Brand compact /><span>Pipelixr</span><em>ADMIN</em></Link>
          <button ref={mobileCloseRef} type="button" className={styles.mobileClose} onClick={closeMobile} aria-label="Close menu"><X size={20} /></button>
        </div>
        <nav className={styles.nav} aria-label="Admin navigation">
          <p className={styles.navLabel}>Workspace</p>
          {navItems.map(({ section: itemSection, label, icon: Icon }) => itemSection === "billing" ? (
            <div key={itemSection} className={styles.navBranch}>
              <div className={styles.navBranchHead}>
                <Link href="/admin/billing" onClick={() => setMobileOpen(false)} aria-current={section === "billing" && !billingOpen ? "page" : undefined} className={`${styles.navItem} ${section === "billing" ? styles.navItemActive : ""}`}>
                  <Icon size={18} aria-hidden="true" /><span>{label}</span>
                </Link>
                <button type="button" className={styles.navToggle} aria-expanded={billingOpen} aria-controls="billing-submenu" aria-label={billingOpen ? "Collapse Billing menu" : "Expand Billing menu"} onClick={() => setBillingToggle({ section, open: !billingOpen })}>
                  <ChevronDown size={16} className={billingOpen ? styles.navToggleOpen : undefined} aria-hidden="true" />
                </button>
              </div>
              {billingOpen && <nav id="billing-submenu" className={styles.subnav} aria-label="Billing tools">
                {billingNavGroups.map((group) => <div key={group.label} className={styles.subnavGroup}>
                  <p className={styles.subnavLabel}>{group.label}</p>
                  {group.items.map(({ id, label: itemLabel, icon: ItemIcon }) => {
                    const current = section === "billing" && billingView === id;
                    return <Link key={id} href={billingViewHref(id)} scroll={false} onClick={() => setMobileOpen(false)} aria-current={current ? "page" : undefined} className={`${styles.subnavItem} ${current ? styles.subnavItemActive : ""}`}>
                      <ItemIcon size={15} aria-hidden="true" /><span>{itemLabel}</span>
                    </Link>;
                  })}
                </div>)}
              </nav>}
            </div>
          ) : (
            <Link key={itemSection} href={itemSection === "overview" ? "/admin" : `/admin/${itemSection}`} onClick={() => setMobileOpen(false)} aria-current={section === itemSection ? "page" : undefined} className={`${styles.navItem} ${section === itemSection ? styles.navItemActive : ""}`}>
              <Icon size={18} aria-hidden="true" /><span>{label}</span>
            </Link>
          ))}
          <p className={styles.navLabel}>Product</p>
          <DocumentLink href="/dashboard" className={styles.navItem}><ExternalLink size={18} aria-hidden="true" /><span>Seller workspace</span></DocumentLink>
          <a href="mailto:support@pipelixr.com" className={styles.navItem}><LifeBuoy size={18} aria-hidden="true" /><span>Email support</span></a>
        </nav>
        <div className={styles.operator}>
          <span className={styles.avatar} aria-hidden="true">{initials(session?.user?.name ?? session?.user?.email ?? "Admin")}</span>
          <div><strong>{session?.user?.name ?? "Administrator"}</strong><span>{session?.user?.email ?? "Authorized operator"}</span></div>
          <button type="button" onClick={() => void signOut({ callbackUrl: "/login" })} aria-label="Sign out" title="Sign out"><LogOut size={17} aria-hidden="true" /></button>
        </div>
      </aside>
      {mobileOpen && <button type="button" className={styles.backdrop} onClick={closeMobile} aria-label="Close menu" tabIndex={-1} />}
      <main id="admin-content" tabIndex={-1} className={styles.main}>
        <header className={styles.topbar}>
          <button ref={menuButtonRef} type="button" className={styles.menuButton} onClick={() => setMobileOpen(true)} aria-label="Open menu" aria-controls="admin-sidebar" aria-expanded={mobileOpen}><Menu size={21} /></button>
          <div className={styles.crumb}>
            <span className={styles.eyebrow}>Pipelixr Control Center</span>
            <div className={styles.crumbTrail}>
              {section === "billing" ? <>
                <Link href="/admin/billing" scroll={false} className={styles.crumbParent}>Billing</Link>
                <ChevronRight size={14} aria-hidden="true" />
                <strong>{activeLabel}</strong>
              </> : <strong>{activeLabel}</strong>}
            </div>
          </div>
          <div className={styles.topActions}>
            {section !== "billing" && <span className={styles.live}><i aria-hidden="true" /> Live</span>}
            <span className={styles.topAvatar} aria-hidden="true">{initials(session?.user?.name ?? "Admin")}</span>
          </div>
        </header>
        <div className={styles.content}>
          {section === "overview" && <Overview />}
          {section === "learning" && <Learning />}
          {section === "businesses" && <Businesses />}
          {section === "operations" && <Operations />}
          {section === "billing" && <AdminBilling verify={(onVerified) => <AdminCodeForm onVerified={onVerified} />} />}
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
          <div className={styles.chartTotal}><strong>{money(data.revenue.grossKobo)}</strong><span><ArrowUpRight size={14} aria-hidden="true" /> gross volume</span></div>
          <div className={styles.barChart} role="img" aria-label={`Daily payment volume over ${rangeDays} calendar days. Total recorded successful charges: ${money(data.revenue.grossKobo)}.`}>
            {data.revenueTrend.map((item, index) => <div key={item.day} className={styles.barColumn} title={`${shortDate(item.day)}: ${money(item.grossKobo)}`}><span style={{ height: `${(item.grossKobo / maxTrend) * 100}%` }} /><i>{index % Math.max(1, Math.floor(rangeDays / 6)) === 0 ? shortDate(item.day) : ""}</i></div>)}
          </div>
          <details className={styles.chartTable}><summary>View daily totals</summary><div className={styles.tableWrap} role="region" aria-label="Daily payment totals" tabIndex={0}><table className={styles.table}><thead><tr><th scope="col">Recorded date (UTC)</th><th scope="col">Charges</th><th scope="col">Amount</th></tr></thead><tbody>{data.revenueTrend.map((item) => <tr key={item.day}><th scope="row">{shortDate(item.day)}</th><td>{number(item.payments)}</td><td>{money(item.grossKobo)}</td></tr>)}</tbody></table></div></details>
        </article>
        <article className={styles.card}>
          <CardHeader title="Workspace health" description="Live connection distribution" icon={Gauge} />
          <div className={styles.healthRing} style={{ "--health": `${connectedRate * 3.6}deg` } as CSSProperties}><div><strong>{connectedRate}%</strong><span>connected</span></div></div>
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
          <Link className={styles.cardLink} href="/admin/billing">View billing details <ChevronRight size={15} aria-hidden="true" /></Link>
        </article>
        <article className={styles.card}>
          <CardHeader title="Operations queue" description="Items that may need attention" icon={AlertCircle} />
          <div className={styles.attentionList}>
            <AttentionItem icon={WifiOff} label="Connection errors" value={data.businesses.error} tone="red" />
            <AttentionItem icon={RefreshCw} label="Dead-letter events" value={data.operations.deadLetters} tone="amber" />
            <AttentionItem icon={WalletCards} label="Failed billing webhooks" value={data.operations.failedWebhooks} tone="red" />
            <AttentionItem icon={UsersRound} label="Qualified outcomes" value={data.operations.qualifiedOutcomes} tone="blue" />
          </div>
          <Link className={styles.cardLink} href="/admin/operations">Open operations <ChevronRight size={15} aria-hidden="true" /></Link>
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
  const closeDrawer = useCallback(() => setSelectedId(null), []);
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
      <PageHeading title="Businesses" description="Monitor onboarding, subscriptions, and WhatsApp health across every workspace." controls={<button className={styles.secondaryButton} onClick={exportCsv}><Download size={16} aria-hidden="true" /> Export CSV</button>} />
      {!data.dataComplete && <DataNotice />}
      <section className={styles.listStats}>
        <MiniStat label="All businesses" value={data.businesses.length} icon={Building2} />
        <MiniStat label="Connected" value={data.businesses.filter((item) => item.whatsappStatus === "connected").length} icon={Wifi} />
        <MiniStat label="Needs attention" value={data.businesses.filter((item) => item.whatsappStatus === "error" || item.whatsappStatus === "disconnected").length} icon={AlertCircle} />
        <MiniStat label="Assistant enabled" value={data.businesses.filter((item) => item.assistantEnabled).length} icon={Bot} />
      </section>
      <section className={styles.card}>
        <div className={styles.tableToolbar}>
          <label className={styles.search}><Search size={16} aria-hidden="true" /><input type="search" aria-label="Search businesses" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search name, owner, or plan" /></label>
          <select value={status} onChange={(event) => setStatus(event.target.value)} aria-label="Filter connection status"><option value="all">All connections</option><option value="connected">Connected</option><option value="disconnected">Disconnected</option><option value="pending">Pending</option><option value="error">Error</option></select>
          <span className={styles.resultCount} role="status" aria-live="polite">{filtered.length} results</span>
        </div>
        <div className={styles.tableWrap} role="region" aria-label="Businesses" tabIndex={0}>
          <table className={styles.table}><thead><tr><th>Business</th><th>Connection</th><th>Plan</th><th>Assistant</th><th>Last health</th><th>Created</th><th><span className="sr-only">Open</span></th></tr></thead><tbody>
            {filtered.map((business) => <tr key={business.id} onClick={() => setSelectedId(business.id)}>
              <td><div className={styles.entity}><span aria-hidden="true">{initials(business.name)}</span><div><strong>{business.name}</strong><small>{business.industry ?? compactId(business.ownerId)}</small></div></div></td>
              <td><Badge value={business.whatsappStatus} /></td><td><div className={styles.planCell}><strong>{title(business.plan)}</strong><small>{title(business.subscriptionStatus)}</small></div></td>
              <td>{business.assistantEnabled ? <span className={styles.enabled}><CheckCircle2 size={14} aria-hidden="true" /> Enabled</span> : <span className={styles.muted}>Off</span>}</td>
              <td>{business.sessionLastHealthAt ? relative(business.sessionLastHealthAt) : "Never"}</td><td>{date(business.createdAt)}</td><td><button type="button" className={styles.rowOpen} aria-label={`Open ${business.name}`} onClick={(event) => { event.stopPropagation(); setSelectedId(business.id); }}><ChevronRight size={17} aria-hidden="true" /></button></td>
            </tr>)}
          </tbody></table>
          {!filtered.length && <EmptyState title="No businesses found" description="Try a different search term or connection filter." />}
        </div>
      </section>
      {selectedId && <BusinessDrawer id={selectedId} onClose={closeDrawer} />}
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
  const drawerRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  const titleId = `business-drawer-title-${id}`;

  useEffect(() => { closeRef.current = onClose; }, [onClose]);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    document.body.style.overflow = "hidden";
    drawerRef.current?.querySelector<HTMLElement>("button")?.focus();
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") { closeRef.current(); return; }
      if (event.key !== "Tab" || !drawerRef.current) return;
      const items = Array.from(drawerRef.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])')).filter((element) => element.offsetParent !== null);
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", onKeyDown);
      trigger?.focus();
    };
  }, []);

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
  return <div className={styles.drawerLayer}><button type="button" className={styles.drawerBackdrop} onClick={onClose} aria-label="Close details" tabIndex={-1} /><div ref={drawerRef} className={styles.drawer} role="dialog" aria-modal="true" aria-labelledby={titleId}>
    <div className={styles.drawerHeader}><div><span className={styles.eyebrow}>Business profile</span><h2 id={titleId}>{data?.business.name ?? "Loading…"}</h2></div><button type="button" onClick={onClose} aria-label="Close"><X size={20} aria-hidden="true" /></button></div>
    {data === undefined ? <AdminLoading label="Loading business details" embedded /> : !data ? <EmptyState title="Business unavailable" description="This workspace may have been removed." /> : <>
      <div className={styles.drawerHero}><span className={styles.largeAvatar} aria-hidden="true">{initials(data.business.name)}</span><div><Badge value={data.business.whatsappStatus} /><p>{data.business.industry ?? "Industry not specified"}</p></div></div>
      <dl className={styles.details}><div><dt>Owner ID</dt><dd>{data.business.ownerId}</dd></div><div><dt>Plan</dt><dd>{title(data.business.plan)} · {title(data.business.subscriptionStatus)}</dd></div><div><dt>Session</dt><dd>{title(data.business.sessionState ?? "not created")}</dd></div><div><dt>Created</dt><dd>{dateTime(data.business.createdAt)}</dd></div><div><dt>Last sync</dt><dd>{data.business.lastHistorySyncAt ? relative(data.business.lastHistorySyncAt) : "Never"}</dd></div></dl>
      <div className={styles.drawerMetrics}><MiniStat label="Customers" value={data.counts.customers} icon={UsersRound} /><MiniStat label="Conversations" value={data.counts.conversations} icon={MessageCircleMore} /><MiniStat label="Orders" value={data.counts.orders} icon={WalletCards} /><MiniStat label="Open issues" value={data.counts.openExceptions + data.counts.openRescues} icon={AlertCircle} /></div>
      <h3 className={styles.subheading}>Latest orders</h3>
      <div className={styles.orderList}>{data.latestOrders.map((order) => <div key={order.id}><span><strong>{money(order.totalAmount * 100)}</strong><small>{dateTime(order.createdAt)}</small></span><Badge value={order.status} /></div>)}{!data.latestOrders.length && <p className={styles.muted}>No orders recorded yet.</p>}</div>
      <section className={styles.dangerZone}>
        <div><span><Trash2 size={17} aria-hidden="true" /></span><div><h3>Delete account</h3><p>Permanently removes the business, workspace data, and credential-login account. Google identities remain with Google but lose their Pipelixr workspace.</p></div></div>
        {deletion && deletion.state !== "done" ? <div className={styles.deletionProgress}><RefreshCw size={15} aria-hidden="true" /><span><strong>{deletion.state === "dead_letter" ? "Deletion needs operator review" : "Deletion in progress"}</strong><small>{deletion.state === "dead_letter" ? deletion.errorCode ?? "Cleanup stopped safely." : `${deletion.deletedRecords} records removed. The account is already disabled.`}</small></span></div> : !access?.canDelete ? <p>Only operators with deletion permission can request or approve this action.</p> : approval === undefined ? <p>Checking deletion approval…</p> : approval && !approval.canApprove ? <p role="status">Waiting for a different authorized operator. This request expires at {dateTime(approval.expiresAt)}.</p> : !confirming ? <button type="button" className={styles.dangerButton} onClick={() => setConfirming(true)}><Trash2 size={15} aria-hidden="true" /> {approval ? "Review deletion request" : "Request account deletion"}</button> : <div className={styles.confirmDelete}>
          <p>{approval ? "Approving starts permanent deletion." : "A different authorized operator must approve this request within 30 minutes. This step does not delete anything."}</p>
          <p>Type <strong>{data.business.name}</strong> to confirm. This action cannot be undone.</p>
          <input aria-label="Confirm business name" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} placeholder={data.business.name} autoComplete="off" />
          {(!access.deletionFresh || refreshCode) && <AdminCodeForm onVerified={() => { setRefreshCode(false); setDeleteError(null); }} />}
          {deleteError && <span className={styles.deleteError} role="alert">{deleteError}</span>}
          <div><button type="button" className={styles.secondaryButton} onClick={() => { setConfirming(false); setConfirmation(""); setDeleteError(null); setRefreshCode(false); }} disabled={deleting}>Cancel</button><button type="button" className={styles.dangerButton} onClick={() => void deleteAccount()} disabled={confirmation !== data.business.name || !access.deletionFresh || refreshCode || deleting}>{deleting ? "Saving…" : approval ? "Approve permanent deletion" : "Submit for approval"}</button></div>
        </div>}
      </section>
    </>}
  </div></div>;
}

function Operations() {
  const data = useQuery(api.admin.operations, {});
  if (data === undefined) return <AdminLoading label="Loading operations" embedded />;
  return <div className={styles.page}>
    <PageHeading title="Operations" description="Connection health, provider uncertainty, support requests, and processing diagnostics." controls={<span className={styles.liveLarge}><i aria-hidden="true" /> Realtime monitoring</span>} />
    <section className={styles.metricsGridThree}>
      <MetricCard label="Unhealthy workspaces" value={number(data.unhealthyBusinesses.length)} helper="Disconnected, pending, or errored" icon={WifiOff} tone="red" />
      <MetricCard label="Dead-letter events" value={number(data.deadLetters.length)} helper="Exhausted ingestion retries" icon={RefreshCw} tone="amber" />
      <MetricCard label="Unknown or duplicate sends" value={number(data.unknownDispatches.length + data.duplicateDispatches.length)} helper="Never auto-retried; verify in WhatsApp" icon={AlertCircle} tone="violet" />
    </section>
    <section className={styles.opsGrid}>
      <article className={styles.card}><CardHeader title="Connection incidents" description="Workspaces outside a connected state" icon={WifiOff} />
        <div className={styles.incidentList}>{data.unhealthyBusinesses.map((item) => <Link href={`/admin/businesses`} key={item.id} className={styles.incident}><span className={styles.incidentIcon}><WifiOff size={17} aria-hidden="true" /></span><div><strong>{item.name}</strong><small>{item.lastError ?? `${title(item.sessionState ?? item.status)} session`}</small></div><span><Badge value={item.status} /><small>{item.updatedAt ? relative(item.updatedAt) : "No session"}</small></span></Link>)}{!data.unhealthyBusinesses.length && <HealthyState label="All workspaces are connected" />}</div>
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
        <div className={styles.tableWrap} role="region" aria-label="Failed billing webhooks" tabIndex={0}><table className={styles.table}><thead><tr><th>Business</th><th>Event</th><th>Error code</th><th>Received</th></tr></thead><tbody>{data.failedWebhooks.map((item) => <tr key={item.id}><td>{item.businessName}</td><td><code>{item.eventType}</code></td><td><Badge value={item.code ?? "unknown"} /></td><td>{dateTime(item.receivedAt)}</td></tr>)}</tbody></table>{!data.failedWebhooks.length && <HealthyState label="No failed webhooks" />}</div>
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

function AccessState({ title: heading, description, children }: { title: string; description: string; children?: ReactNode }) {
  return <main className={styles.accessState}><div className={styles.accessIcon}><ShieldCheck size={30} aria-hidden="true" /></div><span className={styles.eyebrow}>Pipelixr Admin</span><h1>{heading}</h1><p>{description}</p>{children}<div><DocumentLink href="/dashboard" className={styles.primaryButton}>Return to workspace</DocumentLink><button type="button" className={styles.secondaryButton} onClick={() => void signOut({ callbackUrl: "/login" })}>Sign out</button></div></main>;
}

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
