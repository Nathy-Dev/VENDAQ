import { ConvexError } from "convex/values";
import type { UserIdentity } from "convex/server";
import { api } from "../_generated/api";
import type { ActionCtx, QueryCtx, MutationCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { workspaceIsReadOnly } from "./billingAccess";

export type IdentityCtx = Pick<QueryCtx, "auth" | "db"> | Pick<ActionCtx, "auth" | "runQuery">;

export async function trustedIdentity(ctx: Pick<QueryCtx, "auth">): Promise<UserIdentity | null> {
  const identity = await ctx.auth.getUserIdentity();
  const issuer = process.env.AUTH_JWT_ISSUER;
  return issuer && identity?.issuer === issuer && identity.subject ? identity : null;
}

export async function activeIdentity(ctx: IdentityCtx): Promise<UserIdentity | null> {
  const identity = await trustedIdentity(ctx);
  if (!identity || typeof identity.pipelixr_user_id !== "string" || typeof identity.pipelixr_session_id !== "string") return null;
  if (!("db" in ctx)) return await ctx.runQuery(api.users.sessionActive, {}) ? identity : null;

  return await activeBrowserSession(ctx, identity) ? identity : null;
}

export async function activeBrowserSession(ctx: Pick<QueryCtx, "db">, identity: UserIdentity) {
  if (typeof identity.pipelixr_user_id !== "string" || typeof identity.pipelixr_session_id !== "string") return null;
  const userId = ctx.db.normalizeId("users", identity.pipelixr_user_id);
  const sessionId = ctx.db.normalizeId("browserSessions", identity.pipelixr_session_id);
  const session = sessionId ? await ctx.db.get(sessionId) : null;
  if (!session || session.expiresAt <= Date.now() || session.userId !== userId || session.subject !== identity.subject) return null;
  const user = userId ? await ctx.db.get(userId) : null;
  if (!user || (user.credentialVersion ?? 0) !== session.credentialVersion) return null;
  if (identity.subject.startsWith("google:")) {
    return user.googleSubject === identity.subject ? session : null;
  }
  return !user.googleSubject && user.password && user.emailVerified && identity.subject === `credentials:${user._id}` ? session : null;
}

export async function requireIdentity(ctx: IdentityCtx) {
  const identity = await activeIdentity(ctx);
  if (!identity) throw new ConvexError({ code: "UNAUTHENTICATED" });
  return identity;
}

export async function requireBusiness(ctx: QueryCtx | MutationCtx, businessId: Id<"businesses">, options?: { allowReadOnly?: boolean }) {
  const identity = await requireIdentity(ctx);
  const business = await ctx.db.get(businessId);
  if (!business || business.ownerId !== identity.subject || business.foundationVersion !== 1) {
    throw new ConvexError({ code: "NOT_FOUND" });
  }
  if (options?.allowReadOnly === false || ("scheduler" in ctx && !options?.allowReadOnly)) {
    if (await workspaceIsReadOnly(ctx, businessId)) throw new ConvexError({ code: "BILLING_READ_ONLY" });
  }
  return business;
}
