"use client";

import Link from "next/link";
import { useAction, useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  Building2, CalendarClock, Check, CircleAlert, CircleCheck, CircleX, Gauge,
  Info, LifeBuoy, LockKeyhole, ReceiptText, RotateCcw, Sparkles, Sprout, Ticket, Timer,
  TrendingUp, Wallet, X,
} from "lucide-react";
import { api } from "../../convex/_generated/api";
import { BILLING_PLAN_KEYS, BILLING_PLANS, type BillingInterval, type BillingPlan, type CheckoutPricing } from "../../convex/lib/billingCatalog";
import { billingChargeNote, nairaFromKobo } from "@/lib/plan-presentation";
import { convexErrorCode } from "@/lib/convex-errors";
import { billingSupportHref } from "@/lib/workspace-ui";
import { PageHeader, Panel, Pill, Segmented, buttonClass } from "./dashboard-ui";
import { ConfirmDialog, LoadingRows, Notice, type Feedback } from "./WorkspaceFeedback";
import { WorkspacePageSkeleton } from "./Skeleton";
import styles from "./BillingWorkspace.module.css";

const statuses: Record<string, string> = {
  trialing: "Free trial", active: "Active", past_due: "Payment overdue", cancel_at_period_end: "Renewal cancelled", cancelled: "Cancelled", expired: "Expired", inactive: "Not subscribed", complimentary: "Complimentary access",
};

const statusTones: Record<string, "positive" | "warning" | "danger" | "info" | "neutral"> = {
  trialing: "info", active: "positive", past_due: "warning", cancel_at_period_end: "warning", cancelled: "neutral", expired: "neutral", inactive: "neutral", complimentary: "positive",
};

const planIcons: Record<BillingPlan, typeof Sprout> = { starter: Sprout, growth: TrendingUp, scale: Building2 };

const couponMessages: Record<string, string> = {
  COUPON_NOT_AVAILABLE: "This coupon doesn’t apply to this plan and billing period, or it’s no longer available.",
  COUPON_LIMIT_REACHED: "All uses of this coupon are taken or held by open checkouts.",
  COUPON_ALREADY_USED: "Your business has already used this coupon.",
  CHECKOUT_IN_PROGRESS: "An earlier checkout is still open. Check its payment status first.",
  BILLING_UNAVAILABLE: "This billing option isn’t available online right now.",
};

const planChangeMessages: Record<string, string> = {
  PLAN_CHANGE_SAME_PLAN: "You’re already on this plan for that billing period. Choose another plan or billing period.",
  PLAN_CHANGE_UNAVAILABLE: "This change isn’t available for your current subscription. Your plan stays as it is.",
  BILLING_PROVIDER_SYNC_PENDING: "Paystack hasn’t confirmed your subscription details yet. Try again shortly. Nothing was changed.",
  BILLING_UNAVAILABLE: "This plan isn’t available online right now.",
  CHECKOUT_IN_PROGRESS: "An earlier checkout is still open. Check its payment status first.",
};

export default function BillingWorkspace({ timezone }: { timezone: string }) {
  const [billingNow, setBillingNow] = useState(() => Date.now());
  const overview = useQuery(api.billing.overview, { now: billingNow });
  const createCheckout = useAction(api.billing.createCheckout);
  const acceptLegal = useMutation(api.compliance.acceptLegal);
  const verifyCheckout = useAction(api.billing.verifyCheckout);
  const cancelSubscription = useAction(api.billing.cancelSubscription);
  const schedulePlanChange = useAction(api.billing.schedulePlanChange);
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
  const [busy, setBusy] = useState<"checkout" | "cancel" | "verify" | "schedule" | null>(null);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [checkoutFeedback, setCheckoutFeedback] = useState<Feedback>(null);
  const [acceptedPricing, setAcceptedPricing] = useState<string | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [confirmSchedule, setConfirmSchedule] = useState<{ plan: BillingPlan; billingInterval: BillingInterval } | null>(null);
  const couponPreview = useQuery(api.billing.previewCheckout, selectedPlan && couponCode ? { plan: selectedPlan, billingInterval: interval, couponCode } : "skip");
  const date = (value: number | null) => value ? new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeZone: timezone }).format(value) : "—";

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
    try {
      await cancelSubscription({});
      setFeedback({ text: overview?.scheduledChange ? "Renewal cancelled and your scheduled plan change was cleared. Any remaining paid access lasts through the current period." : "Renewal cancelled. Any remaining paid access lasts through the current period." });
    }
    catch { setFeedback({ text: "We couldn’t confirm cancellation. Please contact support before your next renewal date.", error: true }); }
    finally { operation.current = false; setConfirmCancel(false); setBusy(null); }
  }

  if (overview === undefined) return <div role="status" aria-label="Loading billing"><span className="sr-only">Loading billing</span><WorkspacePageSkeleton /></div>;
  if (!overview) return <Panel title="Billing isn’t available" description="Create a business workspace before choosing a plan." action={<Link className={buttonClass.primary} href="/onboarding">Set up workspace</Link>}><p>No payment has been started.</p></Panel>;

  const currentLabel = overview.plan === "trial" ? "Growth trial" : overview.status === "trialing" && overview.readOnly || overview.plan === "none" ? "No active plan" : overview.plan[0].toUpperCase() + overview.plan.slice(1);
  const currentPlanKey: BillingPlan | null = overview.plan !== "trial" && overview.plan !== "none" ? overview.plan : null;
  const CurrentPlanIcon = currentPlanKey ? planIcons[currentPlanKey] : Sparkles;
  const trialSetup = overview.status === "trialing" && overview.trialPendingActivation;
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
  const usagePercent = overview.assistedConversationLimit > 0 ? overview.assistedConversationsUsed / overview.assistedConversationLimit : 0;
  const usageWidth = Math.min(100, Math.max(0, Math.round(usagePercent * 100)));
  const nearAiLimit = !overview.readOnly && overview.aiAvailable && usagePercent >= 0.8;
  const usageFull = overview.assistedConversationsUsed >= overview.assistedConversationLimit && overview.assistedConversationLimit > 0;
  const scheduled = overview.scheduledChange;
  const scheduledPlan = scheduled ? overview.catalog.plans[scheduled.plan] : null;
  const scheduledPrice = scheduledPlan && scheduled ? scheduledPlan.prices[scheduled.billingInterval] : null;
  const scheduledPriceText = scheduled && scheduledPrice?.enabled ? `${nairaFromKobo(scheduledPrice.amountKobo)}/${scheduled.billingInterval === "monthly" ? "month" : "year"}` : "the price shown at checkout";
  const scheduleTargetPrice = confirmSchedule ? overview.catalog.plans[confirmSchedule.plan].prices[confirmSchedule.billingInterval] : null;
  const scheduleDescription = confirmSchedule ? `Your current plan stays active until ${date(overview.currentPeriodEnd)}. ${overview.prepaid ? "Your prepaid period won’t renew automatically." : overview.cancelAtPeriodEnd ? "Automatic renewal is already off." : "We’ll stop automatic renewal of your current plan."} After that date, choose ${BILLING_PLANS[confirmSchedule.plan].name}${scheduleTargetPrice?.enabled ? ` and pay ${nairaFromKobo(scheduleTargetPrice.amountKobo)}/${confirmSchedule.billingInterval === "monthly" ? "month" : "year"}` : ""} to continue. No charge happens today.` : "";
  const scheduledEndsAt = overview.currentPeriodEnd;
  const statusLabel = statuses[overview.status] ?? overview.status;
  const statusTone = overview.readOnly ? "warning" : statusTones[overview.status] ?? "neutral";
  const periodHeading = overview.status === "past_due" ? "Time to pay ends" : overview.status === "trialing" ? trialSetup ? "Trial setup deadline" : "Trial ends" : overview.status === "complimentary" ? "Complimentary access ends" : overview.cancelAtPeriodEnd || overview.prepaid ? "Paid access ends" : "Billing period ends";
  const aiStateLabel = overview.readOnly ? "Paused" : overview.aiAllowanceExhausted ? "Allowance used" : "Available";
  const aiStateHint = overview.readOnly ? "Reactivate a plan to restore AI features" : overview.aiAllowanceExhausted ? `Resets ${date(overview.usagePeriodEnd)}` : overview.automation ? "Automation is on where authorized" : "Manual seller actions stay available";
  const usageHint = trialSetup ? "Trial starts when WhatsApp connects or the first chat is assisted" : overview.plan === "trial" ? "Across the whole trial" : `Usage resets ${date(overview.usagePeriodEnd)}`;

  async function scheduleChange(plan: BillingPlan, billingInterval: BillingInterval) {
    if (operation.current) return;
    operation.current = true;
    setBusy("schedule"); setFeedback(null);
    try {
      await schedulePlanChange({ plan, billingInterval });
      setFeedback({ text: `Plan change scheduled. Your current access stays active until ${date(scheduledEndsAt)}. ${overview?.prepaid ? "Your prepaid period won’t renew automatically." : "Automatic renewal is off."} Choose ${BILLING_PLANS[plan].name} after that date to continue.` });
    } catch (error) {
      const code = convexErrorCode(error);
      setFeedback({ error: true, text: (code && planChangeMessages[code]) || "We couldn’t schedule the plan change. Check your current plan and try again." });
    } finally { operation.current = false; setConfirmSchedule(null); setBusy(null); }
  }

  const warnings = [
    overview.readOnly && {
      tone: "danger" as const,
      icon: LockKeyhole,
      title: "Your workspace is read-only.",
      body: <>Your existing records remain available. A paid plan restores access to sales actions and AI features. If automation was paused, review your settings before turning it on.</>,
    },
    trialSetup && {
      tone: "info" as const,
      icon: Timer,
      title: "Your free trial hasn’t started yet.",
      body: <>It begins when you <Link href="/onboarding/connect">connect WhatsApp</Link> or Pipelixr assists your first customer chat. Complete setup by {date(overview.trialEndsAt)} to keep your trial.</>,
    },
    nearAiLimit && {
      tone: usageFull ? "warning" as const : "info" as const,
      icon: Gauge,
      title: "You’re close to your AI allowance.",
      body: <>{overview.assistedConversationsUsed} of {overview.assistedConversationLimit} AI-assisted chats used this period. AI replies, automation, and analysis pause at the limit; manual replies, records, and settings stay available.</>,
    },
    overview.aiAllowanceExhausted && {
      tone: "warning" as const,
      icon: CircleAlert,
      title: "AI assistance is paused for this period.",
      body: <>You’ve used all {overview.assistedConversationLimit} AI-assisted chats. AI replies, automation, and analysis resume {date(overview.usagePeriodEnd)}. Your workspace stays available for manual replies, records, and settings.</>,
    },
  ].filter(Boolean) as { tone: "danger" | "warning" | "info"; icon: typeof Info; title: string; body: ReactNode }[];

  return <div className={styles.page}>
    <PageHeader eyebrow="Workspace" title="Billing" description="Manage your subscription, usage, and renewal. Paystack processes all charges in Nigerian naira." actions={<Link href={billingSupportHref} className={`${buttonClass.secondary} ${styles.headerHelp}`}><LifeBuoy size={15} aria-hidden="true" />Billing help</Link>} />

    {warnings.length > 0 && <div className={styles.alerts}>
      {warnings.map((warning) => {
        const Icon = warning.icon;
        return <div key={warning.title} className={styles.warning} data-tone={warning.tone} role="status">
          <span className={styles.warningIcon}><Icon size={17} aria-hidden="true" /></span>
          <div className={styles.warningText}><strong>{warning.title}</strong><p>{warning.body}</p></div>
        </div>;
      })}
    </div>}

    <Notice feedback={feedback} />

    <section className={styles.hero} aria-label="Current subscription">
      <div className={styles.heroTop}>
        <span className={styles.planMark} data-tone={overview.readOnly ? "warning" : "positive"}><CurrentPlanIcon size={22} aria-hidden="true" /></span>
        <div className={styles.heroIdentity}>
          <div className={styles.heroTitleRow}>
            <h2>{currentLabel}</h2>
            <Pill tone={statusTone} dot>{statusLabel}</Pill>
          </div>
          <p className={styles.heroPrice}>{priceHint ?? (overview.readOnly ? "Read-only workspace" : overview.status === "trialing" ? "Free trial · no card required" : "No recurring charge")}</p>
        </div>
        <div className={styles.heroAi} data-state={overview.readOnly || overview.aiAllowanceExhausted ? "off" : "on"}>
          <Sparkles size={15} aria-hidden="true" />
          <span>AI assistance</span>
          <strong>{aiStateLabel}</strong>
        </div>
      </div>

      <div className={styles.heroGrid}>
        <div className={styles.heroCell}>
          <span className={styles.heroLabel}>{periodHeading}</span>
          <strong className={styles.heroValue}>{date(periodEnd)}</strong>
          <small>{overview.cancelAtPeriodEnd || overview.prepaid ? "Access continues until this date." : overview.status === "past_due" ? "Pay before this date to keep automatic renewal." : overview.status === "trialing" ? "Your trial period." : "Next renewal or end date."}</small>
        </div>
        <div className={`${styles.heroCell} ${styles.usageCell}`}>
          <div className={styles.usageHead}>
            <span className={styles.heroLabel}>AI-assisted customer chats</span>
            <strong className={styles.usageCount}>{overview.assistedConversationsUsed.toLocaleString("en-NG")}<span> / {overview.assistedConversationLimit.toLocaleString("en-NG")}</span></strong>
          </div>
          <div className={styles.meter} role="progressbar" aria-label="AI-assisted customer chats used" aria-valuemin={0} aria-valuemax={overview.assistedConversationLimit} aria-valuenow={Math.min(overview.assistedConversationsUsed, overview.assistedConversationLimit)} aria-valuetext={`${overview.assistedConversationsUsed} of ${overview.assistedConversationLimit} AI-assisted chats used`} data-level={usageFull ? "full" : usagePercent >= 0.8 ? "high" : "normal"}>
            <span style={{ width: `${usageWidth}%` }} />
          </div>
          <small>{usageHint}</small>
        </div>
        <div className={styles.heroCell}>
          <span className={styles.heroLabel}>AI features</span>
          <strong className={styles.heroValue}>{aiStateLabel}</strong>
          <small>{aiStateHint}</small>
        </div>
      </div>
    </section>

    {paymentReference && <section className={styles.actionCard} aria-labelledby="pending-payment-title">
      <div className={styles.actionHead}>
        <span className={styles.actionIcon} data-tone="info"><Wallet size={18} aria-hidden="true" /></span>
        <div>
          <h2 id="pending-payment-title">{pending?.state === "initializing" ? "Preparing your checkout" : "Review your payment"}</h2>
          <p>{pending ? `${BILLING_PLANS[pending.plan].name} · ${nairaFromKobo(pending.amountKobo)} · ${pending.prepaid ? "One-time payment" : pending.billingInterval === "monthly" ? "Monthly subscription" : "Annual subscription"}. Check this payment before starting another.` : "Checking an existing reference will not charge you."}</p>
        </div>
      </div>
      <div className={styles.paymentActions}>
        {pending?.authorizationUrl && pending.expiresAt > billingNow && !busy && <a className={buttonClass.primary} href={pending.authorizationUrl}>Resume Paystack checkout</a>}
        <button type="button" className={buttonClass.secondary} disabled={busy !== null || pending?.state === "initializing"} onClick={() => void checkPayment(paymentReference)}>{busy === "verify" ? "Checking payment…" : "Check payment status"}</button>
        <Link href={billingSupportHref} className={buttonClass.secondary}>Get billing help</Link>
      </div>
    </section>}

    {scheduled && <section className={styles.actionCard} aria-labelledby="scheduled-plan-title">
      <div className={styles.actionHead}>
        <span className={styles.actionIcon} data-tone="info"><CalendarClock size={18} aria-hidden="true" /></span>
        <div>
          <h2 id="scheduled-plan-title">{overview.canSchedulePlanChange ? "Plan change scheduled" : "Your scheduled plan"}</h2>
          <p>{BILLING_PLANS[scheduled.plan].name} · {scheduled.billingInterval === "annual" ? "Annual" : "Monthly"} · {overview.canSchedulePlanChange ? `starts ${date(overview.currentPeriodEnd)}` : `ready since ${date(overview.currentPeriodEnd)}`}</p>
        </div>
        {!overview.canSchedulePlanChange && canStartCheckout && scheduledPrice?.enabled && overview.catalog.policy.checkoutEnabled
          ? <button type="button" className={buttonClass.primary} disabled={busy !== null} onClick={() => { setInterval(scheduled.billingInterval); review(scheduled.plan); }}>Continue with {BILLING_PLANS[scheduled.plan].name}</button>
          : !overview.canSchedulePlanChange ? <Link href={billingSupportHref} className={buttonClass.secondary}>Get billing help</Link> : undefined}
      </div>
      <p className={styles.actionBody}>{overview.canSchedulePlanChange ? <>Automatic renewal is off. No charge happens today or at period end. Your current access stays active until {date(overview.currentPeriodEnd)}. After that date, return here and choose {BILLING_PLANS[scheduled.plan].name} to pay {scheduledPriceText} and continue. You can pick a different plan below until then.</> : <>No payment was taken automatically. Choose {BILLING_PLANS[scheduled.plan].name} to continue; the price shown at checkout applies.</>}</p>
    </section>}

    {overview.requiresPlanChangeSupport && !overview.canSchedulePlanChange && <section className={styles.actionCard} aria-labelledby="plan-support-title">
      <div className={styles.actionHead}>
        <span className={styles.actionIcon} data-tone="neutral"><Info size={18} aria-hidden="true" /></span>
        <div>
          <h2 id="plan-support-title">Need a different plan?</h2>
          <p>You can choose another plan after your current paid access ends. Billing support can help you avoid overlapping payments.</p>
        </div>
        <Link href={billingSupportHref} className={buttonClass.secondary}>Get help changing plans</Link>
      </div>
      <p className={styles.actionBody}>{overview.prepaid ? "Your prepaid period won’t renew automatically." : "If you don’t want your current subscription to renew, cancel renewal below."}</p>
    </section>}

    <div className={styles.planNotices}>
      {overview.canSchedulePlanChange && !scheduled && overview.catalog.policy.checkoutEnabled && overview.checkoutOptions.length > 0 && <Notice feedback={{ text: `You can switch plans now for the end of your current paid period (${date(overview.currentPeriodEnd)}). We’ll stop automatic renewal and keep your access until then. No charge today.` }} />}
      {!overview.catalog.policy.checkoutEnabled && <Notice feedback={{ text: "New online payments are paused. You can still manage your current subscription or contact billing support." }} />}
      {!overview.requiresPlanChangeSupport && overview.catalog.policy.checkoutEnabled && !overview.checkoutOptions.length && <Notice feedback={{ text: "Standard online checkout isn’t available right now. If you were given a coupon, select its plan and check the code." }} />}
    </div>

    <section className={styles.plansSection} aria-labelledby="plans-title">
      <div className={styles.plansHead}>
        <div>
          <h2 id="plans-title">Choose a plan</h2>
          <p>Switch billing period or pick the plan that matches your conversations. Prices are in Nigerian naira.</p>
        </div>
        <div className={styles.controls}>
          <Segmented value={interval} onChange={(value) => { if (!busy) { setInterval(value); review(null); } }} label="Billing interval" options={[{ value: "monthly", label: "Monthly" }, { value: "annual", label: "Annual" }]} />
        </div>
      </div>
      <div className={styles.planGrid}>
        {BILLING_PLAN_KEYS.map((planKey) => {
          const plan = BILLING_PLANS[planKey];
          const { benefits, content, prices } = overview.catalog.plans[planKey];
          const price = prices[interval];
          const PlanIcon = planIcons[planKey];
          const isCurrent = overview.plan === planKey && !overview.readOnly;
          const scheduledThis = scheduled?.plan === planKey && scheduled.billingInterval === interval;
          const samePlanInterval = overview.plan === planKey && overview.billingInterval === interval;
          const canPickForLater = overview.canSchedulePlanChange && price.enabled && overview.catalog.policy.checkoutEnabled;
          const selected = selectedPlan === planKey;
          const pill = scheduledThis ? <Pill tone={overview.canSchedulePlanChange ? "info" : "positive"}>{overview.canSchedulePlanChange ? "Scheduled" : "Scheduled plan"}</Pill> : isCurrent ? <Pill tone="positive">Current plan</Pill> : undefined;
          let action: ReactNode = null;
          if (overview.canSchedulePlanChange) {
            if (scheduledThis) action = <button type="button" className={buttonClass.secondary} disabled>Switches at period end</button>;
            else if (canPickForLater) {
              if (samePlanInterval && overview.status === "active" && !scheduled) action = <p className={styles.planHint}>Your current plan. Choose another plan or billing period to schedule a change.</p>;
              else action = <button type="button" className={buttonClass.secondary} onClick={() => setConfirmSchedule({ plan: planKey, billingInterval: interval })} disabled={busy !== null}>{samePlanInterval ? "Keep this plan at period end" : "Choose at period end"}</button>;
            } else action = !price.enabled && planKey === "scale" ? <a href={`mailto:${overview.catalog.policy.contactEmail}`} className={buttonClass.secondary}>Ask about Scale</a> : <p className={styles.planHint}>Not offered online right now.</p>;
          } else if (canStartCheckout && price.enabled && overview.catalog.policy.checkoutEnabled) {
            action = <button type="button" className={selected ? buttonClass.secondary : buttonClass.primary} aria-expanded={selected} onClick={(event) => { reviewTrigger.current = event.currentTarget; review(selected ? null : planKey); }} disabled={busy !== null}>{`Review ${plan.name}`}</button>;
          } else if (!price.enabled && planKey === "scale") action = <a href={`mailto:${overview.catalog.policy.contactEmail}`} className={buttonClass.secondary}>Ask about Scale</a>;
          return <article key={planKey} className={styles.planCard} data-featured={planKey === "growth" || undefined} data-current={isCurrent || undefined} data-selected={selected || undefined} aria-label={`${plan.name} plan`}>
            <header className={styles.planCardHead}>
              <span className={styles.planGlyph}><PlanIcon size={18} aria-hidden="true" /></span>
              <h3 className={styles.planName}>{plan.name}</h3>
              {pill && <span className={styles.planPill}>{pill}</span>}
            </header>
            <p className={styles.planDesc}>{content.description}</p>
            <div className={styles.price}>{price.enabled ? <><strong>{nairaFromKobo(price.amountKobo)}</strong><span>/{periodLabel}</span></> : <strong className={styles.priceAlt}>{planKey === "scale" ? "Talk to us" : "Not offered"}</strong>}</div>
            <div className={styles.planDivider} />
            <p className={styles.planAllowance}>{benefits.assistedConversationLimit.toLocaleString("en-NG")} AI-assisted customer chats per month</p>
            <ul className={styles.features}>
              {content.highlights.map((feature) => <li key={feature}><span className={styles.checkDot}><Check size={12} aria-hidden="true" /></span>{feature}</li>)}
            </ul>
            <div className={styles.planAction}>{action}</div>
          </article>;
        })}
      </div>
    </section>

    {showReview && selectedPlan && <section className={styles.reviewCard} aria-labelledby="review-title">
      <header className={styles.reviewHead}>
        <div className={styles.reviewHeadText}>
          <span className={styles.reviewEyebrow}><ReceiptText size={14} aria-hidden="true" />Checkout review</span>
          <h2 id="review-title" ref={reviewHeading} tabIndex={-1}>Review {BILLING_PLANS[selectedPlan].name} · {interval === "annual" ? "Annual" : "Monthly"}</h2>
          <p>Check what you’ll pay now and whether your plan renews before you go to Paystack.</p>
        </div>
        <button type="button" className={buttonClass.secondary} disabled={busy !== null} onClick={() => review(null, true)}>Back to plans</button>
      </header>
      <div className={styles.reviewGrid}>
        <div className={styles.reviewSummary}>
          <p className={styles.reviewLabel}>Summary</p>
          <div className={styles.reviewPlanRow}>
            <span className={styles.planGlyph}><PlanGlyph plan={selectedPlan} /></span>
            <div><strong>{BILLING_PLANS[selectedPlan].name}</strong><small>{interval === "annual" ? "Annual billing" : "Monthly billing"}</small></div>
          </div>
          <Notice feedback={checkoutFeedback} />
          {hasCoupon && couponPreview === undefined && <p role="status" className={styles.inlineStatus}>Checking coupon…</p>}
          {couponPreview && "code" in couponPreview && <Notice feedback={{ error: true, text: couponMessages[couponPreview.code] ?? "We couldn’t apply this coupon. Remove it to continue at the regular price." }} />}
          {pricing && !changedCouponInput && <div aria-live="polite" className={styles.checkoutTotals}>
            <div><span>Due today</span><strong>{nairaFromKobo(pricing.amountKobo)}</strong></div>
            {pricing.listAmountKobo > pricing.amountKobo && <div><span>Coupon savings</span><strong>{nairaFromKobo(pricing.listAmountKobo - pricing.amountKobo)}</strong></div>}
            <div><span>Automatic renewal</span><strong>{pricing.renewalAmountKobo === null ? `No · one prepaid ${periodLabel}` : `${nairaFromKobo(pricing.renewalAmountKobo)} every ${periodLabel} until cancelled`}</strong></div>
          </div>}
          {pricing && !changedCouponInput && <p className={styles.taxNote}>{billingChargeNote}</p>}
          {!selectedPrice?.available && !hasCoupon && <p className={styles.unavailableNote}>Use an eligible coupon or contact billing support. The regular price can’t be paid online right now.</p>}
        </div>
        <div className={styles.reviewPay}>
          <p className={styles.reviewLabel}>Payment details</p>
          <form className={styles.couponForm} onSubmit={(event) => { event.preventDefault(); setCouponCode(couponInput.trim().toUpperCase()); setAcceptedPricing(null); setCheckoutFeedback(null); }}>
            <label className={styles.couponLabel}><span><Ticket size={14} aria-hidden="true" />Coupon code (optional)</span><input type="text" value={couponInput} maxLength={32} autoComplete="off" spellCheck={false} onChange={(event) => { setCouponInput(event.target.value); setAcceptedPricing(null); }} disabled={busy !== null} /></label>
            <div className={styles.couponActions}>
              <button type="submit" className={buttonClass.secondary} disabled={!couponInput.trim() || !changedCouponInput || busy !== null}>Apply coupon</button>
              {(hasCoupon || couponInput) && <button type="button" className={buttonClass.secondary} disabled={busy !== null} onClick={() => { setCouponCode(""); setCouponInput(""); setAcceptedPricing(null); setCheckoutFeedback(null); }}><X size={14} aria-hidden="true" />Remove coupon</button>}
            </div>
          </form>
          <label className={styles.terms}>
            <input type="checkbox" checked={billingAccepted} disabled={busy !== null || approval === null} onChange={(event) => setAcceptedPricing(event.target.checked ? approval : null)} />
            <span>I accept the <Link href="/legal/billing" target="_blank" rel="noopener">Billing and Refund Terms (opens in a new tab)</Link> and the payment shown above.</span>
          </label>
          <div className={styles.paymentActions}>
            <button type="button" className={`${buttonClass.primary} ${styles.payButton}`} disabled={busy !== null || !billingAccepted} onClick={() => { if (pricing && approval !== null) void checkout(selectedPlan, pricing, approval); }}>{busy === "checkout" ? "Opening secure checkout…" : "Continue to Paystack"}</button>
          </div>
          <p className={styles.payNote}><LockKeyhole size={13} aria-hidden="true" />You’ll finish securely on Paystack. No charge happens until you pay there.</p>
        </div>
      </div>
    </section>}

    {overview.renewalSyncPending && <section className={styles.actionCard} aria-labelledby="renewal-sync-title">
      <div className={styles.actionHead}>
        <span className={styles.actionIcon} data-tone="warning"><CircleAlert size={18} aria-hidden="true" /></span>
        <div>
          <h2 id="renewal-sync-title">Renewal details aren’t ready</h2>
          <p>Your payment is recorded, but we haven’t confirmed the subscription details needed to cancel online.</p>
        </div>
        <Link href={billingSupportHref} className={buttonClass.secondary}>Get billing help</Link>
      </div>
      <p className={styles.actionBody}>If you want to stop your next renewal, contact billing support. Renewal has not been cancelled.</p>
    </section>}

    {overview.canCancel && <section className={styles.manageCard} aria-labelledby="manage-plan-title">
      <span className={styles.actionIcon} data-tone="neutral"><CalendarClock size={18} aria-hidden="true" /></span>
      <div className={styles.manageText}>
        <h2 id="manage-plan-title">Cancel renewal</h2>
        <p>This stops future charges. Any remaining paid access lasts through {date(overview.currentPeriodEnd)}.</p>
      </div>
      <button type="button" className={buttonClass.danger} onClick={() => setConfirmCancel(true)} disabled={busy !== null}>Cancel renewal</button>
    </section>}

    <PaymentHistory timezone={timezone} />

    <p className={styles.finePrint}><Link href="/legal/billing">Billing and Refund Terms</Link> · <Link href={billingSupportHref}>Contact billing support</Link> · <a href={`mailto:${overview.catalog.policy.contactEmail}`}>Email billing</a></p>

    <ConfirmDialog open={confirmCancel} onClose={() => setConfirmCancel(false)} onConfirm={() => void cancel()} title="Cancel your renewal?" description="This stops future subscription charges. Your current paid access is not refunded and lasts until the end of the paid period." confirmLabel="Confirm cancellation" busy={busy === "cancel"} />
    <ConfirmDialog open={Boolean(confirmSchedule)} onClose={() => { if (busy !== "schedule") setConfirmSchedule(null); }} onConfirm={() => { if (confirmSchedule) void scheduleChange(confirmSchedule.plan, confirmSchedule.billingInterval); }} title={confirmSchedule ? `Switch to ${BILLING_PLANS[confirmSchedule.plan].name} at period end?` : "Schedule plan change"} description={scheduleDescription} confirmLabel="Schedule change" busy={busy === "schedule"} danger={false} />
  </div>;
}

function PlanGlyph({ plan }: { plan: BillingPlan }) {
  const Icon = planIcons[plan];
  return <Icon size={18} aria-hidden="true" />;
}

function PaymentHistory({ timezone }: { timezone: string }) {
  const { results, status, loadMore } = usePaginatedQuery(api.billingMoney.payments, {}, { initialNumItems: 10 });
  const date = new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeZone: timezone });
  return <Panel title="Payment history" description="Confirmed charges, refunds, and payment references for this business." flush>
    {status === "LoadingFirstPage" ? <div className={styles.historyState}><LoadingRows label="Loading payments" rows={3} /></div> : !results.length ? <div className={styles.historyState}><ReceiptText size={17} aria-hidden="true" /><div><strong>No payments yet.</strong><p>Confirmed charges and refunds will appear here.</p></div></div> : <ul className={styles.history}>
      {results.map((payment) => {
        const refunded = payment.refundedKobo >= payment.amountKobo && payment.refundedKobo > 0;
        const failed = payment.status === "failed";
        const wonLabel = failed ? "Failed" : refunded ? "Refunded" : "Paid";
        const StateIcon = failed ? CircleX : refunded ? RotateCcw : CircleCheck;
        return <li key={payment.id} className={styles.historyRow}>
          <span className={styles.historyIcon} data-state={failed ? "failed" : refunded ? "refunded" : "paid"}><StateIcon size={17} aria-hidden="true" /></span>
          <div className={styles.historyMain}>
            <div className={styles.historyTitle}><strong>{nairaFromKobo(payment.amountKobo)}</strong><Pill tone={failed ? "danger" : refunded ? "warning" : "positive"}>{wonLabel}</Pill></div>
            <small>{date.format(payment.paidAt)}{payment.couponCode ? ` · Coupon ${payment.couponCode}` : ""}{payment.refundedKobo > 0 && payment.refundedKobo < payment.amountKobo ? ` · ${nairaFromKobo(payment.refundedKobo)} refunded` : ""}{payment.inFlight ? " · Refund being checked" : ""}</small>
          </div>
          <small className={styles.historyRef}>Reference: {payment.reference}</small>
        </li>;
      })}
    </ul>}
    {(status === "CanLoadMore" || status === "LoadingMore") && <div className={styles.historyMore}><button type="button" className={buttonClass.secondary} disabled={status === "LoadingMore"} onClick={() => loadMore(10)}>{status === "LoadingMore" ? "Loading…" : "Show more payments"}</button></div>}
  </Panel>;
}

function clearReference(reference: string) {
  const url = new URL(window.location.href);
  if ((url.searchParams.get("reference") ?? url.searchParams.get("trxref")) !== reference) return;
  url.searchParams.delete("reference");
  url.searchParams.delete("trxref");
  window.history.replaceState(null, "", url);
}
