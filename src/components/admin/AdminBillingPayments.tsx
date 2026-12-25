"use client";

import { useAction, useMutation, usePaginatedQuery, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useState, type ReactNode } from "react";
import { CircleAlert, ExternalLink, ReceiptText, RefreshCw, Search, ShieldAlert, Undo2 } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { nairaFromKobo as money } from "@/lib/plan-presentation";
import { LoadingRows } from "../WorkspaceFeedback";
import { BillingMore, BillingOperation, BillingPanel, billingDate, inputKobo, statusLabel, useBillingOperation } from "./AdminBillingUi";
import styles from "./AdminBilling.module.css";

type Payment = FunctionReturnType<typeof api.billingMoney.payments>["page"][number];
type Verify = (onVerified: () => void) => ReactNode;

export default function AdminBillingPayments({ businessId, reference, onSearch, onLookup, onClearBusiness, onClearReference, verify }: {
  businessId?: Id<"businesses">;
  reference?: string;
  onSearch: (reference: string | undefined) => void;
  onLookup: (reference: string) => void;
  onClearBusiness: () => void;
  onClearReference: () => void;
  verify: Verify;
}) {
  const account = useQuery(api.billingAccounts.details, businessId ? { businessId } : "skip");
  const businessName = account?.name;
  return <div className={styles.stack}>
    <PaymentSearch businessId={businessId} businessName={businessName} reference={reference} onSearch={onSearch} onLookup={onLookup} onClearBusiness={onClearBusiness} onClearReference={onClearReference} />
    <PaymentList reference={reference} businessId={businessId} verify={verify} />
    <div className={styles.dualGrid}>
      <BillingExceptions onReference={onLookup} />
      <Disputes onReference={onLookup} />
    </div>
  </div>;
}

function PaymentSearch({ businessId, businessName, reference, onSearch, onLookup, onClearBusiness, onClearReference }: {
  businessId?: Id<"businesses">;
  businessName?: string;
  reference?: string;
  onSearch: (reference: string | undefined) => void;
  onLookup: (reference: string) => void;
  onClearBusiness: () => void;
  onClearReference: () => void;
}) {
  const recheck = useAction(api.billing.recheckPayment);
  const operation = useBillingOperation();
  const [input, setInput] = useState(reference ?? "");
  return <BillingPanel title="Find or check a payment" description="Use the reference on the Paystack receipt or the customer’s Billing page. Checking a payment won’t charge the customer." icon={Search}>
    {businessId && <div className={styles.filterRow}><span className={styles.flag}>{businessName ?? "Selected business"}</span><button type="button" className={styles.secondary} onClick={onClearBusiness}>Show all businesses</button></div>}
    <form className={styles.search} onSubmit={(event) => { event.preventDefault(); onSearch(input.trim() || undefined); }}>
      <label className={styles.field}>Payment reference<input id="billing-lookup" type="search" value={input} onChange={(event) => setInput(event.target.value)} maxLength={120} autoComplete="off" placeholder="Paste a payment reference" /></label>
      <button className={styles.primary}><Search size={15} aria-hidden="true" />Find payment</button>
      <button type="button" className={styles.secondary} disabled={!input.trim() || operation.busy} onClick={() => void operation.run(async () => {
        const value = input.trim();
        onLookup(value);
        const result = await recheck({ reference: value });
        return result.state === "confirmed" ? "Paystack confirmed the payment. The record is up to date." : result.state === "closed" ? "Paystack confirmed this checkout can no longer be used." : "No confirmed payment was matched. Don’t ask the customer to pay again until you’ve checked the original charge.";
      })}><RefreshCw size={15} aria-hidden="true" />{operation.busy ? "Checking…" : "Check with Paystack"}</button>
      {(input || reference) && <button type="button" className={styles.secondary} onClick={() => { setInput(""); onClearReference(); }}>Clear reference</button>}
    </form>
    <BillingOperation operation={operation} />
  </BillingPanel>;
}

function PaymentList({ reference, businessId, verify }: { reference?: string; businessId?: Id<"businesses">; verify: Verify }) {
  const { results, status, loadMore } = usePaginatedQuery(api.billingMoney.payments, { reference: reference ?? "", businessId }, { initialNumItems: 12 });
  return <BillingPanel title={reference ? "Payment result" : "Payments and refunds"} description="Refunds go back through Paystack. Refunding a payment does not cancel a subscription or change access." icon={ReceiptText}>
    {status === "LoadingFirstPage" ? <LoadingRows label="Loading payments" rows={3} /> : !results.length ? <p>{reference ? "No matching payment was recorded. Check the reference with Paystack if the customer paid." : "No payments have been recorded here yet."}</p> : <ul className={styles.rows}>
      {results.map((payment) => <li key={payment.id}><PaymentRow payment={payment} verify={verify} /></li>)}
    </ul>}
    <BillingMore status={status} onMore={() => loadMore(12)} label="Show more payments" />
  </BillingPanel>;
}

function PaymentRow({ payment, verify }: { payment: Payment; verify: Verify }) {
  const [refund, setRefund] = useState(false);
  const operation = useBillingOperation();
  const refreshRefund = useAction(api.billingMoney.refreshRefund);
  const status = payment.refundedKobo >= payment.amountKobo ? "Refunded" : payment.refundedKobo ? "Partly refunded" : statusLabel(payment.status);
  return <div className={styles.paymentRow}>
    <div className={styles.row}>
      <div className={styles.paymentMain}>
        <div className={styles.paymentTitle}><strong>{payment.businessName ?? "Business no longer available"} · {money(payment.amountKobo)}</strong><span className={styles.flag}>{status}</span></div>
        <p>{billingDate.format(payment.paidAt)} · {payment.reference}{payment.couponCode ? ` · Coupon ${payment.couponCode}` : ""}</p>
        {payment.hasDispute && <p className={styles.warningText}><CircleAlert size={14} aria-hidden="true" />Has a dispute. Follow up in Payment disputes instead of sending a refund.</p>}
      </div>
      {payment.canRefund && <button type="button" className={styles.secondary} aria-pressed={refund} onClick={() => setRefund(!refund)}><Undo2 size={15} aria-hidden="true" />{refund ? "Hide refund form" : "Refund payment"}</button>}
    </div>
    {payment.refunds.length > 0 && <details className={styles.subcard} open={payment.inFlight || undefined}>
      <summary>Refund activity{payment.inFlight ? " · Check required" : ""}</summary>
      <ul className={styles.rows}>{payment.refunds.map((item) => <li key={item.id} className={styles.row}>
        <div><strong>{money(item.amountKobo)} · {statusLabel(item.status)}</strong><p>{billingDate.format(item.updatedAt)}</p></div>
        {item.canRefresh && <button type="button" className={styles.secondary} disabled={operation.busy} onClick={() => void operation.run(async () => await refreshRefund({ id: item.id }) ? "Refund status updated." : { text: "Paystack hasn’t confirmed this refund. Do not submit another refund for this payment. Check with your payment administrator if it stays unresolved.", error: true })}>Check refund status</button>}
      </li>)}</ul>
    </details>}
    {refund && <RefundForm payment={payment} verify={verify} close={() => setRefund(false)} />}
    <BillingOperation operation={operation} />
  </div>;
}

function RefundForm({ payment, verify, close }: { payment: Payment; verify: Verify; close: () => void }) {
  const request = useAction(api.billingMoney.requestRefund);
  const operation = useBillingOperation();
  const remaining = payment.amountKobo - payment.refundedKobo;
  const [amount, setAmount] = useState(String(remaining / 100));
  const [reason, setReason] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const kobo = inputKobo(amount);
  const valid = kobo > 0 && kobo <= remaining;
  return <div className={styles.subcard}>
    {!submitted && <form className={styles.form} onSubmit={(event) => {
      event.preventDefault();
      if (!valid || !payment.canRefund) return;
      const requestKey = crypto.randomUUID();
      operation.confirm({ title: `Refund ${money(kobo)}?`, description: `This goes back to the original payment method for ${payment.businessName ?? "this business"}. The refund can’t be undone. It won’t cancel renewal or change access.`, label: "Send refund to Paystack", danger: true, run: async () => {
        const sent = await request({ paymentId: payment.id, amountKobo: kobo, reason, requestKey });
        setSubmitted(true);
        return sent ? "Refund submitted. See Refund activity for its status." : { text: "Refund is under review. Check its status before taking any further action.", error: true };
      } });
    }}>
      <div className={styles.grid}>
        <label className={styles.field}>Refund amount (₦)<input inputMode="decimal" value={amount} maxLength={11} required onChange={(event) => setAmount(event.target.value)} /><small>Up to {money(remaining)}. Enter less for a partial refund.</small></label>
        <label className={styles.field}>Reason for refund<textarea rows={2} value={reason} minLength={3} maxLength={240} required onChange={(event) => setReason(event.target.value)} /><small>For your team’s change history.</small></label>
      </div>
      <div className={styles.actions}><button className={styles.danger} disabled={!valid || !payment.canRefund || operation.busy}>Review refund</button><button className={styles.secondary} type="button" onClick={close} disabled={operation.busy}>Close</button></div>
    </form>}
    <BillingOperation operation={operation} verify={verify} />
    {submitted && <div><button type="button" className={styles.secondary} onClick={close}>Done</button></div>}
  </div>;
}

function BillingExceptions({ onReference }: { onReference: (reference: string) => void }) {
  const { results, status, loadMore } = usePaginatedQuery(api.billingMoney.needsAttention, {}, { initialNumItems: 10 });
  const markReviewed = useMutation(api.billingMoney.markIssueReviewed);
  const operation = useBillingOperation();
  const [reviewing, setReviewing] = useState<Id<"billingWebhookEvents">>();
  return <BillingPanel title="Payments that need checking" description="Paystack updates that could not be matched automatically. Recheck the reference instead of creating a new charge." icon={CircleAlert}>
    {status === "LoadingFirstPage" ? <LoadingRows label="Loading payment issues" rows={3} /> : results.length === 0 ? <p>No unresolved payment updates.</p> : <ul className={styles.rows}>
      {results.map((entry) => <li key={entry.id}>
        <div className={styles.row}>
          <div><strong>{entry.message}</strong><p>{billingDate.format(entry.receivedAt)}{entry.reference ? ` · ${entry.reference}` : ""}</p></div>
          <div className={styles.actions}>
            {entry.reference && <button type="button" className={styles.secondary} onClick={() => { if (entry.reference) onReference(entry.reference); }}>Look up payment</button>}
            <button type="button" className={styles.secondary} aria-expanded={reviewing === entry.id} onClick={() => setReviewing(reviewing === entry.id ? undefined : entry.id)}>Record review</button>
          </div>
        </div>
        {reviewing === entry.id && <form className={`${styles.form} ${styles.subcard}`} onSubmit={(event) => {
          event.preventDefault();
          const note = String(new FormData(event.currentTarget).get("note"));
          void operation.run(async () => { await markReviewed({ id: entry.id, note }); setReviewing(undefined); return "Review recorded. No payment details were changed."; });
        }}>
          <label className={styles.field}>What did you find?<textarea name="note" required minLength={3} maxLength={240} rows={2} /></label>
          <p>This removes the issue from this list. It does not mark a payment as paid.</p>
          <div><button className={styles.primary} disabled={operation.busy}>Save review</button></div>
        </form>}
      </li>)}
    </ul>}
    <BillingMore status={status} onMore={() => loadMore(10)} label="Show more issues" />
    <BillingOperation operation={operation} />
  </BillingPanel>;
}

function Disputes({ onReference }: { onReference: (reference: string) => void }) {
  const { results, status, loadMore } = usePaginatedQuery(api.billingMoney.disputes, {}, { initialNumItems: 10 });
  const refresh = useAction(api.billingMoney.refreshDispute);
  const operation = useBillingOperation();
  return <BillingPanel title="Payment disputes" description="Track disputes here. Use the Paystack Dashboard to respond to the bank or submit documents, then check the status here." icon={ShieldAlert}>
    <div><a className={styles.secondary} href="https://dashboard.paystack.com/" target="_blank" rel="noopener noreferrer">Open Paystack Dashboard (new tab)<ExternalLink size={14} aria-hidden="true" /></a></div>
    {status === "LoadingFirstPage" ? <LoadingRows label="Loading disputes" rows={3} /> : !results.length ? <p>No disputes have been reported.</p> : <ul className={styles.rows}>
      {results.map((item) => <li key={item.id} className={styles.row}>
        <div><strong>{item.businessName} · {money(item.amountKobo)}</strong> <span className={styles.flag} data-warning={item.status !== "resolved"}>{statusLabel(item.status)}</span><p>{billingDate.format(item.updatedAt)}{item.reference ? ` · ${item.reference}` : ""}</p></div>
        <div className={styles.actions}>{item.reference && <button type="button" className={styles.secondary} onClick={() => { if (item.reference) onReference(item.reference); }}>Find payment</button>}<button type="button" className={styles.secondary} disabled={operation.busy} onClick={() => void operation.run(async () => await refresh({ id: item.id }) ? "Dispute status updated." : { text: "The dispute couldn’t be matched. Check Paystack directly before taking action.", error: true })}>Check dispute status</button></div>
      </li>)}
    </ul>}
    <BillingMore status={status} onMore={() => loadMore(10)} label="Show more disputes" />
    <BillingOperation operation={operation} />
  </BillingPanel>;
}
