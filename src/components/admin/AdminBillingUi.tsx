"use client";

import { useRef, useState, type ReactNode } from "react";
import { Gauge, History, ReceiptText, SlidersHorizontal, Tags, TicketPercent, UsersRound, type LucideIcon } from "lucide-react";
import { convexErrorCode } from "@/lib/convex-errors";
import { ConfirmDialog, Notice, type Feedback } from "../WorkspaceFeedback";
import styles from "./AdminBilling.module.css";

export const billingDate = new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Lagos" });
export const intervalNames = { monthly: "Monthly", annual: "Annual" };

export type BillingView = "overview" | "plans" | "coupons" | "businesses" | "payments" | "rules" | "history";

export const billingNavGroups: Array<{ label: string; items: Array<{ id: BillingView; label: string; icon: LucideIcon }> }> = [
  { label: "Monitor", items: [{ id: "overview", label: "Billing overview", icon: Gauge }] },
  { label: "Catalog", items: [{ id: "plans", label: "Plans & prices", icon: Tags }, { id: "coupons", label: "Coupons", icon: TicketPercent }] },
  { label: "Customers", items: [{ id: "businesses", label: "Customer billing", icon: UsersRound }, { id: "payments", label: "Payments & refunds", icon: ReceiptText }] },
  { label: "Platform", items: [{ id: "rules", label: "Billing rules", icon: SlidersHorizontal }, { id: "history", label: "Change history", icon: History }] },
];

export const billingViews = billingNavGroups.flatMap((group) => group.items.map((item) => item.id));

export function parseBillingView(value: string | null): BillingView {
  return billingViews.includes(value as BillingView) ? value as BillingView : "overview";
}

export function billingViewHref(view: BillingView) {
  return view === "overview" ? "/admin/billing" : `/admin/billing?view=${view}`;
}

export const billingViewCopy: Record<BillingView, { title: string; description: string }> = {
  overview: { title: "Billing overview", description: "Track recurring revenue, recent payments, and subscriptions that need attention." },
  plans: { title: "Plans & prices", description: "Set what new customers pay and what each plan includes. Changes apply to new orders only." },
  coupons: { title: "Coupons", description: "Create discount codes and control how long they last and how many times they can be used." },
  businesses: { title: "Customer billing", description: "Find a business to manage its trial, access, subscription, or payment history." },
  payments: { title: "Payments & refunds", description: "Find payments, send refunds through Paystack, and review payment issues and disputes." },
  rules: { title: "Billing rules", description: "Set trial, grace-period, and checkout rules, and check the Paystack connection." },
  history: { title: "Change history", description: "See what billing changes were made, who made them, and when." },
};

export function billingViewLabel(view: BillingView) {
  return billingViewCopy[view].title;
}

export function inputKobo(input: string) {
  const value = input.trim();
  if (!/^\d{1,8}(?:\.\d{1,2})?$/.test(value)) return NaN;
  const [naira, kobo = ""] = value.split(".");
  return Number(naira) * 100 + Number(kobo.padEnd(2, "0"));
}

export function lagosDateInput(at?: number) {
  return at ? new Date(at + 3_600_000).toISOString().slice(0, 16) : "";
}

export function optionalExpiry(value: string) {
  return value ? Date.parse(`${value}:00+01:00`) : undefined;
}

const billingErrors: Record<string, string> = {
  ADMIN_FORBIDDEN: "Your admin session is no longer active. Sign in and verify again.",
  ADMIN_REVERIFY_REQUIRED: "Verify with your authenticator below, then review and confirm the action again.",
  BILLING_ACCESS_CHANGE_UNAVAILABLE: "This change isn’t available for this business’s current subscription.",
  BILLING_CONNECTION_UNAVAILABLE: "Couldn’t connect to Paystack. Check the payment connection and try again.",
  BILLING_COUPON_EXISTS: "That coupon code already exists. Edit its limits or choose a new code.",
  BILLING_DISPUTE_EXISTS: "This payment has a dispute. Review it under Payments first to avoid refunding twice.",
  BILLING_INVALID_COUPON: "Enter a code with 3–32 letters, numbers, or hyphens. Start with a letter or number.",
  BILLING_INVALID_EMAIL: "Enter a valid email address customers can use for billing help.",
  BILLING_INVALID_VALUE: "Check the amounts, dates, limits, and wording you entered. Plan descriptions need 10–200 characters and highlights need 1–8 unique lines of 3–120 characters.",
  BILLING_NOT_FOUND: "This record isn’t available. Return to the list and select it again.",
  BILLING_PLAN_MISMATCH: "Paystack couldn’t confirm this price. Nothing was published.",
  BILLING_PRICE_PREPARING: "This price is already being prepared. Wait a minute and try again.",
  BILLING_PROVIDER_SYNC_PENDING: "Paystack hasn’t confirmed the subscription details yet. No cancellation was recorded.",
  BILLING_REASON_REQUIRED: "Give a short reason so other operators know why you made the change.",
  BILLING_REFUND_REASON_REQUIRED: "Give a short reason for this refund.",
  BILLING_REFUND_UNAVAILABLE: "This payment has no refundable balance or already has a refund under review.",
  BILLING_SETTINGS_CHANGED: "Someone changed this information. Review the latest values, then try again.",
  BILLING_TIMEOUT_NOT_CONFIGURED: "Paystack’s checkout time limit isn’t set. Ask your payment administrator to set it before opening checkout.",
  BILLING_UNAVAILABLE: "This price isn’t offered online right now.",
  CHECKOUT_IN_PROGRESS: "This business has an open checkout. Check its status under Payments before changing access.",
  INVALID_REFERENCE: "Enter the payment reference exactly as it appears in Billing or on the Paystack receipt.",
  PLAN_CHANGE_SAME_PLAN: "This business is already on that plan and billing period.",
  PLAN_CHANGE_UNAVAILABLE: "This plan change isn’t available for the business’s current subscription.",
};

type Confirmation = {
  title: string;
  description: string;
  label: string;
  run: () => Promise<string | { text: string; error: true }>;
  danger?: boolean;
};

export function useBillingOperation() {
  const lock = useRef(false);
  const [pending, setPending] = useState<Confirmation | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [needsCode, setNeedsCode] = useState(false);

  async function run(task: Confirmation["run"]) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true); setFeedback(null);
    try {
      const result = await task();
      setFeedback(typeof result === "string" ? { text: result } : result);
    } catch (error) {
      const code = convexErrorCode(error);
      setNeedsCode(code === "ADMIN_REVERIFY_REQUIRED");
      setFeedback({ error: true, text: (code && billingErrors[code]) || "Couldn’t confirm the change. Check the current status before trying again." });
    } finally {
      lock.current = false;
      setBusy(false); setPending(null);
    }
  }

  return { busy, feedback, setFeedback, needsCode, verified: () => { setNeedsCode(false); setFeedback({ text: "Verified. You can now confirm the action." }); }, pending, confirm: setPending, run };
}

export function BillingOperation({ operation, verify }: { operation: ReturnType<typeof useBillingOperation>; verify?: (onVerified: () => void) => ReactNode }) {
  const { feedback, pending, busy, needsCode, confirm, run } = operation;
  return <>
    <Notice feedback={feedback} />
    {needsCode && verify?.(operation.verified)}
    <ConfirmDialog open={Boolean(pending)} title={pending?.title ?? "Confirm change"} description={pending?.description ?? ""} confirmLabel={pending?.label ?? "Confirm"} busy={busy} danger={pending?.danger ?? false} onClose={() => confirm(null)} onConfirm={() => { if (pending) void run(pending.run); }} />
  </>;
}

export function BillingPanel({ title, description, icon: Icon, action, children }: { title: string; description?: string; icon?: LucideIcon; action?: ReactNode; children: ReactNode }) {
  return <section className={styles.card}>
    <header className={styles.cardHead}>
      {Icon && <span className={styles.cardIcon} aria-hidden="true"><Icon size={18} /></span>}
      <div className={styles.cardHeadText}>
        <h2>{title}</h2>
        {description && <p>{description}</p>}
      </div>
      {action && <div className={styles.cardAction}>{action}</div>}
    </header>
    <div className={styles.cardBody}>{children}</div>
  </section>;
}

export function BillingMore({ status, onMore, label }: { status: string; onMore: () => void; label: string }) {
  if (status !== "CanLoadMore" && status !== "LoadingMore") return null;
  return <div className={styles.moreRow}><button type="button" className={styles.secondary} disabled={status === "LoadingMore"} onClick={onMore}>{status === "LoadingMore" ? "Loading…" : label}</button></div>;
}

export function statusLabel(status: string) {
  return ({ trial: "Free trial", trialing: "Free trial", active: "Active", complimentary: "Complimentary access", inactive: "No subscription", none: "No plan", expired: "Expired", past_due: "Payment overdue", cancel_at_period_end: "Renewal stopped", cancelled: "Ended", incomplete: "Needs review", success: "Paid", failed: "Failed", refunded: "Refunded", submitting: "Sending to Paystack", pending: "Processing", processed: "Refunded", review: "Needs attention", awaiting_merchant_feedback: "Waiting for your response", awaiting_bank_feedback: "Waiting for the bank", resolved: "Resolved", open: "Open" } as Record<string, string>)[status] ?? status.replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase());
}
