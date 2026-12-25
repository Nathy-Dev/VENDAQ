import { sha256 } from "./crypto";
import type { BillingInterval } from "./billingCatalog";

const PAYSTACK_BASE_URL = "https://api.paystack.co";
export const paystackRequestTimeoutMs = 15_000;

export type ProviderObject = Record<string, unknown>;

export function providerObject(value: unknown): ProviderObject {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as ProviderObject : {};
}

export function paystackInterval(interval: BillingInterval) {
  return interval === "annual" ? "annually" : "monthly";
}

export function paystackPlanMatches(plan: ProviderObject, code: string, amountKobo: number, interval: BillingInterval) {
  return /^PLN_[A-Za-z0-9]+$/.test(code) && plan.plan_code === code && plan.is_deleted !== true && plan.is_archived !== true
    && plan.amount === amountKobo && plan.currency === "NGN" && plan.interval === paystackInterval(interval)
    && (plan.invoice_limit === undefined || plan.invoice_limit === null || plan.invoice_limit === 0);
}

export async function paystackFacts(data: ProviderObject) {
  const customer = providerObject(data.customer);
  const subscription = providerObject(data.subscription);
  const authorization = providerObject(data.authorization);
  const authorizationCode = safeProviderString(authorization.authorization_code, 120);
  return {
    reference: safeProviderString(data.reference, 120),
    status: safeProviderString(data.status, 40),
    amountKobo: typeof data.amount === "number" ? data.amount : undefined,
    currency: safeProviderString(data.currency, 8),
    transactionId: typeof data.id === "number" || typeof data.id === "string" ? String(data.id).slice(0, 120) : undefined,
    channel: safeProviderString(data.channel, 40),
    paidAt: paystackTimestamp(data.paid_at ?? data.paidAt),
    providerPlanCode: safeProviderString(providerObject(data.plan_object).plan_code ?? providerObject(data.plan).plan_code ?? providerObject(subscription.plan).plan_code ?? data.plan, 120),
    providerCustomerCode: safeProviderString(customer.customer_code ?? customer.code ?? providerObject(subscription.customer).customer_code, 120),
    providerSubscriptionCode: safeProviderString(subscription.subscription_code ?? data.subscription_code, 120),
    providerEmailToken: safeProviderString(subscription.email_token ?? data.email_token, 500),
    providerAuthorizationHash: authorizationCode ? await sha256(authorizationCode) : undefined,
  };
}

export function paystackConfigured(): boolean {
  return /^sk_(test|live)_[A-Za-z0-9]+$/.test(process.env.PAYSTACK_SECRET_KEY ?? "");
}

function secretKey(): string {
  const value = process.env.PAYSTACK_SECRET_KEY;
  if (!value || !/^sk_(test|live)_[A-Za-z0-9]+$/.test(value)) throw new Error("PAYSTACK_NOT_CONFIGURED");
  return value;
}

export function paystackCheckoutUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2_000) return null;
  try {
    const target = new URL(value);
    if (target.origin === "https://checkout.paystack.com" && !target.username && !target.password && target.pathname.length > 1) return target.href;
  } catch { return null; }
  return null;
}

export async function paystackRequest(path: string, init?: { method?: "GET" | "POST" | "PUT"; body?: Record<string, unknown> }): Promise<ProviderObject> {
  const response = await fetch(`${PAYSTACK_BASE_URL}${path}`, {
    method: init?.method ?? "GET",
    redirect: "error", signal: AbortSignal.timeout(paystackRequestTimeoutMs),
    headers: {
      Authorization: `Bearer ${secretKey()}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    ...(init?.body ? { body: JSON.stringify(init.body) } : {}),
  });
  const payload = await response.json().catch(() => null) as ProviderObject | null;
  if (!response.ok || payload?.status !== true) {
    const providerMessage = typeof payload?.message === "string" ? payload.message.replace(/\s+/g, " ").trim().slice(0, 240) : "";
    console.error("paystack_request_failed", { path: path.split("?")[0].slice(0, 160), status: response.status, message: providerMessage || undefined });
    throw new Error(`PAYSTACK_REQUEST_FAILED:${response.status}${providerMessage ? `:${providerMessage}` : ""}`);
  }
  return payload;
}

export function paystackErrorStatus(error: unknown): number | undefined {
  if (!(error instanceof Error)) return undefined;
  const match = /^PAYSTACK_REQUEST_FAILED:(\d{3})(?::|$)/.exec(error.message);
  return match ? Number(match[1]) : undefined;
}

export function paystackReferenceNotFound(error: unknown): boolean {
  const status = paystackErrorStatus(error);
  return (status === 400 || status === 404) && error instanceof Error && /reference not found/i.test(error.message);
}

export function paystackNumericId(value: unknown) {
  const id = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : value;
  return typeof id === "string" && /^[1-9]\d{0,23}$/.test(id) ? id : undefined;
}

export function paystackCasePaymentFacts(data: ProviderObject) {
  const transaction = providerObject(data.transaction);
  return { transactionId: paystackNumericId(transaction.id ?? data.transaction ?? data.transaction_id), reference: safeProviderString(transaction.reference ?? data.transaction_reference, 120) };
}

export function paystackRefundFacts(data: ProviderObject, eventType?: string) {
  const status = data.status ?? eventType?.split(".")[1];
  const state = status === "processed" ? "processed" as const : status === "failed" ? "failed" as const :
    status === "needs-attention" || status === "needs_attention" ? "review" as const :
    ["pending", "processing", "queued"].includes(String(status)) ? "pending" as const : undefined;
  return {
    ...paystackCasePaymentFacts(data), refundId: paystackNumericId(data.id ?? data.refund_id), state,
    amountKobo: typeof data.amount === "number" && Number.isSafeInteger(data.amount) && data.amount > 0 ? data.amount : undefined,
    currency: safeProviderString(data.currency, 8), merchantNote: safeProviderString(data.merchant_note, 200),
    processedAt: paystackTimestamp(data.refunded_at ?? data.updatedAt ?? data.updated_at),
  };
}

export function safeProviderString(value: unknown, maximum = 200): string | undefined {
  return typeof value === "string" && value.length > 0 ? value.slice(0, maximum) : undefined;
}

export function paystackTimestamp(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : undefined;
}

export async function verifyPaystackSignature(rawBody: string, signature: string): Promise<boolean> {
  if (!/^[a-f0-9]{128}$/i.test(signature)) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secretKey()), { name: "HMAC", hash: "SHA-512" }, false, ["sign"]);
  const digest = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(rawBody));
  const expected = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  if (expected.length !== signature.length) return false;
  let difference = 0;
  for (let index = 0; index < expected.length; index++) difference |= expected.charCodeAt(index) ^ signature.toLowerCase().charCodeAt(index);
  return difference === 0;
}
