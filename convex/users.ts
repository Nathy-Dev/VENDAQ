import { internalMutation, internalQuery, mutation, query } from "./_generated/server";
import { ConvexError, v } from "convex/values";
import { normalizeEmail } from "./lib/authentication";
import { activeBrowserSession, activeIdentity, trustedIdentity } from "./lib/authorization";
import { adminFactorFingerprint, adminSessionMaxAge, isAdminSubject } from "./lib/adminAuthorization";
import { foundationPolicy } from "./lib/policy";
import { internal } from "./_generated/api";
import type { QueryCtx, MutationCtx } from "./_generated/server";

const purpose = v.union(v.literal("signup"), v.literal("reset"));
const minute = 60_000;

async function credentialUser(ctx: QueryCtx | MutationCtx, email: string) {
  return await ctx.db.query("users").withIndex("by_google_subject_and_email", (index) => index.eq("googleSubject", undefined).eq("email", email)).unique();
}

export const sessionActive = query({
  args: {},
  returns: v.boolean(),
  handler: async (ctx): Promise<boolean> => (await activeIdentity(ctx)) !== null,
});

export const upsertGoogleUser = mutation({
  args: {},
  returns: v.id("users"),
  handler: async (ctx) => {
    const identity = await trustedIdentity(ctx);
    if (!identity) throw new ConvexError({ code: "UNAUTHENTICATED" });
    const googleSubject = identity.subject;
    if (!/^google:.+$/.test(googleSubject) || identity.email_verified !== true || !identity.email) {
      throw new ConvexError({ code: "UNVERIFIED_GOOGLE_IDENTITY" });
    }
    const existing = await ctx.db.query("users")
      .withIndex("by_google_subject_and_email", (index) => index.eq("googleSubject", googleSubject))
      .unique();
    const email = normalizeEmail(identity.email);
    const profile = {
      email,
      name: identity.name,
      image: typeof identity.picture === "string" ? identity.picture : undefined,
      emailVerified: (existing?.email === email ? existing.emailVerified : undefined) ?? Date.now(),
    };
    if (!existing) return await ctx.db.insert("users", { ...profile, googleSubject });
    await ctx.db.patch(existing._id, profile);
    return existing._id;
  },
});

export const getUserByEmail = internalQuery({
  args: { email: v.string() },
  returns: v.union(v.null(), v.object({ _id: v.id("users"), name: v.optional(v.string()), emailVerified: v.optional(v.number()), password: v.optional(v.string()), credentialVersion: v.optional(v.number()) })),
  handler: async (ctx, { email }) => {
    const user = await credentialUser(ctx, email);
    return user ? { _id: user._id, name: user.name, emailVerified: user.emailVerified, password: user.password, credentialVersion: user.credentialVersion } : null;
  },
});

export const consumeAuthAttempt = internalMutation({
  args: { operation: v.union(v.literal("login"), purpose, v.literal("complete"), v.literal("admin")), account: v.string(), source: v.string() }, returns: v.boolean(),
  handler: async (ctx, args) => {
    const policy = foundationPolicy();
    if (!/^[a-f0-9]{64}$/.test(args.account) || !/^[a-f0-9]{64}$/.test(args.source)) return false;
    const now = Date.now();
    const consume = async (key: string, limit: number, category: "source" | "account") => {
      const row = await ctx.db.query("authAttempts").withIndex("by_key", (builder) => builder.eq("key", key)).unique();
      const active = row && row.windowStart + policy.authWindowMs > now;
      const count = active ? row.count : 0;
      if (count > limit) return false;
      if (row) await ctx.db.patch(row._id, { count: count + 1, windowStart: active ? row.windowStart : now });
      else await ctx.db.insert("authAttempts", { key, count: 1, windowStart: now });
      if (count === limit) console.warn("auth_rate_limit_reached", { operation: args.operation, category });
      return count < limit;
    };
    const sourceKey = `${args.operation}:source:${args.source}`;
    if (!await consume(sourceKey, args.operation === "admin" ? 15 : policy.authSourceLimit, "source")) return false;
    const accountKey = `${args.operation}:account:${args.source}:${args.account}`;
    if (!await consume(accountKey, args.operation === "admin" ? 5 : policy.authAccountLimit, "account")) return false;
    if (args.operation === "login") return await consume(`login:target:${args.account}`, policy.authAccountLimit * 10, "account");
    return true;
  },
});

export const issueEmailChallenge = internalMutation({
  args: { email: v.string(), purpose, tokenHash: v.string(), sealedToken: v.string() }, returns: v.null(),
  handler: async (ctx, args) => {
    const user = await credentialUser(ctx, args.email);
    if (args.purpose === "signup" ? !!user : !user?.password) return null;
    const prior = await ctx.db.query("authEmailChallenges").withIndex("by_email_purpose", (index) => index.eq("email", args.email).eq("purpose", args.purpose)).unique();
    const now = Date.now();
    if (prior && now - prior.requestedAt < 2 * minute) return null;
    let challengeId;
    if (prior && prior.expiresAt > now && prior.userId === user?._id) {
      challengeId = prior._id;
      await ctx.db.patch(challengeId, { requestedAt: now });
    } else {
      if (prior) await ctx.db.delete(prior._id);
      challengeId = await ctx.db.insert("authEmailChallenges", { ...args, ...(user ? { userId: user._id } : {}), requestedAt: now, expiresAt: now + 30 * minute });
    }
    await ctx.scheduler.runAfter(0, internal.auth.sendAccountEmail, { challengeId, requestedAt: now });
    return null;
  },
});

export const emailDelivery = internalQuery({
  args: { challengeId: v.id("authEmailChallenges") },
  returns: v.union(v.null(), v.object({ email: v.string(), purpose, tokenHash: v.string(), sealedToken: v.string(), requestedAt: v.number() })),
  handler: async (ctx, { challengeId }) => {
    const row = await ctx.db.get(challengeId);
    if (!row || row.expiresAt <= Date.now()) return null;
    return { email: row.email, purpose: row.purpose, tokenHash: row.tokenHash, sealedToken: row.sealedToken, requestedAt: row.requestedAt };
  },
});

async function getChallenge(ctx: QueryCtx | MutationCtx, tokenHash: string, requestedPurpose: "signup" | "reset") {
  const row = await ctx.db.query("authEmailChallenges").withIndex("by_token", (index) => index.eq("tokenHash", tokenHash)).unique();
  return row && row.purpose === requestedPurpose && row.expiresAt > Date.now() ? row : null;
}

export const emailChallenge = internalQuery({
  args: { tokenHash: v.string(), purpose },
  returns: v.union(v.null(), v.object({ legacyPassword: v.union(v.null(), v.string()), credentialVersion: v.union(v.null(), v.number()) })),
  handler: async (ctx, args) => {
    const row = await getChallenge(ctx, args.tokenHash, args.purpose);
    if (!row) return null;
    if (row.purpose === "signup") return { legacyPassword: null, credentialVersion: null };
    const user = row.userId ? await ctx.db.get(row.userId) : null;
    if (!user?.password || user.googleSubject || user.email !== row.email) return null;
    return { legacyPassword: user.emailVerified ? null : user.password, credentialVersion: user.credentialVersion ?? 0 };
  },
});

export const consumeEmailChallenge = internalMutation({
  args: { tokenHash: v.string(), purpose, name: v.optional(v.string()), hashedPassword: v.string(), credentialVersion: v.optional(v.number()) }, returns: v.boolean(),
  handler: async (ctx, args) => {
    const row = await getChallenge(ctx, args.tokenHash, args.purpose);
    if (!row) return false;
    const user = await credentialUser(ctx, row.email);
    const now = Date.now();
    if (row.purpose === "signup") {
      if (user || !args.name) return false;
      await ctx.db.insert("users", { name: args.name, email: row.email, emailVerified: now, password: args.hashedPassword, credentialVersion: 1 });
    } else {
      if (!user?.password || user._id !== row.userId || (user.credentialVersion ?? 0) !== args.credentialVersion) return false;
      await ctx.db.patch(user._id, { password: args.hashedPassword, emailVerified: user.emailVerified ?? now, credentialVersion: (user.credentialVersion ?? 0) + 1 });
    }
    await ctx.db.delete(row._id);
    return true;
  },
});

export const openSession = mutation({
  args: { userId: v.id("users"), credentialVersion: v.number() }, returns: v.id("browserSessions"),
  handler: async (ctx, args) => {
    const identity = await trustedIdentity(ctx);
    const user = await ctx.db.get(args.userId);
    const valid = user && ((user.googleSubject && identity?.subject === user.googleSubject && identity.email_verified === true && identity.email?.trim().toLowerCase() === user.email)
      || (!user.googleSubject && identity?.subject === "service:auth" && user.emailVerified && user.password && (user.credentialVersion ?? 0) === args.credentialVersion));
    if (!user || !valid) throw new ConvexError({ code: "UNAUTHENTICATED" });
    const now = Date.now();
    return await ctx.db.insert("browserSessions", { userId: user._id, subject: user.googleSubject ?? `credentials:${user._id}`, credentialVersion: user.credentialVersion ?? 0, authenticatedAt: now, expiresAt: now + 7 * 24 * 60 * minute });
  },
});

export const endSession = mutation({
  args: { sessionId: v.id("browserSessions"), userId: v.id("users"), subject: v.string() }, returns: v.null(),
  handler: async (ctx, args) => {
    if ((await trustedIdentity(ctx))?.subject !== "service:auth") throw new ConvexError({ code: "UNAUTHENTICATED" });
    const session = await ctx.db.get(args.sessionId);
    if (session && session.userId === args.userId && session.subject === args.subject) await ctx.db.delete(session._id);
    return null;
  },
});

export const verifyAdminSession = internalMutation({
  args: { step: v.number(), fingerprint: v.string() }, returns: v.boolean(),
  handler: async (ctx, { step, fingerprint }) => {
    const identity = await trustedIdentity(ctx);
    if (!identity || !isAdminSubject(identity.subject)) return false;
    const session = await activeBrowserSession(ctx, identity);
    const now = Date.now();
    if (!session || now - session.authenticatedAt >= adminSessionMaxAge || fingerprint !== await adminFactorFingerprint(identity.subject)) return false;
    const prior = await ctx.db.query("adminFactors").withIndex("by_subject", (index) => index.eq("subject", identity.subject)).unique();
    if (prior && prior.lastStep >= step) return false;
    if (prior) await ctx.db.patch(prior._id, { lastStep: step });
    else await ctx.db.insert("adminFactors", { subject: identity.subject, lastStep: step });
    if (session.adminVerifiedAt === undefined) await ctx.scheduler.runAt(session.authenticatedAt + adminSessionMaxAge, internal.users.expireAdminSession, { sessionId: session._id });
    await ctx.db.patch(session._id, { adminVerifiedAt: now, adminFactorFingerprint: fingerprint });
    return true;
  },
});

export const expireAdminSession = internalMutation({
  args: { sessionId: v.id("browserSessions") }, returns: v.null(),
  handler: async (ctx, { sessionId }) => {
    const session = await ctx.db.get(sessionId);
    if (session?.adminVerifiedAt !== undefined && Date.now() - session.authenticatedAt >= adminSessionMaxAge) await ctx.db.patch(sessionId, { adminVerifiedAt: undefined, adminFactorFingerprint: undefined });
    return null;
  },
});
