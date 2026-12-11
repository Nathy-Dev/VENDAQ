export type WorkspaceScreen = "overview" | "inbox" | "actions" | "settings" | "profile" | "billing" | "setup" | "connect";
export type LaunchOnboardingStage = "connection" | "business_ai" | "groups";

export function launchOnboardingStage(workspace: { state: string; hasBusinessSystemPrompt: boolean }): LaunchOnboardingStage {
  if (workspace.state !== "connected") return "connection";
  return workspace.hasBusinessSystemPrompt ? "groups" : "business_ai";
}

export const adminSections = {
  overview: "Overview", learning: "Learning", businesses: "Businesses", operations: "Operations", billing: "Billing",
} as const;

export const billingSupportHref = "/settings?section=support&topic=billing";

const workspacePaths = new Set(["/dashboard", "/onboarding", "/onboarding/connect", "/pipeline", "/status", "/revenue", "/settings", "/profile", "/billing", "/admin", ...Object.keys(adminSections).map((section) => `/admin/${section}`)]);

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
