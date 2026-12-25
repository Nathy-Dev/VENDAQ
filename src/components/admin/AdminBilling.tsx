"use client";

import Link from "next/link";
import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import { usePaginatedQuery, useQuery } from "convex/react";
import { useState, type ReactNode } from "react";
import { History } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { AdminLoading, PageHeading, RangeControl, type RangeDays } from "./AdminUi";
import { BillingMore, BillingPanel, billingDate, billingNavGroups, billingViewCopy, billingViewHref, parseBillingView, type BillingView } from "./AdminBillingUi";
import styles from "./AdminBilling.module.css";

const AdminBillingAccounts = dynamic(() => import("./AdminBillingAccounts"), { loading: () => <AdminLoading label="Loading customer billing" embedded /> });
const AdminBillingOverview = dynamic(() => import("./AdminBillingOverview"), { loading: () => <AdminLoading label="Loading billing overview" embedded /> });
const AdminBillingPayments = dynamic(() => import("./AdminBillingPayments"), { loading: () => <AdminLoading label="Loading payments and refunds" embedded /> });
const BillingPlans = dynamic(() => import("./AdminBillingSettings").then((module) => module.BillingPlans), { loading: () => <AdminLoading label="Loading plans and prices" embedded /> });
const BillingRules = dynamic(() => import("./AdminBillingSettings").then((module) => module.BillingRules), { loading: () => <AdminLoading label="Loading billing rules" embedded /> });
const BillingCoupons = dynamic(() => import("./AdminBillingSettings").then((module) => module.BillingCoupons), { loading: () => <AdminLoading label="Loading coupons" embedded /> });

export default function AdminBilling({ verify }: { verify: (onVerified: () => void) => ReactNode }) {
  const searchParams = useSearchParams();
  const view = parseBillingView(searchParams.get("view"));
  const businessId = (searchParams.get("business") as Id<"businesses"> | null) ?? undefined;
  const reference = searchParams.get("reference") ?? undefined;
  const [rangeDays, setRangeDays] = useState<RangeDays>(30);
  const settings = useQuery(api.billingAdmin.settings, {});
  const copy = billingViewCopy[view];

  function navigate(target: BillingView, extra?: { business?: Id<"businesses">; reference?: string }) {
    const url = new URL(window.location.href);
    if (target === "overview") url.searchParams.delete("view"); else url.searchParams.set("view", target);
    url.searchParams.delete("business");
    url.searchParams.delete("reference");
    if (extra?.business) url.searchParams.set("business", extra.business);
    if (extra?.reference) url.searchParams.set("reference", extra.reference);
    window.history.pushState(null, "", url);
  }

  const alerts = settings ? [
    !settings.paymentConnectionReady && { tone: "danger", text: "Paystack setup is needed before customers can pay online." },
    settings.paymentMode === "test" && { tone: "warning", text: "Test payments only. Customers are not charged real money in this environment." },
    !settings.catalog.policy.checkoutEnabled && { tone: "warning", text: "New online payments are paused. Existing renewals are unaffected." },
  ].filter((alert): alert is { tone: string; text: string } => Boolean(alert)) : [];

  return <div className={styles.page}>
    <nav className={styles.mobileNav} aria-label="Billing tools">
      {billingNavGroups.flatMap((group) => group.items).map(({ id, label, icon: Icon }) => <Link key={id} href={billingViewHref(id)} scroll={false} className={styles.mobileNavItem} aria-current={view === id ? "page" : undefined}>
        <Icon size={15} aria-hidden="true" /><span>{label}</span>
      </Link>)}
    </nav>
    <PageHeading title={copy.title} description={copy.description} controls={view === "overview" ? <RangeControl value={rangeDays} onChange={setRangeDays} /> : undefined} />
    {alerts.length > 0 && <div className={styles.alerts} role="status">
      {alerts.map((alert) => <p key={alert.text} className={styles.alert} data-tone={alert.tone}>{alert.text}</p>)}
    </div>}
    {view === "overview" && <AdminBillingOverview rangeDays={rangeDays} openBusiness={(id) => navigate("businesses", { business: id })} />}
    {view === "plans" && (settings ? <BillingPlans settings={settings} /> : <AdminLoading label="Loading plans and prices" embedded />)}
    {view === "coupons" && <BillingCoupons settings={settings} />}
    {view === "businesses" && <AdminBillingAccounts selected={businessId} onSelect={(id) => navigate("businesses", id ? { business: id } : undefined)} onPayments={(id, _name, reference) => navigate("payments", { business: id, reference })} verify={verify} />}
    {view === "payments" && <AdminBillingPayments key={`${businessId ?? "all"}:${reference ?? ""}`} businessId={businessId} reference={reference} onSearch={(value) => navigate("payments", { business: businessId, reference: value })} onLookup={(value) => navigate("payments", { reference: value })} onClearBusiness={() => navigate("payments")} onClearReference={() => navigate("payments", { business: businessId })} verify={verify} />}
    {view === "rules" && (settings ? <BillingRules settings={settings} /> : <AdminLoading label="Loading billing rules" embedded />)}
    {view === "history" && <BillingHistory />}
  </div>;
}

function BillingHistory() {
  const { results, status, loadMore } = usePaginatedQuery(api.billingAdmin.history, {}, { initialNumItems: 15 });
  return <BillingPanel title="Billing change history" description="See what was changed, who changed it, and when. Times are shown in Lagos time." icon={History}>
    {status === "LoadingFirstPage" ? <AdminLoading label="Loading changes" embedded /> : results.length === 0 ? <p>No billing changes have been made from this dashboard yet.</p> : <ol className={styles.timeline}>
      {results.map(({ _id, _creationTime, actor, label, detail, businessName }) => <li key={_id} className={styles.timelineItem}>
        <span className={styles.timelineDot} aria-hidden="true" />
        <div className={styles.timelineBody}>
          <strong>{label}</strong>
          <p>{businessName && `${businessName} · `}{detail}</p>
          <small>By {actor} · {billingDate.format(_creationTime)}</small>
        </div>
      </li>)}
    </ol>}
    <BillingMore status={status} onMore={() => loadMore(15)} label="Show more changes" />
  </BillingPanel>;
}
