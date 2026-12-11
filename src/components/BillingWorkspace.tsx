"use client";

import Link from "next/link";
import { useAction, useMutation, useQuery } from "convex/react";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { Check, CreditCard } from "lucide-react";
import { api } from "../../convex/_generated/api";
import { amountFor, BILLING_PLANS, PURCHASABLE_PLANS, type BillingInterval, type PurchasablePlan } from "../../convex/lib/billingCatalog";
import { nairaFromKobo, planDescriptions, planFeatures } from "@/lib/plan-presentation";
import { convexErrorCode } from "@/lib/convex-errors";
import { billingSupportHref } from "@/lib/workspace-ui";
import { PageHeader, Panel, Pill, Segmented, Stat, StatGrid, buttonClass } from "./dashboard-ui";
import { ConfirmDialog, Notice, type Feedback } from "./WorkspaceFeedback";
import styles from "./BillingWorkspace.module.css";

const statuses: Record<string, string> = {
  trialing: "Free trial", active: "Active", past_due: "Payment overdue", cancel_at_period_end: "Renewal cancelled", cancelled: "Cancelled", expired: "Expired", inactive: "Not subscribed",
};

export default function BillingWorkspace({ timezone }: { timezone: string }) {
  const [billingNow, setBillingNow] = useState(() => Date.now());
  const overview = useQuery(api.billing.overview, { now: billingNow });
  const createCheckout = useAction(api.billing.createCheckout);
  const acceptLegal = useMutation(api.compliance.acceptLegal);
  const verifyCheckout = useAction(api.billing.verifyCheckout);
  const cancelSubscription = useAction(api.billing.cancelSubscription);
  const searchParams = useSearchParams();
  const reference = searchParams.get("reference") ?? searchParams.get("trxref");
  const checkedReference = useRef<string | null>(null);
  const operation = useRef(false);
  const [interval, setInterval] = useState<BillingInterval>("monthly");
  const [busy, setBusy] = useState<PurchasablePlan | "cancel" | "verify" | null>(null);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [billingAccepted, setBillingAccepted] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);

  useEffect(() => {
    const timer = window.setInterval(() => setBillingNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const checkPayment = useCallback(async (paymentReference: string) => {
    if (operation.current) return;
    operation.current = true;
    setBusy("verify"); setFeedback(null);
    try {
      const result = await verifyCheckout({ reference: paymentReference });
      if (result.state === "confirmed") {
        setFeedback({ text: "Payment confirmed. Your billing details are updated below." });
        clearReference(paymentReference);
      } else if (result.state === "closed") {
        setFeedback({ text: "This checkout can no longer be used. If you see a charge, contact billing support before paying again." });
        clearReference(paymentReference);
      } else {
        setFeedback({ text: "Paystack hasn’t confirmed this payment yet. Check again shortly. Checking does not charge you." });
      }
    } catch (error) {
      const code = convexErrorCode(error);
      if (code === "INVALID_REFERENCE" || code === "CHECKOUT_NOT_FOUND") {
        setFeedback({ text: "This payment reference isn’t linked to your workspace. Check that you’re signed into the right account, or contact support if you were charged.", error: true });
        clearReference(paymentReference);
      } else setFeedback({ text: "We couldn’t confirm the payment. Check again or contact support if Paystack shows a charge. Don’t pay again while it’s being reviewed.", error: true });
    } finally { operation.current = false; setBusy(null); }
  }, [verifyCheckout]);

  const ready = Boolean(overview);
  useEffect(() => {
    if (!reference || !ready || busy || checkedReference.current === reference || operation.current) return;
    checkedReference.current = reference;
    void checkPayment(reference);
  }, [reference, ready, busy, checkPayment]);

  async function checkout(plan: PurchasablePlan) {
    if (!billingAccepted || operation.current) return;
    operation.current = true;
    setBusy(plan); setFeedback(null);
    try {
      await acceptLegal({ documents: ["billing"], method: "checkout_gate" });
      const result = await createCheckout({ plan, billingInterval: interval });
      window.location.assign(result.authorizationUrl);
    } catch (error) {
      const code = convexErrorCode(error);
      setFeedback({ error: true, text: code === "CHECKOUT_IN_PROGRESS" ? "An earlier checkout is still open. Check it below or contact billing support if you don’t see it." : code === "PLAN_CHANGE_REQUIRES_SUPPORT" ? "Contact support to change your current plan without starting a second subscription." : code === "BILLING_EMAIL_REQUIRED" ? "Sign in with a valid billing email or contact support." : code === "BILLING_PLAN_MISMATCH" || code === "BILLING_TIMEOUT_NOT_CONFIGURED" ? "This billing option is unavailable. Please contact support or try later." : "We couldn’t open Paystack checkout. If a payment appears below, check its status before paying again." });
      operation.current = false;
      setBusy(null);
    }
  }

  async function cancel() {
    if (operation.current) return;
    operation.current = true;
    setBusy("cancel"); setFeedback(null);
    try { await cancelSubscription({}); setFeedback({ text: "Renewal cancelled. Any remaining paid access lasts through the current period." }); }
    catch { setFeedback({ text: "We couldn’t confirm cancellation. Please contact support before your next renewal date.", error: true }); }
    finally { operation.current = false; setConfirmCancel(false); setBusy(null); }
  }

  if (overview === undefined) return <p className={styles.loading} role="status">Loading billing…</p>;
  if (!overview) return <Panel title="Billing isn’t available" description="Create a business workspace before choosing a plan." action={<Link className={buttonClass.primary} href="/onboarding">Set up workspace</Link>}><p>No payment has been started.</p></Panel>;

  const date = (value: number | null) => value ? new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeZone: timezone }).format(value) : "—";
  const currentLabel = overview.plan === "trial" ? "Growth trial" : overview.status === "trialing" && overview.readOnly || overview.plan === "none" ? "No active plan" : overview.plan[0].toUpperCase() + overview.plan.slice(1);
  const periodEnd = overview.status === "past_due" ? overview.graceEndsAt : overview.status === "trialing" ? overview.trialEndsAt : overview.currentPeriodEnd;
  const priceHint = overview.amountKobo > 0 && overview.billingInterval ? `${nairaFromKobo(overview.amountKobo)} / ${overview.billingInterval === "monthly" ? "month" : "year"}` : undefined;
  const pending = overview.checkout;
  const paymentReference = pending?.reference ?? reference;
  const canStartCheckout = !overview.requiresPlanChangeSupport && !paymentReference && overview.checkoutOptions.length > 0;

  return <div className={styles.page}>
    <PageHeader eyebrow="Workspace" title="Billing" description="Manage your subscription, usage, and renewal. Paystack processes all charges in Nigerian naira." actions={<Link href={billingSupportHref} className={buttonClass.secondary}>Billing help</Link>} />
    <Notice feedback={feedback} />
    {overview.readOnly && <div className={styles.warning}><div><strong>Your workspace is read-only.</strong><p>Your existing records remain available. A paid plan restores access to sales actions. If automation was paused, review your settings before turning it on.</p></div></div>}
    <StatGrid>
      <Stat label="Current plan" value={currentLabel} hint={priceHint ? `${statuses[overview.status] ?? overview.status} · ${priceHint}` : overview.readOnly ? "Read-only" : statuses[overview.status]} icon={CreditCard} tone={overview.readOnly ? "warning" : "positive"} />
      <Stat label="AI-assisted customer chats" value={`${overview.assistedConversationsUsed} / ${overview.assistedConversationLimit}`} hint={overview.plan === "trial" ? "Across the whole trial" : `Usage resets ${date(overview.usagePeriodEnd)}`} />
      <Stat label={overview.status === "past_due" ? "Grace period ends" : overview.status === "trialing" ? "Trial ends" : overview.cancelAtPeriodEnd ? "Paid access ends" : "Billing period ends"} value={date(periodEnd)} />
      <Stat label="AI assistance" value={overview.readOnly ? "Paused" : overview.canUsePaidFeatures ? "Available" : "Allowance used"} hint={overview.automation && !overview.readOnly ? "Automation requires an authorized connection" : undefined} />
    </StatGrid>

    {paymentReference && <Panel title={pending?.state === "initializing" ? "Preparing your checkout" : "Review your payment"} description={pending ? `${BILLING_PLANS[pending.plan].name} · ${pending.billingInterval === "monthly" ? "Monthly" : "Annual"}. Check the existing payment before starting another.` : "Checking an existing reference will not charge you."}>
      <div className={styles.paymentActions}>
        {pending?.authorizationUrl && pending.expiresAt > billingNow && !busy && <a className={buttonClass.primary} href={pending.authorizationUrl}>Resume Paystack checkout</a>}
        <button type="button" className={buttonClass.secondary} disabled={busy !== null || pending?.state === "initializing"} onClick={() => void checkPayment(paymentReference)}>{busy === "verify" ? "Checking payment…" : "Check payment status"}</button>
        <Link href={billingSupportHref} className={buttonClass.secondary}>Get billing help</Link>
      </div>
    </Panel>}

    {overview.requiresPlanChangeSupport ? <Panel title="Need a different plan?" description="Support can help you change plans without overlapping subscriptions." action={<Link href={billingSupportHref} className={buttonClass.secondary}>Get help changing plans</Link>}><p>Keep your current plan until your change is confirmed.</p></Panel> : !overview.checkoutOptions.length && <Notice feedback={{ text: "Online checkout is temporarily unavailable. You can still view your billing details or contact support." }} />}

    <div className={styles.controls}><Segmented value={interval} onChange={setInterval} label="Billing interval" options={[{ value: "monthly", label: "Monthly" }, { value: "annual", label: "Annual (save two months)" }]} /></div>
    {canStartCheckout && <section className={styles.checkoutDisclosure} aria-label="Before checkout">
      <strong>Before checkout</strong>
      <p>Paystack charges your card monthly or yearly upfront and renews automatically until cancelled. Usage resets monthly. There are no automatic overage charges.</p>
      <label><input type="checkbox" checked={billingAccepted} disabled={busy !== null} onChange={(event) => setBillingAccepted(event.target.checked)} /><span>I accept the <Link href="/legal/billing" target="_blank" rel="noopener">Billing and Refund Terms (opens in a new tab)</Link>, including renewal and cancellation.</span></label>
    </section>}
    <div className={styles.planGrid}>
      {PURCHASABLE_PLANS.map((planKey) => {
        const plan = BILLING_PLANS[planKey];
        const available = overview.checkoutOptions.some((option) => option.plan === planKey && option.billingInterval === interval);
        return <Panel key={planKey} className={planKey === "growth" ? styles.featured : undefined} title={plan.name} description={planDescriptions[planKey]} action={overview.plan === planKey && !overview.readOnly ? <Pill tone="positive">Current plan</Pill> : undefined}>
          <div className={styles.price}>{nairaFromKobo(amountFor(planKey, interval))}<span>/{interval === "annual" ? "year" : "month"}</span></div>
          <ul className={styles.features}><li><Check size={15} aria-hidden="true" />{plan.assistedConversationLimit.toLocaleString("en-NG")} AI-assisted customer chats per month</li>{planFeatures(planKey).map((feature) => <li key={feature}><Check size={15} aria-hidden="true" />{feature}</li>)}</ul>
          {canStartCheckout && (available ? <button type="button" className={buttonClass.primary} onClick={() => void checkout(planKey)} disabled={busy !== null || !billingAccepted}>{busy === planKey ? "Opening secure checkout…" : `Choose ${plan.name}`}</button> : <p className={styles.finePrint}>This billing option is unavailable online.</p>)}
        </Panel>;
      })}
    </div>

    {overview.renewalSyncPending && <Panel title="Renewal details aren’t ready" description="Your payment is recorded, but we haven’t confirmed the subscription details needed to cancel online." action={<Link href={billingSupportHref} className={buttonClass.secondary}>Get billing help</Link>}><p>If you want to stop your next renewal, contact billing support. Renewal has not been cancelled.</p></Panel>}
    {overview.canCancel && <section className={styles.manage}><div><strong>Cancel renewal</strong><p>This stops future charges. Any remaining paid access lasts through {date(overview.currentPeriodEnd)}.</p></div><button type="button" className={buttonClass.danger} onClick={() => setConfirmCancel(true)} disabled={busy !== null}>Cancel renewal</button></section>}
    <ConfirmDialog open={confirmCancel} onClose={() => setConfirmCancel(false)} onConfirm={() => void cancel()} title="Cancel your renewal?" description="This stops future subscription charges. Your current paid access is not refunded and lasts until the end of the paid period." confirmLabel="Confirm cancellation" busy={busy === "cancel"} />
    <p className={styles.finePrint}><Link href="/legal/billing">Billing and Refund Terms</Link> · <Link href={billingSupportHref}>Contact billing support</Link></p>
  </div>;
}

function clearReference(reference: string) {
  const url = new URL(window.location.href);
  if ((url.searchParams.get("reference") ?? url.searchParams.get("trxref")) !== reference) return;
  url.searchParams.delete("reference");
  url.searchParams.delete("trxref");
  window.history.replaceState(null, "", url);
}
