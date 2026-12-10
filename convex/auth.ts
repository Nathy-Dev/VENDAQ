"use node";

import { action, internalAction } from "./_generated/server";
import { ConvexError, v } from "convex/values";
import bcrypt from "bcryptjs";
import { internal } from "./_generated/api";
import { normalizeEmail, validatePassword } from "./lib/authentication";
import { decryptSecret, encryptSecret, identityDigest, randomToken, sha256 } from "./lib/crypto";
import { activeIdentity, trustedIdentity } from "./lib/authorization";
import { adminTotpSecret, isAdminSubject } from "./lib/adminAuthorization";
import { matchingTotpStep } from "./lib/totp";
import { sendBrandedEmail } from "./lib/authEmail";

const purpose = v.union(v.literal("signup"), v.literal("reset"));
const dummyHash = "$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy";

export const verifyUser = action({
  args: { email: v.string(), password: v.string(), source: v.string() },
  returns: v.union(v.null(), v.object({ id: v.id("users"), name: v.union(v.string(), v.null()), email: v.string(), credentialVersion: v.number() })),
  handler: async (ctx, args): Promise<{ id: import("./_generated/dataModel").Id<"users">; name: string | null; email: string; credentialVersion: number } | null> => {
    if ((await trustedIdentity(ctx))?.subject !== "service:auth") return null;
    let email: string;
    try {
      email = normalizeEmail(args.email);
      validatePassword(args.password, false);
    } catch { return null; }
    const allowed = await ctx.runMutation(internal.users.consumeAuthAttempt, { operation: "login", account: await identityDigest("auth:email", email), source: args.source });
    if (!allowed) return null;
    const user = await ctx.runQuery(internal.users.getUserByEmail, { email });
    const matches = await bcrypt.compare(args.password, user?.password ?? dummyHash);
    if (!matches || !user?.password || !user.emailVerified) return null;
    return { id: user._id, name: user.name ?? null, email, credentialVersion: user.credentialVersion ?? 0 };
  },
});

export const requestEmail = action({
  args: { purpose, email: v.string(), source: v.string() }, returns: v.null(),
  handler: async (ctx, args) => {
    if ((await trustedIdentity(ctx))?.subject !== "service:auth") throw new ConvexError({ code: "UNAUTHENTICATED" });
    const email = normalizeEmail(args.email);
    if (!await ctx.runMutation(internal.users.consumeAuthAttempt, { operation: args.purpose, account: await identityDigest("auth:email", email), source: args.source })) return null;
    const token = randomToken();
    const tokenHash = await sha256(token);
    const sealedToken = await encryptSecret(token, `auth-email:${tokenHash}`);
    await ctx.runMutation(internal.users.issueEmailChallenge, { email, purpose: args.purpose, tokenHash, sealedToken });
    return null;
  },
});

export const completeEmail = action({
  args: { purpose, token: v.string(), password: v.string(), name: v.optional(v.string()), currentPassword: v.optional(v.string()), source: v.string() },
  returns: v.union(v.literal("complete"), v.literal("invalid"), v.literal("current_password_required")),
  handler: async (ctx, args): Promise<"complete" | "invalid" | "current_password_required"> => {
    if ((await trustedIdentity(ctx))?.subject !== "service:auth") return "invalid";
    if (!/^[\w-]{43}$/.test(args.token)) return "invalid";
    try { validatePassword(args.password, true); } catch { return "invalid"; }
    const name = args.name?.trim();
    if (args.purpose === "signup" && (!name || name.length < 2 || name.length > 100)) return "invalid";
    const tokenHash = await sha256(args.token);
    if (!await ctx.runMutation(internal.users.consumeAuthAttempt, { operation: "complete", account: tokenHash, source: args.source })) return "invalid";
    const proof = await ctx.runQuery(internal.users.emailChallenge, { tokenHash, purpose: args.purpose });
    if (!proof) return "invalid";
    if (proof.legacyPassword) {
      if (!args.currentPassword) return "current_password_required";
      try { validatePassword(args.currentPassword, false); } catch { return "current_password_required"; }
      if (!await bcrypt.compare(args.currentPassword, proof.legacyPassword)) return "current_password_required";
    }
    const hashedPassword = await bcrypt.hash(args.password, 10);
    return await ctx.runMutation(internal.users.consumeEmailChallenge, { tokenHash, purpose: args.purpose, hashedPassword, ...(name ? { name } : {}), ...(proof.credentialVersion !== null ? { credentialVersion: proof.credentialVersion } : {}) }) ? "complete" : "invalid";
  },
});

export const sendAccountEmail = internalAction({
  args: { challengeId: v.id("authEmailChallenges"), requestedAt: v.number() }, returns: v.null(),
  handler: async (ctx, args) => {
    const challenge = await ctx.runQuery(internal.users.emailDelivery, { challengeId: args.challengeId });
    if (!challenge || challenge.requestedAt !== args.requestedAt) return null;
    try {
      const token = await decryptSecret(challenge.sealedToken, `auth-email:${challenge.tokenHash}`);
      await sendBrandedEmail({ email: challenge.email, purpose: challenge.purpose, token, deliveryId: `${args.challengeId}/${args.requestedAt}` });
    } catch {
      console.error("account_email_delivery_failed");
    }
    return null;
  },
});

export const verifyAdmin = action({
  args: { code: v.string() }, returns: v.boolean(),
  handler: async (ctx, { code }): Promise<boolean> => {
    const identity = await activeIdentity(ctx);
    if (!identity || !isAdminSubject(identity.subject) || !/^\d{6}$/.test(code)) return false;
    const account = await sha256(identity.subject);
    if (!await ctx.runMutation(internal.users.consumeAuthAttempt, { operation: "admin", account, source: account })) return false;
    const secret = adminTotpSecret(identity.subject);
    if (!secret) return false;
    const step = matchingTotpStep(secret, code, Date.now());
    return step !== null && await ctx.runMutation(internal.users.verifyAdminSession, { step, fingerprint: await sha256(secret) });
  },
});
