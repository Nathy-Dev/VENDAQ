export type WorkspaceScreen = "overview" | "inbox" | "actions" | "settings" | "profile" | "billing" | "setup" | "connect";
export type LaunchOnboardingStage = "connection" | "business_ai" | "groups";
export type ActionsTab = "operations" | "appointments" | "queue" | "orders" | "revenue";

export function launchOnboardingStage(workspace: { state: string; hasBusinessSystemPrompt: boolean }): LaunchOnboardingStage {
  if (workspace.state !== "connected") return "connection";
  return workspace.hasBusinessSystemPrompt ? "groups" : "business_ai";
}

export function actionsTabFromParam(value: string | null): ActionsTab {
  return value === "appointments" || value === "queue" || value === "orders" || value === "revenue" || value === "operations" ? value : "operations";
}

export function actionReasonLabel(reason: string): string {
  if (reason === "awaiting_payment") return "Payment reminder";
  if (reason === "buying_signal") return "Buying signal";
  if (reason === "asked_no_order") return "Quiet inquiry";
  return "Follow-up";
}

export const adminSections = {
  overview: "Overview", learning: "Learning", businesses: "Businesses", operations: "Operations", billing: "Billing",
} as const;

export const billingSupportHref = "/settings?section=support&topic=billing";

// `/status` is an intentional stub while Status-to-Cash is disabled
// (`STATUS_TO_CASH_ENABLED`), so it is not a valid post-sign-in return path.
const workspacePaths = new Set(["/dashboard", "/onboarding", "/onboarding/connect", "/pipeline", "/revenue", "/settings", "/profile", "/billing", "/admin", ...Object.keys(adminSections).map((section) => `/admin/${section}`)]);

export function workspaceDestination(value: string | undefined): string {
  if (!value || value.length > 2048 || !value.startsWith("/") || /^\/[/\\]/.test(value)) return "/dashboard";
  const origin = "https://workspace.invalid";
  const target = new URL(value, origin);
  if (target.origin !== origin || !workspacePaths.has(target.pathname)) return "/dashboard";
  return `${target.pathname}${target.search}`;
}

export function formatMoney(amount: number): string {
  return new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN", maximumFractionDigits: 0 }).format(amount);
}

export function formatDate(timestamp: number, timezone = "Africa/Lagos"): string {
  return new Intl.DateTimeFormat("en-NG", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: timezone }).format(timestamp);
}

export function titleCase(value: string): string {
  return value.replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase());
}

export function displayIdentity(identity: string, isGroup = false): string {
  if (isGroup) return "WhatsApp group";
  const phone = /^(\d+)@s\.whatsapp\.net$/.exec(identity)?.[1];
  return phone ? `+${phone}` : "Private WhatsApp identity";
}

export function whatsappLink(identity: string, isGroup = false): string | null {
  if (isGroup) return null;
  const phone = /^(\d+)@s\.whatsapp\.net$/.exec(identity)?.[1];
  return phone ? `https://wa.me/${phone}` : null;
}

export function initials(name: string): string {
  return name.trim().split(/\s+/).slice(0, 2).map((part) => part[0] ?? "").join("").toUpperCase() || "?";
}

/* ── Chat dates and avatars (shared by Inbox and Overview) ── */

const dateTimeCache = new Map<string, Intl.DateTimeFormat>();

function dateTimeFormat(locale: string, timeZone: string, options: Intl.DateTimeFormatOptions) {
  const key = `${locale}|${timeZone}|${JSON.stringify(options)}`;
  let formatter = dateTimeCache.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, { ...options, timeZone });
    dateTimeCache.set(key, formatter);
  }
  return formatter;
}

export function dayStamp(timestamp: number, timeZone: string) {
  return dateTimeFormat("en-CA", timeZone, { year: "numeric", month: "2-digit", day: "2-digit" }).format(timestamp);
}

export function timeOf(timestamp: number, timeZone: string) {
  return dateTimeFormat("en-NG", timeZone, { hour: "numeric", minute: "2-digit" }).format(timestamp);
}

export function chatListTime(timestamp: number, timeZone: string) {
  const now = Date.now();
  const day = dayStamp(timestamp, timeZone);
  if (day === dayStamp(now, timeZone)) return timeOf(timestamp, timeZone);
  if (day === dayStamp(now - 86_400_000, timeZone)) return "Yesterday";
  if (now - timestamp < 6 * 86_400_000) return dateTimeFormat("en-NG", timeZone, { weekday: "short" }).format(timestamp);
  const sameYear = new Date(timestamp).getFullYear() === new Date(now).getFullYear();
  return dateTimeFormat("en-NG", timeZone, { day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) }).format(timestamp);
}

export function dayLabel(timestamp: number, timeZone: string) {
  const now = Date.now();
  const day = dayStamp(timestamp, timeZone);
  if (day === dayStamp(now, timeZone)) return "Today";
  if (day === dayStamp(now - 86_400_000, timeZone)) return "Yesterday";
  const sameYear = new Date(timestamp).getFullYear() === new Date(now).getFullYear();
  return dateTimeFormat("en-NG", timeZone, { weekday: "long", day: "numeric", month: "long", ...(sameYear ? {} : { year: "numeric" }) }).format(timestamp);
}

export const avatarTones = ["mint", "sand", "sky", "rose", "lilac"] as const;
export type AvatarTone = (typeof avatarTones)[number];

export function avatarTone(name: string): AvatarTone {
  let hash = 0;
  for (const character of name) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  return avatarTones[hash % avatarTones.length];
}
