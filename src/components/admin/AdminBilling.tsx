"use client";

import { usePaginatedQuery, useQuery } from "convex/react";
import { useState, type ReactNode } from "react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import AdminBillingAccounts from "./AdminBillingAccounts";
import AdminBillingPayments, { type PaymentFilter } from "./AdminBillingPayments";
import { BillingCoupons, BillingPlans, BillingRules } from "./AdminBillingSettings";
import { BillingMore, BillingPanel, billingDate } from "./AdminBillingUi";
import styles from "./AdminBilling.module.css";

const sections = [
  { id: "overview", label: "Overview" }, { id: "plans", label: "Plans & prices" }, { id: "coupons", label: "Coupons" },
  { id: "businesses", label: "Customer billing" }, { id: "payments", label: "Payments & refunds" },
  { id: "rules", label: "Billing rules" }, { id: "history", label: "Change history" },
] as const;
type Section = typeof sections[number]["id"];

export default function AdminBilling({ overview, verify }: { overview: (openBusiness: (id: Id<"businesses">) => void) => ReactNode; verify: (onVerified: () => void) => ReactNode }) {
  const [section, setSection] = useState<Section>("overview");
  const [businessId, setBusinessId] = useState<Id<"businesses">>();
  const [paymentFilter, setPaymentFilter] = useState<PaymentFilter>();
  const settings = useQuery(api.billingAdmin.settings, {});

  function navigate(target: Section) {
    setSection(target);
    if (target === "businesses") setBusinessId(undefined);
    if (target === "payments") setPaymentFilter(undefined);
  }

  return <div className={styles.page}>
    <nav className={styles.tabs} aria-label="Billing tools">
      {sections.map(({ id, label }) => <button key={id} type="button" aria-pressed={id === section} onClick={() => navigate(id)}>{label}</button>)}
    </nav>
    {settings && (!settings.catalog.policy.checkoutEnabled || !settings.paymentConnectionReady || settings.paymentMode === "test") && <div className={styles.note}>
      {!settings.paymentConnectionReady ? <p>Paystack setup is needed before customers can pay online.</p> : settings.paymentMode === "test" && <p>Test payments only. Customers are not charged real money in this environment.</p>}
      {!settings.catalog.policy.checkoutEnabled && <p>New online payments are paused. Existing renewals are unaffected.</p>}
    </div>}
    {section === "overview" && overview((id) => { setBusinessId(id); setSection("businesses"); })}
    {section === "plans" && (settings ? <BillingPlans settings={settings} /> : <p role="status">Loading plans and prices…</p>)}
    {section === "coupons" && <BillingCoupons settings={settings} />}
    {section === "businesses" && <AdminBillingAccounts selected={businessId} onSelect={setBusinessId} onPayments={(id, name, reference) => { setPaymentFilter({ businessId: id, businessName: name, reference }); setSection("payments"); }} verify={verify} />}
    {section === "payments" && <AdminBillingPayments key={`${paymentFilter?.businessId ?? "all"}:${paymentFilter?.reference ?? ""}`} filter={paymentFilter} clear={() => setPaymentFilter(undefined)} verify={verify} />}
    {section === "rules" && (settings ? <BillingRules settings={settings} /> : <p role="status">Loading billing rules…</p>)}
    {section === "history" && <BillingHistory />}
  </div>;
}

function BillingHistory() {
  const { results, status, loadMore } = usePaginatedQuery(api.billingAdmin.history, {}, { initialNumItems: 15 });
  return <BillingPanel title="Billing change history" description="See what was changed, who changed it, and when. Times are shown in Lagos time.">
    {status === "LoadingFirstPage" ? <p role="status">Loading changes…</p> : results.length === 0 ? <p>No billing changes have been made from this dashboard yet.</p> : <ul className={styles.rows}>
      {results.map(({ _id, _creationTime, actor, label, detail, businessName }) => <li key={_id} className={styles.row}><div><strong>{label}</strong><p>{businessName && `${businessName} · `}{detail}</p><small>By {actor} · {billingDate.format(_creationTime)}</small></div></li>)}
    </ul>}
    <BillingMore status={status} onMore={() => loadMore(15)} label="Show more changes" />
  </BillingPanel>;
}
