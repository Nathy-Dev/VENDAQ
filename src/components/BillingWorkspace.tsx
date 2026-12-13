"use client";

import Link from "next/link";
import { useAction, useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { Check, CreditCard } from "lucide-react";
import { api } from "../../convex/_generated/api";
import { BILLING_PLAN_KEYS, BILLING_PLANS, type BillingInterval, type BillingPlan, type CheckoutPricing } from "../../convex/lib/billingCatalog";
import { nairaFromKobo, planDescriptions, planFeatures } from "@/lib/plan-presentation";
import { convexErrorCode } from "@/lib/convex-errors";
import { billingSupportHref } from "@/lib/workspace-ui";
import { PageHeader, Panel, Pill, Segmented, Stat, StatGrid, buttonClass } from "./dashboard-ui";
import { ConfirmDialog, Notice, type Feedback } from "./WorkspaceFeedback";
import styles from "./BillingWorkspace.module.css";

const statuses: Record<string, string> = {
  trialing: "Free trial", active: "Active", past_due: "Payment overdue", cancel_at_period_end: "Renewal cancelled", cancelled: "Cancelled", expired: "Expired", inactive: "Not subscribed", complimentary: "Complimentary access",
};

const couponMessages: Record<string, string> = {
  COUPON_NOT_AVAILABLE: "This coupon doesn’t apply to this plan and billing period, or it’s no longer available.",
  COUPON_LIMIT_REACHED: "All uses of this coupon are taken or held by open checkouts.",
  COUPON_ALREADY_USED: "Your business has already used this coupon.",
  CHECKOUT_IN_PROGRESS: "An earlier checkout is still open. Check its payment status first.",
  BILLING_UNAVAILABLE: "This billing option isn’t available online right now.",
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
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const reviewTrigger = useRef<HTMLButtonElement>(null);
  const [interval, setInterval] = useState<BillingInterval>("monthly");
  const [selectedPlan, setSelectedPlan] = useState<BillingPlan | null>(null);
  const [couponInput, setCouponInput] = useState("");
  const [couponCode, setCouponCode] = useState("");
  const [busy, setBusy] = useState<"checkout" | "cancel" | "verify" | null>(null);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [checkoutFeedback, setCheckoutFeedback] = useState<Feedback>(null);
  const [acceptedPricing, setAcceptedPricing] = useState<string | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const couponPreview = useQuery(api.billing.previewCheckout, selectedPlan && couponCode ? { plan: selectedPlan, billingInterval: interval, couponCode } : "skip");

  useEffect(() => {
    const timer = window.setInterval(() => setBillingNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (selectedPlan) reviewHeading.current?.focus();
  }, [selectedPlan]);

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

  function review(plan: BillingPlan | null, returnFocus = false) {
    setSelectedPlan(plan); setCouponInput(""); setCouponCode(""); setAcceptedPricing(null); setCheckoutFeedback(null);
    if (returnFocus) reviewTrigger.current?.focus();
  }

  async function checkout(plan: BillingPlan, pricing: CheckoutPricing, approval: string) {
    if (acceptedPricing !== approval || operation.current) return;
    operation.current = true;
    setBusy("checkout"); setFeedback(null); setCheckoutFeedback(null);
    try {
      await acceptLegal({ documents: ["billing"], method: "checkout_gate" });
      const result = await createCheckout({ plan, billingInterval: interval, couponCode: couponCode || undefined, expectedPricing: pricing });
      window.location.assign(result.authorizationUrl);
    } catch (error) {
      const code = convexErrorCode(error);
      setAcceptedPricing(null);
      setCheckoutFeedback({ error: true, text: code === "BILLING_REVIEW_PRICE" ? "The price changed. Review the updated amount and renewal terms before paying." : (code && couponMessages[code]) || (code === "PLAN_CHANGE_REQUIRES_SUPPORT" ? "Finish your current paid period before buying another plan, or ask billing support." : code === "BILLING_EMAIL_REQUIRED" ? "Sign in with a valid billing email or contact support." : code === "BILLING_PLAN_MISMATCH" || code === "BILLING_TIMEOUT_NOT_CONFIGURED" ? "This billing option is unavailable. Please contact support or try later." : "We couldn’t open Paystack checkout. If a payment appears below, check its status before paying again.") });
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
  const priceHint = overview.amountKobo > 0 && overview.billingInterval && overview.status !== "complimentary" ? `${nairaFromKobo(overview.amountKobo)}${overview.prepaid ? " paid · no automatic renewal" : ` / ${overview.billingInterval === "monthly" ? "month" : "year"}`}` : undefined;
  const pending = overview.checkout;
  const paymentReference = pending?.reference ?? reference;
  const canStartCheckout = !overview.requiresPlanChangeSupport && !paymentReference;
  const selectedPrice = selectedPlan ? overview.catalog.plans[selectedPlan].prices[interval] : null;
  const hasCoupon = Boolean(couponCode);
  const pricing = hasCoupon ? couponPreview && "pricing" in couponPreview ? couponPreview.pricing : null : selectedPrice ? { listAmountKobo: selectedPrice.amountKobo, amountKobo: selectedPrice.amountKobo, renewalAmountKobo: selectedPrice.amountKobo } : null;
  const changedCouponInput = couponInput.trim().toUpperCase() !== couponCode;
  const approval = pricing && !changedCouponInput && (selectedPrice?.available || hasCoupon) ? `${selectedPlan}:${interval}:${couponCode}:${pricing.listAmountKobo}:${pricing.amountKobo}:${pricing.renewalAmountKobo}` : null;
  const billingAccepted = approval !== null && acceptedPricing === approval;
  const showReview = canStartCheckout && selectedPrice?.enabled && overview.catalog.policy.checkoutEnabled;
  const periodLabel = interval === "annual" ? "year" : "month";

  return <div className={styles.page}>
    <PageHeader eyebrow="Workspace" title="Billing" description="Manage your subscription, usage, and renewal. Paystack processes all charges in Nigerian naira." actions={<Link href={billingSupportHref} className={buttonClass.secondary}>Billing help</Link>} />
    <Notice feedback={feedback} />
    {!showReview && <Notice feedback={checkoutFeedback} />}
    {overview.readOnly && <div className={styles.warning}><div><strong>Your workspace is read-only.</strong><p>Your existing records remain available. A paid plan restores access to sales actions. If automation was paused, review your settings before turning it on.</p></div></div>}
    <StatGrid>
      <Stat label="Current plan" value={currentLabel} hint={priceHint ? `${statuses[overview.status] ?? overview.status} · ${priceHint}` : overview.readOnly ? "Read-only" : statuses[overview.status]} icon={CreditCard} tone={overview.readOnly ? "warning" : "positive"} />
      <Stat label="AI-assisted customer chats" value={`${overview.assistedConversationsUsed} / ${overview.assistedConversationLimit}`} hint={overview.plan === "trial" ? "Across the whole trial" : `Usage resets ${date(overview.usagePeriodEnd)}`} />
      <Stat label={overview.status === "past_due" ? "Time to pay ends" : overview.status === "trialing" ? "Trial ends" : overview.status === "complimentary" ? "Complimentary access ends" : overview.cancelAtPeriodEnd || overview.prepaid ? "Paid access ends" : "Billing period ends"} value={date(periodEnd)} />
      <Stat label="AI assistance" value={overview.readOnly ? "Paused" : overview.canUsePaidFeatures ? "Available" : "Allowance used"} hint={overview.automation && !overview.readOnly ? "Automation requires an authorized connection" : undefined} />
    </StatGrid>

    {paymentReference && <Panel title={pending?.state === "initializing" ? "Preparing your checkout" : "Review your payment"} description={pending ? `${BILLING_PLANS[pending.plan].name} · ${nairaFromKobo(pending.amountKobo)} · ${pending.prepaid ? "One-time payment" : pending.billingInterval === "monthly" ? "Monthly subscription" : "Annual subscription"}. Check this payment before starting another.` : "Checking an existing reference will not charge you."}>
      <div className={styles.paymentActions}>
        {pending?.authorizationUrl && pending.expiresAt > billingNow && !busy && <a className={buttonClass.primary} href={pending.authorizationUrl}>Resume Paystack checkout</a>}
        <button type="button" className={buttonClass.secondary} disabled={busy !== null || pending?.state === "initializing"} onClick={() => void checkPayment(paymentReference)}>{busy === "verify" ? "Checking payment…" : "Check payment status"}</button>
        <Link href={billingSupportHref} className={buttonClass.secondary}>Get billing help</Link>
      </div>
    </Panel>}

    {overview.requiresPlanChangeSupport ? <Panel title="Need a different plan?" description="You can choose another plan after your current paid access ends. Billing support can help you avoid overlapping payments." action={<Link href={billingSupportHref} className={buttonClass.secondary}>Get help changing plans</Link>}><p>{overview.prepaid ? "Your prepaid period won’t renew automatically." : "If you don’t want your current subscription to renew, cancel renewal below."}</p></Panel> : !overview.catalog.policy.checkoutEnabled ? <Notice feedback={{ text: "New online payments are paused. You can still manage your current subscription or contact billing support." }} /> : !overview.checkoutOptions.length && <Notice feedback={{ text: "Standard online checkout isn’t available right now. If you were given a coupon, select its plan and check the code." }} />}

    <div className={styles.controls}><Segmented value={interval} onChange={(value) => { if (!busy) { setInterval(value); review(null); } }} label="Billing interval" options={[{ value: "monthly", label: "Monthly" }, { value: "annual", label: "Annual" }]} /></div>
    <div className={styles.planGrid}>
      {BILLING_PLAN_KEYS.map((planKey) => {
        const plan = BILLING_PLANS[planKey];
        const { benefits, prices } = overview.catalog.plans[planKey];
        const price = prices[interval];
        return <Panel key={planKey} className={planKey === "growth" ? styles.featured : undefined} title={plan.name} description={planDescriptions[planKey]} action={overview.plan === planKey && !overview.readOnly ? <Pill tone="positive">Current plan</Pill> : undefined}>
          <div className={styles.price}>{price.enabled ? <>{nairaFromKobo(price.amountKobo)}<span>/{periodLabel}</span></> : planKey === "scale" ? "Talk to us" : "Not offered"}</div>
          <ul className={styles.features}><li><Check size={15} aria-hidden="true" />{benefits.assistedConversationLimit.toLocaleString("en-NG")} AI-assisted customer chats per month</li>{planFeatures(benefits).map((feature) => <li key={feature}><Check size={15} aria-hidden="true" />{feature}</li>)}</ul>
          {canStartCheckout && price.enabled && overview.catalog.policy.checkoutEnabled ? <button type="button" className={selectedPlan === planKey ? buttonClass.secondary : buttonClass.primary} aria-expanded={selectedPlan === planKey} onClick={(event) => { reviewTrigger.current = event.currentTarget; review(selectedPlan === planKey ? null : planKey); }} disabled={busy !== null}>{`Review ${plan.name}`}</button> : !price.enabled && planKey === "scale" ? <a href={`mailto:${overview.catalog.policy.contactEmail}`} className={buttonClass.secondary}>Ask about Scale</a> : null}
        </Panel>;
      })}
    </div>
    {showReview && selectedPlan && <Panel title={`Review ${BILLING_PLANS[selectedPlan].name} · ${interval === "annual" ? "Annual" : "Monthly"}`} titleRef={reviewHeading} description="Check what you’ll pay now and whether your plan renews before you go to Paystack." action={<button type="button" className={buttonClass.secondary} disabled={busy !== null} onClick={() => review(null, true)}>Back to plans</button>}>
      <div className={styles.checkoutDisclosure}>
        <Notice feedback={checkoutFeedback} />
        <form className={styles.couponForm} onSubmit={(event) => { event.preventDefault(); setCouponCode(couponInput.trim().toUpperCase()); setAcceptedPricing(null); setCheckoutFeedback(null); }}>
          <label className={styles.couponLabel}>Coupon code (optional)<input type="text" value={couponInput} maxLength={32} autoComplete="off" spellCheck={false} onChange={(event) => { setCouponInput(event.target.value); setAcceptedPricing(null); }} disabled={busy !== null} /></label>
          <button type="submit" className={buttonClass.secondary} disabled={!couponInput.trim() || !changedCouponInput || busy !== null}>Apply coupon</button>
          {(hasCoupon || couponInput) && <button type="button" className={buttonClass.secondary} disabled={busy !== null} onClick={() => { setCouponCode(""); setCouponInput(""); setAcceptedPricing(null); setCheckoutFeedback(null); }}>Remove coupon</button>}
        </form>
        {hasCoupon && couponPreview === undefined && <p role="status">Checking coupon…</p>}
        {couponPreview && "code" in couponPreview && <Notice feedback={{ error: true, text: couponMessages[couponPreview.code] ?? "We couldn’t apply this coupon. Remove it to continue at the regular price." }} />}
        {pricing && !changedCouponInput && <div aria-live="polite" className={styles.checkoutTotals}>
          <div><span>Due today</span><strong>{nairaFromKobo(pricing.amountKobo)}</strong></div>
          {pricing.listAmountKobo > pricing.amountKobo && <div><span>Coupon savings</span><strong>{nairaFromKobo(pricing.listAmountKobo - pricing.amountKobo)}</strong></div>}
          <div><span>Automatic renewal</span><strong>{pricing.renewalAmountKobo === null ? `No · one prepaid ${periodLabel}` : `${nairaFromKobo(pricing.renewalAmountKobo)} every ${periodLabel} until cancelled`}</strong></div>
        </div>}
        {!selectedPrice?.available && !hasCoupon && <p>Use an eligible coupon or contact billing support. The regular price can’t be paid online right now.</p>}
        <label><input type="checkbox" checked={billingAccepted} disabled={busy !== null || approval === null} onChange={(event) => setAcceptedPricing(event.target.checked ? approval : null)} /><span>I accept the <Link href="/legal/billing" target="_blank" rel="noopener">Billing and Refund Terms (opens in a new tab)</Link> and the payment shown above.</span></label>
        <div className={styles.paymentActions}><button type="button" className={buttonClass.primary} disabled={busy !== null || !billingAccepted} onClick={() => { if (pricing && approval !== null) void checkout(selectedPlan, pricing, approval); }}>{busy === "checkout" ? "Opening secure checkout…" : "Continue to Paystack"}</button></div>
      </div>
    </Panel>}

    {overview.renewalSyncPending && <Panel title="Renewal details aren’t ready" description="Your payment is recorded, but we haven’t confirmed the subscription details needed to cancel online." action={<Link href={billingSupportHref} className={buttonClass.secondary}>Get billing help</Link>}><p>If you want to stop your next renewal, contact billing support. Renewal has not been cancelled.</p></Panel>}
    {overview.canCancel && <section className={styles.manage}><div><strong>Cancel renewal</strong><p>This stops future charges. Any remaining paid access lasts through {date(overview.currentPeriodEnd)}.</p></div><button type="button" className={buttonClass.danger} onClick={() => setConfirmCancel(true)} disabled={busy !== null}>Cancel renewal</button></section>}
    <ConfirmDialog open={confirmCancel} onClose={() => setConfirmCancel(false)} onConfirm={() => void cancel()} title="Cancel your renewal?" description="This stops future subscription charges. Your current paid access is not refunded and lasts until the end of the paid period." confirmLabel="Confirm cancellation" busy={busy === "cancel"} />
    <PaymentHistory timezone={timezone} />
    <p className={styles.finePrint}><Link href="/legal/billing">Billing and Refund Terms</Link> · <Link href={billingSupportHref}>Contact billing support</Link> · <a href={`mailto:${overview.catalog.policy.contactEmail}`}>Email billing</a></p>
  </div>;
}

function PaymentHistory({ timezone }: { timezone: string }) {
  const { results, status, loadMore } = usePaginatedQuery(api.billingMoney.payments, {}, { initialNumItems: 10 });
  const date = new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeZone: timezone });
  return <Panel title="Payment history" description="Confirmed charges, refunds, and payment references for this business.">
    {status === "LoadingFirstPage" ? <p role="status">Loading payments…</p> : !results.length ? <p>No payments yet.</p> : <ul className={styles.history}>
      {results.map((payment) => <li key={payment.id}>
        <div><strong>{nairaFromKobo(payment.amountKobo)} · {payment.status === "failed" ? "Failed" : payment.refundedKobo >= payment.amountKobo ? "Refunded" : "Paid"}</strong><small>{date.format(payment.paidAt)}{payment.couponCode ? ` · Coupon ${payment.couponCode}` : ""}{payment.refundedKobo > 0 && payment.refundedKobo < payment.amountKobo ? ` · ${nairaFromKobo(payment.refundedKobo)} refunded` : ""}{payment.inFlight ? " · Refund being checked" : ""}</small></div>
        <small>Reference: {payment.reference}</small>
      </li>)}
    </ul>}
    {(status === "CanLoadMore" || status === "LoadingMore") && <button type="button" className={buttonClass.secondary} disabled={status === "LoadingMore"} onClick={() => loadMore(10)}>{status === "LoadingMore" ? "Loading…" : "Show more payments"}</button>}
  </Panel>;
}

function clearReference(reference: string) {
  const url = new URL(window.location.href);
  if ((url.searchParams.get("reference") ?? url.searchParams.get("trxref")) !== reference) return;
  url.searchParams.delete("reference");
  url.searchParams.delete("trxref");
  window.history.replaceState(null, "", url);
}
