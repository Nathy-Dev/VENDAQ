import type { BillingInterval, PurchasablePlan } from "./billingCatalog";

export { BILLING_PLANS, TRIAL_DAYS, TRIAL_ASSISTED_CONVERSATIONS, amountFor } from "./billingCatalog";
export type { BillingInterval, BillingPlan } from "./billingCatalog";
export const PAYMENT_GRACE_DAYS = 7;

export function planCodeFor(plan: PurchasablePlan, interval: BillingInterval): string {
  const key = `PAYSTACK_PLAN_${plan.toUpperCase()}_${interval.toUpperCase()}`;
  const value = process.env[key];
  if (!value || !/^PLN_[A-Za-z0-9]+$/.test(value)) throw new Error("BILLING_PLAN_NOT_CONFIGURED");
  return value;
}

export function siteUrl(): string {
  const value = process.env.SITE_URL;
  if (!value) throw new Error("SITE_URL_NOT_CONFIGURED");
  const parsed = new URL(value);
  if (parsed.protocol !== "https:" && parsed.hostname !== "localhost") throw new Error("INVALID_SITE_URL");
  return parsed.origin;
}

export function monthWindow(at: number): { start: number; end: number } {
  const date = new Date(at);
  const start = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
  return { start, end: Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1) };
}

function addCalendarMonths(start: number, months: number): number {
  const date = new Date(start);
  const rawMonth = date.getUTCMonth() + months;
  const targetYear = date.getUTCFullYear() + Math.floor(rawMonth / 12);
  const targetMonth = ((rawMonth % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  return Date.UTC(targetYear, targetMonth, Math.min(date.getUTCDate(), lastDay), date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds(), date.getUTCMilliseconds());
}

export function periodEndFrom(start: number, interval: BillingInterval): number {
  return addCalendarMonths(start, interval === "annual" ? 12 : 1);
}

export function annualUsageWindow(periodStart: number, at: number): { start: number; end: number } {
  const startDate = new Date(periodStart);
  const atDate = new Date(Math.max(at, periodStart));
  let monthOffset = (atDate.getUTCFullYear() - startDate.getUTCFullYear()) * 12 + atDate.getUTCMonth() - startDate.getUTCMonth();
  if (addCalendarMonths(periodStart, monthOffset) > at) monthOffset -= 1;
  const start = addCalendarMonths(periodStart, Math.max(0, monthOffset));
  return { start, end: addCalendarMonths(periodStart, Math.max(0, monthOffset) + 1) };
}
