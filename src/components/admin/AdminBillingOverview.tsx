"use client";

import { useQuery } from "convex/react";
import { AlertCircle, ArrowDownRight, ArrowUpRight, Banknote, CircleDollarSign, TrendingUp, WalletCards } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { nairaFromKobo as money } from "@/lib/plan-presentation";
import { AdminLoading, Badge, CardHeader, DataNotice, EmptyState, HealthyState, MetricCard, date, dateTime, initials, title, type RangeDays } from "./AdminUi";
import billingStyles from "./AdminBilling.module.css";
import consoleStyles from "./AdminConsole.module.css";

export default function AdminBillingOverview({ rangeDays, openBusiness }: { rangeDays: RangeDays; openBusiness: (id: Id<"businesses">) => void }) {
  const data = useQuery(api.admin.billing, { rangeDays });
  if (data === undefined) return <AdminLoading label="Loading billing overview" embedded />;
  const maxPlanMrr = Math.max(1, ...data.planMix.map((item) => item.mrrKobo));
  return <>
    {!data.dataComplete && <DataNotice />}
    <section className={billingStyles.overviewMetrics}>
      <MetricCard label="Estimated recurring revenue" value={money(data.summary.mrrKobo)} helper="Monthly equivalent of current renewing subscriptions" icon={CircleDollarSign} tone="green" />
      <MetricCard label="Payments after confirmed refunds" value={money(data.summary.netKobo)} helper={`${money(data.summary.grossKobo)} in charges less refunds recorded over ${rangeDays} days, before Paystack fees`} icon={ArrowUpRight} tone="blue" />
      <MetricCard label="Active paid plans" value={data.summary.active.toLocaleString("en-NG")} helper="Includes prepaid plans; excludes trials and plans ending" icon={Banknote} tone="violet" />
      <MetricCard label="At risk" value={(data.summary.pastDue + data.summary.cancelling).toLocaleString("en-NG")} helper={`${data.summary.pastDue} past due · ${data.summary.cancelling} cancelling`} icon={ArrowDownRight} tone="red" />
    </section>
    <section className={billingStyles.overviewGrid}>
      <article className={billingStyles.card}>
        <CardHeader title="Revenue by plan" description="Monthly recurring revenue contribution" icon={TrendingUp} />
        <div className={billingStyles.planBars}>
          {data.planMix.map((item) => <div key={item.plan}><span><strong>{title(item.plan)}</strong><small>{item.subscriptions} subscription{item.subscriptions === 1 ? "" : "s"}</small></span><div><i style={{ width: `${(item.mrrKobo / maxPlanMrr) * 100}%` }} /></div><b>{money(item.mrrKobo)}</b></div>)}
          {!data.planMix.length && <EmptyState title="No subscriptions yet" description="Plan revenue will appear after the first subscription is created." />}
        </div>
      </article>
      <article className={billingStyles.card}>
        <CardHeader title="Subscriptions to follow up" description="Open a business to review access or help with payment." icon={AlertCircle} />
        <div className={billingStyles.attentionAccounts}>
          {data.attention.map((item) => <div key={item.id}>
            <span className={billingStyles.entityMini}>{initials(item.businessName)}</span>
            <div><button type="button" className={billingStyles.secondary} onClick={() => openBusiness(item.businessId)}>{item.businessName}</button><small>{title(item.plan)} · {item.periodEnd ? `${item.status === "cancel_at_period_end" ? "Paid period ends" : "Scheduled period end"} ${date(item.periodEnd)}` : "No period end"}</small></div>
            <Badge value={item.status} />
          </div>)}
          {!data.attention.length && <HealthyState label="No at-risk subscriptions" />}
        </div>
      </article>
      <article className={`${billingStyles.card} ${billingStyles.fullWidth}`}>
        <CardHeader title="Recent payments" description="Latest verified and recorded transactions" icon={WalletCards} />
        {data.recentPayments.length ? <div className={consoleStyles.tableWrap} role="region" aria-label="Recent payment results" tabIndex={0}>
          <table className={consoleStyles.table}>
            <thead><tr><th scope="col">Business</th><th scope="col">Amount</th><th scope="col">Status</th><th scope="col">Method</th><th scope="col">Recorded date</th></tr></thead>
            <tbody>{data.recentPayments.map((payment) => <tr key={payment.id}>
              <td><strong>{payment.businessName}</strong></td>
              <td className={consoleStyles.moneyCell}>{money(payment.amountKobo)}</td>
              <td><Badge value={payment.status} /></td>
              <td>{title(payment.channel ?? "unknown")}</td>
              <td>{dateTime(payment.paidAt)}</td>
            </tr>)}</tbody>
          </table>
        </div> : <EmptyState title="No payments in this period" description="Try a longer date range." />}
      </article>
    </section>
  </>;
}
