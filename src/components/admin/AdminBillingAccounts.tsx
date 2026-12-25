"use client";

import { useAction, useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useState, type ReactNode } from "react";
import { ArrowLeft, Building2, ChevronRight, CreditCard, HeartHandshake, Search, ShieldCheck } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { BILLING_PLAN_KEYS, BILLING_PLANS, type BillingPlan } from "../../../convex/lib/billingCatalog";
import { nairaFromKobo as money } from "@/lib/plan-presentation";
import { LoadingRows } from "../WorkspaceFeedback";
import { initials } from "./AdminUi";
import { BillingOperation, BillingPanel, billingDate, intervalNames, statusLabel, useBillingOperation } from "./AdminBillingUi";
import styles from "./AdminBilling.module.css";

type Account = NonNullable<FunctionReturnType<typeof api.billingAccounts.details>>;
type Change = "extend_trial" | "extend_grace" | "grant" | "remove_grant";
type Verify = (onVerified: () => void) => ReactNode;

export default function AdminBillingAccounts({ selected, onSelect, onPayments, verify }: { selected: Id<"businesses"> | undefined; onSelect: (id?: Id<"businesses">) => void; onPayments: (id: Id<"businesses">, name: string, reference?: string) => void; verify: Verify }) {
  const [input, setInput] = useState("");
  const [name, setName] = useState("");
  const results = useQuery(api.billingAccounts.find, selected ? "skip" : { name });
  const selectedAccount = useQuery(api.billingAccounts.details, selected ? { businessId: selected } : "skip");
  if (selected) return <div className={styles.stack}>
    <div><button type="button" className={styles.backButton} onClick={() => onSelect()}><ArrowLeft size={16} aria-hidden="true" />Back to businesses</button></div>
    {selectedAccount === undefined ? <LoadingRows label="Loading this business" rows={4} /> : selectedAccount ? <AccountDetails key={selected} account={selectedAccount} onPayments={onPayments} verify={verify} /> : <BillingPanel title="Business isn’t available" icon={Building2}><p>It may have been deleted. Return to the list and choose another business.</p></BillingPanel>}
  </div>;
  return <BillingPanel title="Find a business" description="Open a business to manage its trial, access, subscription, or payment history." icon={Search}>
    <form className={styles.search} onSubmit={(event) => { event.preventDefault(); setName(input.trim()); }}>
      <label className={styles.field}>Business name<input type="search" value={input} maxLength={100} onChange={(event) => setInput(event.target.value)} placeholder="e.g. Amara’s Boutique" /></label>
      <button className={styles.primary}><Search size={15} aria-hidden="true" />Search</button>
      {name && <button type="button" className={styles.secondary} onClick={() => { setInput(""); setName(""); }}>Clear search</button>}
    </form>
    <h3 className={styles.listHeading}>{name ? `Matches for “${name}”` : "Recently added businesses"}</h3>
    {results === undefined ? <LoadingRows label="Loading businesses" rows={4} /> : !results.length ? <p>No businesses found. Try a shorter name.</p> : <ul className={styles.rows}>
      {results.map((business) => <li key={business.id}><div className={styles.row}>
        <div className={styles.businessRow}><span className={styles.entityMini} aria-hidden="true">{initials(business.name)}</span><strong>{business.name}</strong></div>
        <button type="button" className={styles.secondary} aria-label={`Manage billing for ${business.name}`} onClick={() => onSelect(business.id)}>Manage billing<ChevronRight size={15} aria-hidden="true" /></button>
      </div></li>)}
    </ul>}
  </BillingPanel>;
}

function AccountDetails({ account, onPayments, verify }: { account: Account; onPayments: (id: Id<"businesses">, name: string, reference?: string) => void; verify: Verify }) {
  const stop = useAction(api.billing.stopBusinessRenewal);
  const email = useAction(api.billingAccounts.emailCardUpdate);
  const operation = useBillingOperation();
  const [change, setChange] = useState<Change | null>(null);
  const subscriptionId = account.subscriptionId;
  const end = account.complimentary?.endsAt ?? (account.status === "past_due" ? account.graceEndsAt : account.currentPeriodEnd);
  const plan = account.plan === "trial" || account.plan === "none" ? statusLabel(account.plan) : BILLING_PLANS[account.plan].name;
  const usage = account.assistedConversationLimit > 0 ? Math.min(100, Math.round((account.assistedConversationsUsed / account.assistedConversationLimit) * 100)) : 0;
  return <>
    <BillingPanel title={account.name} description="These controls apply only to this business. Nothing here creates a charge on a customer’s behalf." icon={Building2}>
      <dl className={styles.summary}>
        <div><dt>Plan</dt><dd>{plan}</dd></div>
        <div><dt>Status</dt><dd>{account.readOnly && account.status === "trialing" ? "Trial ended" : account.trialPendingActivation ? "Trial not started" : statusLabel(account.status)}</dd></div>
        <div><dt>{account.status === "past_due" ? "Time to pay ends" : account.trialPendingActivation ? "Trial setup deadline" : "Current access ends"}</dt><dd>{end ? billingDate.format(end) : "—"}</dd></div>
        <div><dt>Automatic renewal</dt><dd>{account.renews ? `${money(account.amountKobo)} · ${account.interval && intervalNames[account.interval]}` : "Off"}</dd></div>
        {account.scheduledChange && <div><dt>Scheduled plan</dt><dd>{BILLING_PLANS[account.scheduledChange.plan].name} · {intervalNames[account.scheduledChange.billingInterval]} · starts {account.currentPeriodEnd ? billingDate.format(account.currentPeriodEnd) : "at period end"}</dd></div>}
        <div><dt>AI-assisted chats</dt><dd>{account.assistedConversationsUsed.toLocaleString("en-NG")} / {account.assistedConversationLimit.toLocaleString("en-NG")}</dd></div>
        <div><dt>AI assistance</dt><dd>{account.readOnly ? "Paused" : account.aiAllowanceExhausted ? "Allowance used" : "Available"}</dd></div>
      </dl>
      <div className={styles.usageBar} aria-hidden="true"><i style={{ width: `${usage}%` }} /></div>
      <div className={styles.actions}>
        <button type="button" className={styles.primary} onClick={() => onPayments(account.id, account.name)}><CreditCard size={15} aria-hidden="true" />View payments</button>
        {account.pendingReference && <button type="button" className={styles.secondary} onClick={() => onPayments(account.id, account.name, account.pendingReference ?? undefined)}>Check open payment</button>}
        {account.canEmailCardLink && subscriptionId && <button type="button" className={styles.secondary} disabled={operation.busy} onClick={() => operation.confirm({ title: `Send ${account.name} a card update link?`, description: "Paystack sends this to the billing email for the subscription. It doesn’t charge a card or change the plan.", label: "Send update link", run: async () => {
          await email({ businessId: account.id, subscriptionId });
          return "Paystack sent the card update email.";
        } })}>Email a card update link</button>}
        {account.canStopRenewal && subscriptionId && <button type="button" className={styles.danger} disabled={operation.busy} onClick={() => operation.confirm({ title: `Stop renewal for ${account.name}?`, description: "Paystack will stop future subscription charges. This won’t refund the last payment or shorten any remaining paid access. The customer can choose another plan when that period ends.", label: "Stop renewal", danger: true, run: async () => {
          await stop({ businessId: account.id, subscriptionId, expectedUpdatedAt: account.updatedAt });
          return "Paystack confirmed renewal is off.";
        } })}>Stop automatic renewal</button>}
      </div>
      {account.renews && !account.canStopRenewal && <p className={styles.help}>The last payment is recorded, but Paystack hasn’t linked all renewal details yet. Check the payment before assuming renewal has stopped.</p>}
      <BillingOperation operation={operation} verify={verify} />
    </BillingPanel>
    <BillingPanel title="Help this business keep access" description="Extensions and complimentary access don’t create a charge. Leave a short reason for your team." icon={HeartHandshake}>
      <div className={styles.actions}>
        {account.canExtendTrial && <button className={styles.secondary} type="button" aria-pressed={change === "extend_trial"} onClick={() => setChange("extend_trial")}>Extend free trial</button>}
        {account.renews && account.graceEndsAt && ["past_due", "expired"].includes(account.status) && <button className={styles.secondary} type="button" aria-pressed={change === "extend_grace"} onClick={() => setChange("extend_grace")}>Give more time to pay</button>}
        {account.canGrantAccess && <button className={styles.secondary} type="button" aria-pressed={change === "grant"} onClick={() => setChange("grant")}>{account.complimentary ? "Extend complimentary access" : "Grant complimentary access"}</button>}
        {account.complimentary && !account.pendingReference && <button className={styles.danger} type="button" aria-pressed={change === "remove_grant"} onClick={() => setChange("remove_grant")}>End complimentary access</button>}
      </div>
      {change ? <AccessForm key={change} account={account} change={change} close={() => setChange(null)} /> : account.pendingReference ? <p className={styles.help}>Check the open payment before changing this business’s access.</p> : !account.canExtendTrial && !account.canGrantAccess && !account.graceEndsAt ? <p className={styles.help}>No access changes are needed for this business right now.</p> : null}
    </BillingPanel>
  </>;
}

function AccessForm({ account, change, close }: { account: Account; change: Change; close: () => void }) {
  const save = useMutation(api.billingAccounts.changeAccess);
  const operation = useBillingOperation();
  const [saved, setSaved] = useState(false);
  const [plan, setPlan] = useState<BillingPlan>(account.complimentary?.plan ?? "growth");
  const heading = change === "extend_trial" ? "Extend free trial" : change === "extend_grace" ? "Give more time to pay" : change === "remove_grant" ? "End complimentary access" : account.complimentary ? "Extend complimentary access" : "Grant complimentary access";
  return <div className={styles.subcard}>
    <div className={styles.row}><h3>{heading}</h3><span className={styles.flag} data-warning={change === "remove_grant"}><ShieldCheck size={13} aria-hidden="true" /> No charge created</span></div>
    {!saved && <form className={styles.form} onSubmit={(event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const days = change === "remove_grant" ? undefined : Number(data.get("days"));
      const reason = String(data.get("reason"));
      operation.confirm({ title: `${heading} for ${account.name}?`, description: days === undefined ? "The business returns to whatever access it has without the complimentary period. No charge is created." : `${days} day${days === 1 ? "" : "s"} will be added${change === "grant" ? ` on ${BILLING_PLANS[plan].name}` : ""}. No payment or automatic renewal is created.`, label: "Confirm access change", danger: change === "remove_grant", run: async () => {
        await save({ businessId: account.id, expectedUpdatedAt: account.updatedAt, reason, days, change, plan: change === "grant" ? plan : undefined });
        setSaved(true);
        return "Business access updated.";
      } });
    }}>
      <div className={styles.grid}>
        {change !== "remove_grant" && <label className={styles.field}>Days to add<input type="number" name="days" defaultValue={7} min={1} max={change === "extend_grace" ? 30 : 90} required /></label>}
        {change === "grant" && !account.complimentary && <label className={styles.field}>Complimentary plan<select value={plan} onChange={(event) => setPlan(event.target.value as BillingPlan)}>{BILLING_PLAN_KEYS.map((key) => <option value={key} key={key}>{BILLING_PLANS[key].name}</option>)}</select></label>}
      </div>
      <label className={styles.field}>Reason for this change<textarea name="reason" required minLength={3} maxLength={240} rows={2} placeholder="e.g. Extend while we resolve their support request" /></label>
      <div className={styles.actions}><button className={styles.primary} disabled={operation.busy}>Review change</button><button className={styles.secondary} type="button" disabled={operation.busy} onClick={close}>Close</button></div>
    </form>}
    <BillingOperation operation={operation} />
    {saved && <div><button type="button" className={styles.secondary} onClick={close}>Done</button></div>}
  </div>;
}
