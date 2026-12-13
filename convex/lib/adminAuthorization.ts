import { ConvexError } from "convex/values";
import { api } from "../_generated/api";
import { activeBrowserSession, activeIdentity, trustedIdentity, type IdentityCtx } from "./authorization";
import { sha256 } from "./crypto";

export const adminSessionMaxAge = 8 * 60 * 60_000;
const adminRecentMfa = 5 * 60_000;

function subjects(variable: "ADMIN_USER_IDS" | "ADMIN_DELETE_USER_IDS") {
  return new Set(
    (process.env[variable] ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
  );
}

export function adminAccessConfigured() {
  return subjects("ADMIN_USER_IDS").size > 0;
}

export function isAdminSubject(subject: string) {
  return subjects("ADMIN_USER_IDS").has(subject);
}

export function canDeleteAsAdmin(subject: string) {
  return isAdminSubject(subject) && subjects("ADMIN_DELETE_USER_IDS").has(subject);
}

export function adminTotpSecret(subject: string): string | null {
  let configured: unknown;
  try { configured = JSON.parse(process.env.ADMIN_TOTP_SECRETS ?? "{}"); }
  catch { return null; }
  if (!configured || typeof configured !== "object" || Array.isArray(configured) || !Object.hasOwn(configured, subject)) return null;
  const secrets = configured as Record<string, unknown>;
  const secret = secrets[subject];
  return typeof secret === "string" && /^[A-Z2-7]{32}$/.test(secret) && Object.values(secrets).filter((value) => value === secret).length === 1 ? secret : null;
}

export async function adminFactorFingerprint(subject: string) {
  const secret = adminTotpSecret(subject);
  return secret ? await sha256(secret) : null;
}

type AdminStatus = { isAdmin: boolean; configured: boolean; canDelete: boolean; needsMfa: boolean; needsSignIn: boolean; deletionFresh: boolean };

export async function adminStatus(ctx: IdentityCtx): Promise<AdminStatus> {
  if (!("db" in ctx)) return await ctx.runQuery(api.admin.access, {});
  const configured = adminAccessConfigured();
  const identity = await trustedIdentity(ctx);
  const denied = { configured, isAdmin: false, canDelete: false, needsMfa: false, needsSignIn: false, deletionFresh: false };
  if (!identity || !isAdminSubject(identity.subject)) return denied;
  const session = await activeBrowserSession(ctx, identity);
  if (!session) return denied;
  const now = Date.now();
  const needsSignIn = now - session.authenticatedAt >= adminSessionMaxAge;
  const verified = !needsSignIn && session.adminVerifiedAt !== undefined && session.adminFactorFingerprint !== undefined && session.adminFactorFingerprint === await adminFactorFingerprint(identity.subject);
  return { ...denied, needsSignIn, isAdmin: verified, needsMfa: !needsSignIn && !verified, canDelete: verified && canDeleteAsAdmin(identity.subject), deletionFresh: verified && now - (session.adminVerifiedAt ?? 0) < adminRecentMfa };
}

export async function requireAdmin(ctx: IdentityCtx, deletion = false) {
  const status = await adminStatus(ctx);
  if (!status.isAdmin || (deletion && !status.canDelete)) throw new ConvexError({ code: "ADMIN_FORBIDDEN" });
  if (deletion && !status.deletionFresh) throw new ConvexError({ code: "ADMIN_REVERIFY_REQUIRED" });
  const identity = await activeIdentity(ctx);
  if (!identity) throw new ConvexError({ code: "ADMIN_FORBIDDEN" });
  return identity;
}

export async function requireRecentBillingAdmin(ctx: IdentityCtx) {
  const identity = await requireAdmin(ctx);
  if (!(await adminStatus(ctx)).deletionFresh) throw new ConvexError({ code: "ADMIN_REVERIFY_REQUIRED" });
  return identity;
}
