"use client";

import { useAction, useMutation, usePaginatedQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useEffect, useState } from "react";
import { ChevronDown, CircleAlert, CreditCard, RefreshCw, Search, SlidersHorizontal, TicketPercent } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import { BILLING_PLAN_KEYS, BILLING_PLANS, discountedAmount, MIN_BILLING_AMOUNT_KOBO, MAX_BILLING_AMOUNT_KOBO, type BillingInterval, type BillingPlan, type PublicBillingCatalog } from "../../../convex/lib/billingCatalog";
import { nairaFromKobo as money } from "@/lib/plan-presentation";
import { LoadingRows } from "../WorkspaceFeedback";
import { BillingMore, BillingOperation, BillingPanel, billingDate, inputKobo, intervalNames, lagosDateInput, optionalExpiry, useBillingOperation } from "./AdminBillingUi";
import styles from "./AdminBilling.module.css";

type Settings = FunctionReturnType<typeof api.billingAdmin.settings>;
type Price = Settings["plans"][number]["prices"][number];
type Coupon = FunctionReturnType<typeof api.billingAdmin.coupons>["page"][number];

function useBillingDraft<Fields extends object>(revision: number, saved: Fields) {
  const [draft, setDraft] = useState<{ revision: number; fields: Fields }>();
  const fields = draft?.revision === revision ? draft.fields : saved;
  function edit(changes: Partial<Fields>) {
    setDraft((previous) => ({ revision, fields: { ...(previous?.revision === revision ? previous.fields : saved), ...changes } }));
  }
  return [fields, edit] as const;
}

export function BillingPlans({ settings }: { settings: Settings }) {
  return <div className={styles.stack}>
    <p className={styles.note}><CircleAlert size={16} aria-hidden="true" /><span>Changes apply to new orders. Existing subscriptions and checkouts keep their original price and benefits. Turn off online sales for a price to stop new purchases without cancelling customers. Plan descriptions and highlights update immediately on the website and seller Billing without changing what a plan includes.</span></p>
    {settings.plans.map(({ plan, prices, revision, content }) => <BillingPanel key={plan} title={BILLING_PLANS[plan].name} description={plan === "scale" ? "Keep Scale sales-assisted, or publish a price to let customers buy it online." : undefined} icon={CreditCard}>
      <div className={styles.grid}>
        {prices.map((price) => <PriceForm key={price.billingInterval} plan={plan} price={price} ready={settings.paymentConnectionReady} />)}
      </div>
      <PlanContentForm plan={plan} content={content} />
      <BenefitsForm plan={plan} revision={revision} benefits={settings.catalog.plans[plan].benefits} />
    </BillingPanel>)}
  </div>;
}

function PriceForm({ plan, price, ready }: { plan: BillingPlan; price: Price; ready: boolean }) {
  const publish = useAction(api.billingAdmin.publishPrice);
  const reconnect = useAction(api.billingAdmin.reconnectPrice);
  const [{ amount, enabled }, edit] = useBillingDraft(price.revision, { amount: String(price.amountKobo / 100), enabled: price.enabled });
  const operation = useBillingOperation();
  const kobo = inputKobo(amount);
  const valid = kobo >= MIN_BILLING_AMOUNT_KOBO && kobo <= MAX_BILLING_AMOUNT_KOBO;
  const interval = intervalNames[price.billingInterval];
  const needsConnection = enabled && !ready && (!price.connected || kobo !== price.amountKobo);
  return <section className={styles.subcard}>
    <div className={styles.row}><h3>{interval} price</h3><span className={styles.flag} data-warning={price.enabled && !price.connected}>{price.enabled ? price.connected ? "Offered online" : "Not connected" : "Not offered online"}</span></div>
    <form className={styles.form} onSubmit={(event) => {
      event.preventDefault();
      if (!valid || needsConnection || operation.busy) return;
      operation.confirm({ title: `Save ${BILLING_PLANS[plan].name} ${interval.toLowerCase()} price?`, description: enabled ? `New customers will see ${money(kobo)} ${price.billingInterval === "monthly" ? "every month" : "every year"}. Existing customers keep their terms.` : "New purchases for this option will be turned off. Existing subscriptions will continue as agreed.", label: enabled ? "Publish price" : "Save price", run: async () => {
        await publish({ plan, billingInterval: price.billingInterval, amountKobo: kobo, enabled, revision: price.revision });
        return enabled ? "Price published for new purchases." : "Price saved. This option is not offered online.";
      } });
    }}>
      <label className={styles.field}>Price in naira<input inputMode="decimal" required value={amount} maxLength={11} onChange={(event) => edit({ amount: event.target.value })} /></label>
      <label className={styles.check}><input type="checkbox" checked={enabled} onChange={(event) => edit({ enabled: event.target.checked })} />Offer this price online</label>
      {!valid && <small className={styles.fieldError}>Enter an amount from ₦100 to ₦1,000,000.</small>}
      {needsConnection && <small className={styles.fieldError}>Connect Paystack under Billing rules before offering this price.</small>}
      <div className={styles.actions}>
        <button className={styles.primary} disabled={!valid || needsConnection || operation.busy || (kobo === price.amountKobo && enabled === price.enabled && (price.connected || !enabled))}>{enabled && !price.connected ? "Set up this price" : "Review price change"}</button>
        {price.connected && enabled && ready && <button type="button" className={styles.secondary} disabled={operation.busy} onClick={() => operation.confirm({ title: `Reconnect ${BILLING_PLANS[plan].name} ${interval.toLowerCase()} price with Paystack?`, description: "Creates a new Paystack plan for this price in the current Paystack mode. Use this when checkout fails because Paystack can’t find the plan. Existing subscriptions, customers, and open checkouts are not changed.", label: "Reconnect price", run: async () => {
          await reconnect({ plan, billingInterval: price.billingInterval, revision: price.revision });
          return "Price reconnected. New checkouts will use the new Paystack plan.";
        } })}>Reconnect with Paystack</button>}
      </div>
    </form>
    <BillingOperation operation={operation} />
  </section>;
}

function PlanContentForm({ plan, content }: { plan: BillingPlan; content: Settings["plans"][number]["content"] }) {
  const save = useMutation(api.billingAdmin.savePlanContent);
  const [{ description, highlights }, edit] = useBillingDraft(content.revision, { description: content.description, highlights: content.highlights.join("\n") });
  const operation = useBillingOperation();
  const cleanDescription = description.trim().replace(/\s+/g, " ");
  const lines = highlights.split("\n").map((line) => line.trim().replace(/\s+/g, " ")).filter(Boolean);
  const duplicate = new Set(lines.map((line) => line.toLowerCase())).size !== lines.length;
  const descriptionValid = cleanDescription.length >= 10 && cleanDescription.length <= 200;
  const highlightsValid = lines.length >= 1 && lines.length <= 8 && lines.every((line) => line.length >= 3 && line.length <= 120) && !duplicate;
  const valid = descriptionValid && highlightsValid;
  const dirty = cleanDescription !== content.description || lines.length !== content.highlights.length || lines.some((line, index) => line !== content.highlights[index]);
  return <details className={styles.subcard}>
    <summary><span>What this plan sells</span><ChevronDown size={16} aria-hidden="true" /></summary>
    <form className={styles.form} onSubmit={(event) => {
      event.preventDefault();
      if (!valid || !dirty || operation.busy) return;
      operation.confirm({ title: `Update ${BILLING_PLANS[plan].name} plan presentation?`, description: "Customers will see this wording on the website and seller Billing. Plan limits, prices, and existing subscriptions are not changed.", label: "Save plan presentation", run: async () => {
        await save({ plan, revision: content.revision, content: { description: cleanDescription, highlights: lines } });
        return "Plan presentation saved. It’s live on the website and seller Billing.";
      } });
    }}>
      <label className={styles.field}>Plan description<textarea rows={3} maxLength={240} value={description} onChange={(event) => edit({ description: event.target.value })} placeholder="Tell customers who this plan is for." /><small>{cleanDescription.length}/200 characters. Shown under the plan name.</small></label>
      {!descriptionValid && <small className={styles.fieldError}>Use 10–200 characters for the plan description.</small>}
      <label className={styles.field}>Highlights (one per line)<textarea rows={5} maxLength={1200} value={highlights} onChange={(event) => edit({ highlights: event.target.value })} placeholder={"One connected WhatsApp number\nLead capture and recorded orders"} /><small>{lines.length}/8 highlights. Each line needs 3–120 characters and must be unique.</small></label>
      {!highlightsValid && <small className={styles.fieldError}>Add 1–8 highlights, one per line. Each needs 3–120 characters and must be different.</small>}
      <div className={styles.preview} aria-live="polite">
        <strong>What customers will see</strong>
        <p>{cleanDescription || "Plan description"}</p>
        <ul>{lines.map((line, index) => <li key={`${line}-${index}`}>{line}</li>)}</ul>
      </div>
      <div><button className={styles.secondary} disabled={!valid || !dirty || operation.busy}>Review presentation</button></div>
    </form>
    <BillingOperation operation={operation} />
  </details>;
}

function BenefitsForm({ plan, benefits, revision }: { plan: BillingPlan; benefits: PublicBillingCatalog["plans"][BillingPlan]["benefits"]; revision: number }) {
  const update = useMutation(api.billingAdmin.saveBenefits);
  const [{ chats, automation, groups }, edit] = useBillingDraft(revision, { chats: String(benefits.assistedConversationLimit), automation: benefits.automation, groups: String(benefits.enabledGroupLimit) });
  const operation = useBillingOperation();
  return <details className={styles.subcard}>
    <summary><span>What this plan includes</span><ChevronDown size={16} aria-hidden="true" /></summary>
    <form className={styles.form} onSubmit={(event) => {
      event.preventDefault();
      operation.confirm({ title: `Update ${BILLING_PLANS[plan].name} benefits?`, description: `New purchases${plan === "growth" ? " and new Growth trials" : ""} will use these benefits. Current subscribers and trial users keep their existing benefits.`, label: "Save benefits", run: async () => {
        await update({ plan, revision, benefits: { assistedConversationLimit: Number(chats), automation, enabledGroupLimit: automation ? Number(groups) : 0 } });
        return "Plan benefits saved.";
      } });
    }}>
      <div className={styles.grid}>
        <label className={styles.field}>AI-assisted chats per month<input type="number" min={1} max={100000} required value={chats} onChange={(event) => edit({ chats: event.target.value })} /></label>
        {automation && <label className={styles.field}>Maximum opted-in groups<input type="number" min={0} max={100} required value={groups} onChange={(event) => edit({ groups: event.target.value })} /></label>}
      </div>
      <label className={styles.check}><input type="checkbox" checked={automation} onChange={(event) => edit({ automation: event.target.checked })} />Include optional automatic replies</label>
      <p>Each workspace supports one WhatsApp number. Customers still have to turn on automatic replies themselves.</p>
      <div><button className={styles.secondary} disabled={operation.busy}>Review benefits</button></div>
    </form>
    <BillingOperation operation={operation} />
  </details>;
}

export function BillingRules({ settings }: { settings: Settings }) {
  return <div className={styles.stack}>
    <PolicyForm settings={settings} />
    <ConnectionPanel settings={settings} />
  </div>;
}

function PolicyForm({ settings }: { settings: Settings }) {
  const save = useMutation(api.billingAdmin.savePolicy);
  const { checkoutEnabled, trialDays, trialChatLimit, graceDays, contactEmail } = settings.catalog.policy;
  const [fields, edit] = useBillingDraft(settings.policyRevision, { checkout: checkoutEnabled, trial: String(trialDays), chats: String(trialChatLimit), grace: String(graceDays), email: contactEmail });
  const operation = useBillingOperation();
  return <BillingPanel title="Billing rules" description="Set what happens when a customer signs up or misses a renewal, and where customers go for help." icon={SlidersHorizontal}>
    <form className={styles.form} onSubmit={(event) => {
      event.preventDefault();
      const policy = { checkoutEnabled: fields.checkout, trialDays: Number(fields.trial), trialChatLimit: Number(fields.chats), graceDays: Number(fields.grace), contactEmail: fields.email };
      operation.confirm({ title: "Save billing rules?", description: `${policy.checkoutEnabled ? "New checkouts will be allowed where a price is offered." : "New checkouts will be paused. Already-open payments can still complete."} Existing subscriptions, trials and payment deadlines are not changed.`, label: "Save billing rules", run: async () => {
        await save({ policy, revision: settings.policyRevision });
        return "Billing rules saved.";
      } });
    }}>
      <div className={styles.switchRow}>
        <label className={styles.check}><input type="checkbox" checked={fields.checkout} onChange={(event) => edit({ checkout: event.target.checked })} /><span><strong>Accept new payments online</strong><small>This does not stop existing subscriptions from renewing or prevent refunds.</small></span></label>
      </div>
      <div className={styles.grid}>
        <label className={styles.field}>Free trial length (days)<input type="number" min={0} max={90} required value={fields.trial} onChange={(event) => edit({ trial: event.target.value })} /><small>Enter 0 to stop offering trials to new businesses.</small></label>
        <label className={styles.field}>AI-assisted chats per trial<input type="number" min={1} max={10000} required value={fields.chats} onChange={(event) => edit({ chats: event.target.value })} /></label>
        <label className={styles.field}>Extra days to pay after a failed renewal<input type="number" min={0} max={30} required value={fields.grace} onChange={(event) => edit({ grace: event.target.value })} /></label>
        <label className={styles.field}>Customer billing email<input type="email" maxLength={254} required value={fields.email} onChange={(event) => edit({ email: event.target.value })} /></label>
      </div>
      <div><button className={styles.primary} disabled={operation.busy}>Review billing rules</button></div>
    </form>
    <BillingOperation operation={operation} />
  </BillingPanel>;
}

function ConnectionPanel({ settings }: { settings: Settings }) {
  const check = useAction(api.billingAccounts.checkPaymentConnection);
  const operation = useBillingOperation();
  return <BillingPanel title="Payment connection" description="Check whether Paystack can be reached. Running this check will not charge anyone." icon={RefreshCw}>
    <div className={styles.row}>
      <span className={styles.flag} data-warning={!settings.paymentConnectionReady || settings.paymentMode === "test"}>{settings.paymentConnectionReady ? settings.paymentMode === "live" ? "Live payments" : "Test payments only" : "Needs setup"}</span>
      <button type="button" className={styles.secondary} disabled={!settings.paymentConnectionReady || operation.busy} onClick={() => void operation.run(async () => {
        const result = await check({});
        const summary = `Paystack responded. A new checkout is open for about ${result.checkoutMinutes} minute${result.checkoutMinutes === 1 ? "" : "s"}.`;
        if (!result.issues.length) return summary;
        const affected = result.issues.map((issue) => `${BILLING_PLANS[issue.plan].name} ${intervalNames[issue.billingInterval].toLowerCase()}`).join(", ");
        return { error: true, text: `${summary} But these prices aren’t ready in this Paystack mode: ${affected}. Open Plans & prices and use “Reconnect with Paystack” for each.` };
      })}>{operation.busy ? "Checking…" : "Check Paystack connection"}</button>
    </div>
    {!settings.paymentConnectionReady && <p>Ask your payment administrator to connect Paystack. Do not enter passwords or secret keys in this console.</p>}
    <BillingOperation operation={operation} />
  </BillingPanel>;
}

export function BillingCoupons({ settings }: { settings?: Settings }) {
  const [input, setInput] = useState("");
  const [code, setCode] = useState("");
  const { results, status, loadMore } = usePaginatedQuery(api.billingAdmin.coupons, code ? { code } : {}, { initialNumItems: 12 });
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return <div className={styles.stack}>
    {settings ? <CouponForm settings={settings} /> : <LoadingRows label="Loading prices" rows={2} />}
    <BillingPanel title="Your coupons" description="A held use belongs to an open checkout. It’s counted as used only after payment is confirmed." icon={TicketPercent}>
      <form className={styles.search} onSubmit={(event) => { event.preventDefault(); setCode(input.trim().toUpperCase()); }}>
        <label className={styles.field}>Find by coupon code<input type="search" value={input} maxLength={32} autoComplete="off" placeholder="e.g. WELCOME20" onChange={(event) => setInput(event.target.value)} /></label>
        <button className={styles.secondary} disabled={!input.trim() && !code}><Search size={15} aria-hidden="true" />Find coupon</button>
        {code && <button type="button" className={styles.secondary} onClick={() => { setInput(""); setCode(""); }}>Show all coupons</button>}
      </form>
      {status === "LoadingFirstPage" ? <LoadingRows label="Loading coupons" rows={3} /> : !results.length ? <p role="status">{code ? `No coupon matches ${code}. Check the full code or show all coupons.` : "No coupons yet. Create one above when you’re ready to offer a discount."}</p> : <ul className={styles.rows}>
        {results.map((coupon) => <li key={coupon._id}><CouponRow now={now} coupon={coupon} price={settings?.catalog.plans[coupon.plan].prices[coupon.billingInterval]} /></li>)}
      </ul>}
      <BillingMore status={status} onMore={() => loadMore(12)} label="Show more coupons" />
    </BillingPanel>
  </div>;
}

function CouponForm({ settings }: { settings: Settings }) {
  const create = useAction(api.billingAdmin.createCoupon);
  const operation = useBillingOperation();
  const [plan, setPlan] = useState<BillingPlan>("starter");
  const [interval, setInterval] = useState<BillingInterval>("monthly");
  const [kind, setKind] = useState<"percent" | "fixed">("percent");
  const [discount, setDiscount] = useState("");
  const [mode, setMode] = useState<"prepaid" | "recurring">("prepaid");
  const price = settings.catalog.plans[plan].prices[interval];
  const discountValue = kind === "fixed" ? inputKobo(discount) : Number(discount);
  const amount = discountedAmount(price.amountKobo, kind, discountValue);
  const valid = Number.isSafeInteger(discountValue) && discountValue > 0 && (kind === "fixed" || discountValue <= 99) && amount >= MIN_BILLING_AMOUNT_KOBO;
  const period = interval === "monthly" ? "month" : "year";
  return <BillingPanel title="Create a coupon" description="Choose one plan and billing period. Share the code with customers, who enter it before they pay." icon={TicketPercent}>
    <form className={styles.form} onSubmit={(event) => {
      event.preventDefault();
      if (!valid || !price.enabled) return;
      const form = event.currentTarget;
      const fields = new FormData(form);
      const code = String(fields.get("code")).trim().toUpperCase();
      const limit = String(fields.get("limit"));
      const end = String(fields.get("end"));
      operation.confirm({ title: `Create coupon ${code}?`, description: `Customers pay ${money(amount)} for ${BILLING_PLANS[plan].name}. ${mode === "prepaid" ? `Access lasts one ${period} and won’t renew.` : `The discounted price renews every ${period} until cancelled.`} Each business can use the code once.`, label: "Create coupon", run: async () => {
        await create({ code, plan, billingInterval: interval, kind, discount: discountValue, mode, listAmountKobo: price.amountKobo, expiresAt: optionalExpiry(end), maxRedemptions: limit ? Number(limit) : undefined });
        form.reset(); setDiscount("");
        return `${code} is ready to share.`;
      } });
    }}>
      <div className={styles.grid}>
        <label className={styles.field}>Coupon code<input name="code" required minLength={3} maxLength={32} pattern="[A-Za-z0-9][A-Za-z0-9\x2D]{2,31}" placeholder="e.g. WELCOME20" autoComplete="off" /><small>Letters, numbers and hyphens only.</small></label>
        <label className={styles.field}>Plan<select value={plan} onChange={(event) => setPlan(event.target.value as BillingPlan)}>{BILLING_PLAN_KEYS.map((value) => <option key={value} value={value}>{BILLING_PLANS[value].name}</option>)}</select></label>
        <label className={styles.field}>Billing period<select value={interval} onChange={(event) => setInterval(event.target.value as BillingInterval)}><option value="monthly">Monthly</option><option value="annual">Annual</option></select></label>
        <label className={styles.field}>Discount type<select value={kind} onChange={(event) => { setKind(event.target.value as typeof kind); setDiscount(""); }}><option value="percent">Percentage off</option><option value="fixed">Set amount off</option></select></label>
        <label className={styles.field}>{kind === "percent" ? "Discount (%)" : "Discount (₦)"}<input type={kind === "percent" ? "number" : "text"} inputMode={kind === "percent" ? "numeric" : "decimal"} min={kind === "percent" ? 1 : undefined} max={kind === "percent" ? 99 : undefined} required value={discount} onChange={(event) => setDiscount(event.target.value)} /></label>
        <label className={styles.field}>How long the discount lasts<select value={mode} onChange={(event) => setMode(event.target.value as typeof mode)}><option value="prepaid">One payment · no renewal</option><option value="recurring">Every payment · auto-renews</option></select></label>
        <label className={styles.field}>Total uses (optional)<input type="number" name="limit" min={1} max={100000} placeholder="No limit" /><small>Always one use per business.</small></label>
        <label className={styles.field}>Expires at (optional, Lagos time)<input type="datetime-local" name="end" /><small>Leave blank for no expiry.</small></label>
      </div>
      <div className={styles.preview} aria-live="polite">
        <strong>What the customer sees</strong>
        {!price.enabled ? <p>Turn on online sales for this plan and billing period before creating a coupon.</p> : !valid ? <p>Regular price: {money(price.amountKobo)}. Enter a discount that leaves at least ₦100 to pay.</p> : <p>{money(amount)} due now, saving {money(price.amountKobo - amount)}. {mode === "prepaid" ? `Prepaid for one ${period}, with no renewal.` : `Renews at ${money(amount)} every ${period} until cancelled.`}</p>}
      </div>
      <p className={styles.help}>Expiry, limits, and pausing affect new uses only. If you change the regular price, create a new coupon for that price.</p>
      <div><button className={styles.primary} disabled={!valid || !price.enabled || operation.busy}>Review coupon</button></div>
    </form>
    <BillingOperation operation={operation} />
  </BillingPanel>;
}

function CouponRow({ coupon, price, now }: { coupon: Coupon; price?: { amountKobo: number; enabled: boolean }; now: number }) {
  const save = useMutation(api.billingAdmin.saveCouponRules);
  const operation = useBillingOperation();
  const [editing, setEditing] = useState(false);
  const expired = coupon.expiresAt !== undefined && coupon.expiresAt <= now;
  const unavailable = price && (!price.enabled || price.amountKobo !== coupon.listAmountKobo);
  const filled = coupon.maxRedemptions !== undefined && coupon.reserved + coupon.redeemed >= coupon.maxRedemptions;
  const state = !coupon.enabled ? "Paused" : expired ? "Expired" : unavailable ? "Plan or price changed" : filled ? "Limit reached" : "Active";
  return <div className={styles.couponRow}>
    <div className={styles.row}>
      <div className={styles.couponMain}><strong>{coupon.code}</strong> <span className={styles.flag} data-warning={state !== "Active"}>{state}</span><p>{BILLING_PLANS[coupon.plan].name} · {intervalNames[coupon.billingInterval]} · {coupon.kind === "percent" ? `${coupon.discount}% off` : `${money(coupon.discount)} off`} · {coupon.mode === "recurring" ? `${money(coupon.amountKobo)} each renewal` : `${money(coupon.amountKobo)} once, no renewal`}</p><small>{coupon.maxRedemptions === undefined ? `${coupon.redeemed} used · No limit` : `${coupon.redeemed} of ${coupon.maxRedemptions} used`} · {coupon.reserved} held · {coupon.expiresAt ? `Ends ${billingDate.format(coupon.expiresAt)}` : "No expiry"}</small></div>
      <div className={styles.actions}>
        <button type="button" className={styles.secondary} aria-label={`Copy code ${coupon.code}`} onClick={() => void operation.run(async () => { await navigator.clipboard.writeText(coupon.code); return `${coupon.code} copied.`; })}>Copy code</button>
        <button type="button" className={styles.secondary} aria-expanded={editing} aria-label={`${editing ? "Hide" : "Edit"} rules for ${coupon.code}`} onClick={() => setEditing(!editing)}>{editing ? "Hide rules" : "Edit rules"}</button>
        <button type="button" className={styles.secondary} disabled={operation.busy || (!coupon.enabled && expired)} aria-label={`${coupon.enabled ? "Pause" : "Enable"} ${coupon.code}`} onClick={() => operation.confirm({ title: `${coupon.enabled ? "Pause" : "Enable"} ${coupon.code}?`, description: coupon.enabled ? "Customers can’t use this code for new checkouts. Open checkouts and existing subscriptions keep their terms." : "Eligible customers can use this code in new checkouts again.", label: coupon.enabled ? "Pause coupon" : "Enable coupon", run: async () => {
          await save({ id: coupon._id, enabled: !coupon.enabled, expiresAt: coupon.expiresAt, maxRedemptions: coupon.maxRedemptions, expected: { enabled: coupon.enabled, expiresAt: coupon.expiresAt, maxRedemptions: coupon.maxRedemptions } });
          return coupon.enabled ? "Coupon paused." : "Coupon enabled.";
        } })}>{coupon.enabled ? "Pause" : "Enable"}</button>
      </div>
    </div>
    {editing && <form className={`${styles.form} ${styles.editForm}`} onSubmit={(event) => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      const endInput = String(fields.get("end"));
      const limit = String(fields.get("limit"));
      void operation.run(async () => {
        await save({ id: coupon._id, enabled: coupon.enabled, expiresAt: endInput === lagosDateInput(coupon.expiresAt) ? coupon.expiresAt : optionalExpiry(endInput), maxRedemptions: limit ? Number(limit) : undefined, expected: { enabled: coupon.enabled, expiresAt: coupon.expiresAt, maxRedemptions: coupon.maxRedemptions } });
        setEditing(false);
        return "Coupon rules saved.";
      });
    }}>
      <div className={styles.grid}>
        <label className={styles.field}>Total uses for {coupon.code}<input name="limit" type="number" min={Math.max(1, coupon.redeemed + coupon.reserved)} max={100000} defaultValue={coupon.maxRedemptions ?? ""} placeholder="No limit" /></label>
        <label className={styles.field}>Expiry for {coupon.code} (Lagos time)<input name="end" type="datetime-local" defaultValue={lagosDateInput(coupon.expiresAt)} /></label>
      </div>
      <div><button className={styles.primary} disabled={operation.busy}>Save coupon rules</button></div>
    </form>}
    <BillingOperation operation={operation} />
  </div>;
}
