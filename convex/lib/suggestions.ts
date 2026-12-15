import { foundationPolicy } from "./policy";

export const SUGGESTION_VERSION = "suggestion-v1";
export const DEFAULT_FOLLOW_UP_TEMPLATE = "Hi {name}, thanks for your message. I saw your interest and wanted to check whether you still need help with this.";

// Zero-configuration defaults: a workspace that never opens the follow-up
// settings still gets a safe, on-brand message for each reason. `{business}` is
// rendered from the workspace name, so no setup prompt is required.
export const FOLLOW_UP_TEMPLATES = {
  buying_signal: "Hi {name}, it's {business}. Just checking in — is there anything else you'd like to know before you decide?",
  asked_no_order: "Hi {name}, it's {business}. I wanted to check whether you still need help deciding. Happy to help whenever you're ready.",
  awaiting_payment: "Hi {name}, it's {business}. Just checking whether you still need help completing your order.",
} as const;

export type FollowUpReason = "buying_signal" | "asked_no_order" | "awaiting_payment";

export function defaultFollowUpTemplate(reason: FollowUpReason): string {
  return FOLLOW_UP_TEMPLATES[reason];
}

// The same commercial-fact guard the reply pipeline applies. A follow-up is an
// autonomous outbound message, so it must never carry a price, payment detail,
// link, or figure the business did not verify.
export function containsCommercialClaim(value: string): boolean {
  const text = value.normalize("NFKC").replace(/[​-‍﻿]/g, "").toLowerCase();
  return /[₦$€£¥%]|\b(?:ngn|usd|gbp|eur|naira|kobo|dollars?|percent|prices?|pricing|pricelist|quote|costs?|discounts?|promo(?:tion)?|negotiat\w*|markups?|margin|wholesale|free (?:delivery|shipping)|last price|best price|how much|payment|pay(?:s|ing|stack)?|paid|unpaid|settled|transfers?|transactions?|credited|credit alert|deposits?|refunds?|bank|account number|receipts?|invoice|funds|cash|received (?:the|your) money|confirmed (?:the|your) order)\b|\b\d{1,3}(?:,\d{3})+\b|\b\d+(?:\.\d+)?\s*[km]\b|\b\d{8,}\b|(?:https?:\/\/|www\.)/u.test(text);
}

// What the assistant knows about the business without the owner writing a
// prompt. Falls back to the workspace name and industry.
export function deriveBusinessContext(business: { name: string; industry?: string; aiBusinessContext?: string }): string {
  const provided = business.aiBusinessContext?.trim();
  if (provided) return provided.slice(0, 300);
  const industry = business.industry?.trim();
  return `${business.name}${industry ? `, a ${industry} business` : " business"} serving customers on WhatsApp`.slice(0, 300);
}

export type SuggestionPolicy = {
  cooldownMinutes: number;
  dailyCap: number;
  workHoursEnabled: boolean;
  workHoursStart: number;
  workHoursEnd: number;
  quietHoursEnabled: boolean;
  quietHoursStart: number;
  quietHoursEnd: number;
};

type LocalParts = { year: number; month: number; day: number; hour: number; minute: number };

function localParts(timestamp: number, timezone: string): LocalParts {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(timestamp));
  const value = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value);
  return { year: value("year"), month: value("month"), day: value("day"), hour: value("hour"), minute: value("minute") };
}

function timezoneOffset(timestamp: number, timezone: string): number {
  const parts = localParts(timestamp, timezone);
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute) - Math.floor(timestamp / 60000) * 60000;
}

function localTimeToUtc(parts: LocalParts, timezone: string): number {
  const guess = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
  let timestamp = guess - timezoneOffset(guess, timezone);
  timestamp = guess - timezoneOffset(timestamp, timezone);
  return timestamp;
}

export function localDayBounds(timestamp: number, timezone: string): { start: number; end: number } {
  const parts = localParts(timestamp, timezone);
  const start = localTimeToUtc({ ...parts, hour: 0, minute: 0 }, timezone);
  const nextDate = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + 1));
  const end = localTimeToUtc({ year: nextDate.getUTCFullYear(), month: nextDate.getUTCMonth() + 1, day: nextDate.getUTCDate(), hour: 0, minute: 0 }, timezone);
  return { start, end };
}

function insideWindow(minute: number, start: number, end: number): boolean {
  if (start === end) return true;
  return start < end ? minute >= start && minute < end : minute >= start || minute < end;
}

export function isSuggestionTimeAllowed(timestamp: number, timezone: string, policy: SuggestionPolicy): boolean {
  const parts = localParts(timestamp, timezone);
  const minute = parts.hour * 60 + parts.minute;
  if (policy.workHoursEnabled && policy.workHoursStart !== policy.workHoursEnd && !insideWindow(minute, policy.workHoursStart, policy.workHoursEnd)) return false;
  if (policy.quietHoursEnabled && policy.quietHoursStart !== policy.quietHoursEnd && insideWindow(minute, policy.quietHoursStart, policy.quietHoursEnd)) return false;
  return true;
}

// Search minute boundaries rather than assuming a fixed UTC offset; this keeps
// configured timezones correct across offset changes without a timezone library.
export function nextAllowedSuggestionAt(timestamp: number, timezone: string, policy: SuggestionPolicy): number {
  let candidate = Math.ceil(timestamp / 60000) * 60000;
  for (let minute = 0; minute < 8 * 24 * 60; minute += 1, candidate += 60000) {
    if (isSuggestionTimeAllowed(candidate, timezone, policy)) return candidate;
  }
  throw new Error("NO_SUGGESTION_WINDOW");
}

function safeName(name: string | undefined): string {
  const normalized = name?.replace(/[{}[\]\r\n]/g, " ").replace(/\s+/g, " ").trim();
  return normalized && normalized.length <= 80 ? normalized : "there";
}

export function validateSuggestion(text: string): { safe: boolean; code: string | null } {
  const normalized = text.trim();
  if (normalized.length < 10 || normalized.length > foundationPolicy().suggestionMaxLength) return { safe: false, code: "INVALID_LENGTH" };
  if (/https?:\/\/|www\.|wa\.me/i.test(normalized)) return { safe: false, code: "URL_NOT_ALLOWED" };
  if (/[₦$£€]|\b(?:ngn|naira|dollars?|price|costs?)\b/i.test(normalized)) return { safe: false, code: "PRICE_CLAIM_NOT_ALLOWED" };
  if (/\b(?:discount|promo(?:tion)?|coupon|percent\s+off)\b|\d+\s*%/i.test(normalized)) return { safe: false, code: "DISCOUNT_NOT_ALLOWED" };
  if (/\b(?:in stock|out of stock|available|availability|only \d+ left)\b/i.test(normalized)) return { safe: false, code: "AVAILABILITY_NOT_ALLOWED" };
  if (/\b(?:account number|bank details?|payment link|paystack|flutterwave|transfer to)\b/i.test(normalized)) return { safe: false, code: "PAYMENT_DETAIL_NOT_ALLOWED" };
  if (/[{}]|\[[^\]]+\]/.test(normalized)) return { safe: false, code: "UNKNOWN_PLACEHOLDER" };
  return { safe: true, code: null };
}

export function renderSafeSuggestion(template: string | undefined, customerName: string | undefined, businessName = "our team"): { text: string; fallback: boolean; validationCode: string | null } {
  const safeBusiness = businessName.replace(/[{}[\]\r\n]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "our team";
  const render = (value: string) => value.replaceAll("{name}", safeName(customerName)).replaceAll("[Customer Name]", safeName(customerName)).replaceAll("{business}", safeBusiness).trim();
  const candidate = render(template?.trim() || DEFAULT_FOLLOW_UP_TEMPLATE);
  const validation = validateSuggestion(candidate);
  if (validation.safe) return { text: candidate, fallback: false, validationCode: null };
  const fallback = render(DEFAULT_FOLLOW_UP_TEMPLATE);
  return { text: fallback, fallback: true, validationCode: validation.code };
}
