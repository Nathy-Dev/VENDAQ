import { describe, expect, it, vi } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import { createLocalJWKSet, jwtVerify } from "jose";
import { NextRequest } from "next/server";
import { api, internal } from "../convex/_generated/api";
import { encryptSecret, decryptSecret, identityDigest } from "../convex/lib/crypto";
import { providerRequest } from "../convex/lib/evolution";
import { normalizeEmail, validatePassword } from "../convex/lib/authentication";
import { mintConvexToken, publicJwks } from "../src/lib/convex-auth";
import { createHarness, syntheticAuthSource } from "./harness";
import { POST as disabledWorker } from "../src/app/api/worker/route";
import { proxy } from "../src/proxy";

describe("foundation security invariants", () => {
  it("encrypts with random nonces, tenant-bound AAD, integrity and key-version rotation", async () => {
    const encrypted = await encryptSecret("synthetic-secret", "tenant:one");
    expect(encrypted).not.toContain("synthetic-secret");
    expect(await encryptSecret("synthetic-secret", "tenant:one")).not.toBe(encrypted);
    expect(await decryptSecret(encrypted, "tenant:one")).toBe("synthetic-secret");
    await expect(decryptSecret(encrypted, "tenant:two")).rejects.toThrow();
    await expect(decryptSecret(`${encrypted.slice(0, -6)}AAAAAA`, "tenant:one")).rejects.toThrow();
    vi.stubEnv("SESSION_ENCRYPTION_KEYS", JSON.stringify({ test: Buffer.alloc(32, 7).toString("base64"), rotated: Buffer.alloc(32, 8).toString("base64") }));
    vi.stubEnv("SESSION_ENCRYPTION_KEY_VERSION", "rotated");
    expect(await decryptSecret(encrypted, "tenant:one")).toBe("synthetic-secret");
    expect(await encryptSecret("new-secret", "tenant:one")).toMatch(/^rotated\./);
    expect(await identityDigest("one", "123@lid")).not.toBe(await identityDigest("two", "123@lid"));
  });

  it("signs short-lived canonical subjects and exposes only public JWKS fields", async () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    vi.stubEnv("AUTH_JWT_PRIVATE_KEY", Buffer.from(privateKey.export({ type: "pkcs8", format: "pem" })).toString("base64"));
    vi.stubEnv("AUTH_JWT_KEY_ID", "synthetic-key");
    const keys = await publicJwks();
    expect(keys.keys[0]).not.toHaveProperty("d");
    expect(keys.keys[0]).not.toHaveProperty("p");
    const token = await mintConvexToken("google:seller-one");
    const verified = await jwtVerify(token, createLocalJWKSet(keys), { issuer: "https://auth.example.test", audience: "pipelixr", currentDate: new Date() });
    expect(verified.payload.sub).toBe("google:seller-one");
    expect(verified.payload.exp! - verified.payload.iat!).toBe(300);
    await expect(mintConvexToken("unverified-legacy-id")).rejects.toThrow();
    await expect(jwtVerify(token, createLocalJWKSet(keys), { audience: "other-product" })).rejects.toThrow();
  });

  it("normalizes credentials, rejects bcrypt truncation, and serializes auth limits", async () => {
    expect(normalizeEmail("  Seller@Example.test ")).toBe("seller@example.test");
    expect(normalizeEmail("seller.billing+shop@example.test")).toBe("seller.billing+shop@example.test");
    expect(() => normalizeEmail("seller..billing@example.test")).toThrow();
    expect(() => normalizeEmail("seller,billing@example.test")).toThrow();
    expect(() => normalizeEmail("seller@-example.test")).toThrow();
    expect(() => validatePassword("tiny", true)).toThrow();
    expect(() => validatePassword("💚".repeat(30), true)).toThrow();
    const harness = createHarness();
    const attempt = { operation: "login" as const, account: "b".repeat(64), source: syntheticAuthSource };
    const attempts = await Promise.all(Array.from({ length: 20 }, () => harness.mutation(internal.users.consumeAuthAttempt, attempt)));
    expect(attempts.filter(Boolean)).toHaveLength(10);
    expect(await harness.mutation(internal.users.consumeAuthAttempt, { ...attempt, source: "c".repeat(64) })).toBe(true);
    expect(await harness.mutation(internal.users.consumeAuthAttempt, { ...attempt, operation: "reset" })).toBe(true);
    vi.setSystemTime(Date.now() + 900001);
    expect(await harness.mutation(internal.users.consumeAuthAttempt, attempt)).toBe(true);
  });

  it("removes the legacy modules while keeping the worker endpoint disabled", async () => {
    expect(Object.keys(import.meta.glob("../convex/{ai,businesses,interactions,orders,pipeline,safeguards,whatsapp,test,temp_test}.ts"))).toEqual([]);
    expect((await createHarness().fetch("/api/worker", { method: "POST" })).status).toBe(410);
    expect(disabledWorker().status).toBe(410);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("sets a fresh script nonce and keeps third-party integrations off account pages", () => {
    const page = (path: string) => proxy(new NextRequest(`https://www.pipelixr.com${path}`));
    const verification = page("/verify-email");
    const csp = verification.headers.get("content-security-policy")!;
    const script = csp.split("; ").find((rule) => rule.startsWith("script-src"));
    expect(script).toMatch(/^script-src 'self' 'nonce-[A-Za-z0-9+/=]+'$/);
    expect(csp).toContain("frame-src 'none'");
    expect(csp).not.toContain("connect.facebook.net");
    expect(verification.headers.get("cache-control")).toBe("private, no-store");
    expect(verification.headers.get("referrer-policy")).toBe("no-referrer");
    expect(page("/verify-email").headers.get("content-security-policy")).not.toBe(csp);
    expect(page("/onboarding/connect").headers.get("content-security-policy")).toContain("https://connect.facebook.net");
    const settings = page("/settings").headers.get("content-security-policy")!;
    expect(settings.split("; ").find((rule) => rule.startsWith("connect-src"))).toContain("https://api.cloudinary.com");
    expect(page("/login").headers.get("content-security-policy")).not.toContain("https://api.cloudinary.com");
    expect(page("/settings").headers.get("cross-origin-opener-policy")).toBe("same-origin-allow-popups");
  });

  it("counts old connection credentials without exposing them and scrubs only those fields", async () => {
    const harness = createHarness();
    const businessId = await harness.run((ctx) => ctx.db.insert("businesses", { name: "Legacy seller", ownerId: "legacy", whatsappStatus: "connected", onboardingStep: 3, connectionDetails: { token: "legacy-fixture" }, qrCode: "synthetic-qr", pairingCode: "synthetic-code" }));
    expect(await harness.mutation(internal.migrations.scrubLegacyCredentials, { dryRun: true })).toMatchObject({ affected: 1, complete: true });
    expect(await harness.run((ctx) => ctx.db.get(businessId))).toHaveProperty("connectionDetails");
    expect(await harness.mutation(internal.migrations.scrubLegacyCredentials, { dryRun: false })).toMatchObject({ affected: 1 });
    const after = await harness.run((ctx) => ctx.db.get(businessId));
    expect(after).toMatchObject({ name: "Legacy seller", whatsappStatus: "connected" });
    expect(after).not.toHaveProperty("connectionDetails");
    expect(after).not.toHaveProperty("qrCode");
    expect(after).not.toHaveProperty("pairingCode");
    expect(await harness.query(api.users.sessionActive, {})).toBe(false);
  });

  it("cleans retired authentication records without deleting the user or current browser session", async () => {
    const harness = createHarness();
    const { userId, accountId, sessionId } = await harness.run(async (ctx) => {
      const userId = await ctx.db.insert("users", { email: "legacy@example.test", googleSubject: "google:legacy" });
      const accountId = await ctx.db.insert("accounts", { userId, type: "oauth", provider: "google", providerAccountId: "legacy", refresh_token: "synthetic-old-refresh", access_token: "synthetic-old-access", id_token: "synthetic-old-id" });
      await ctx.db.insert("sessions", { userId, expires: Date.now() + 60_000, sessionToken: "synthetic-old-session" });
      await ctx.db.insert("verificationTokens", { identifier: "legacy@example.test", token: "synthetic-old-link", expires: Date.now() + 60_000 });
      const sessionId = await ctx.db.insert("browserSessions", { userId, subject: "google:legacy", credentialVersion: 0, authenticatedAt: Date.now(), expiresAt: Date.now() + 60_000 });
      return { userId, accountId, sessionId };
    });
    for (const scope of ["accounts", "sessions", "verificationTokens"] as const) {
      expect(await harness.mutation(internal.migrations.scrubOldSecurityData, { scope, dryRun: true })).toMatchObject({ affected: 1, complete: true });
      expect(await harness.mutation(internal.migrations.scrubOldSecurityData, { scope, dryRun: false })).toMatchObject({ affected: 1, complete: true });
      expect(await harness.mutation(internal.migrations.scrubOldSecurityData, { scope, dryRun: true })).toMatchObject({ affected: 0, complete: true });
    }
    const account = await harness.run((ctx) => ctx.db.get(accountId));
    expect(account).toMatchObject({ userId, providerAccountId: "legacy" });
    for (const field of ["access_token", "refresh_token", "id_token"]) expect(account).not.toHaveProperty(field);
    expect(await harness.run((ctx) => ctx.db.get(userId))).not.toBeNull();
    expect(await harness.run((ctx) => ctx.db.get(sessionId))).not.toBeNull();
  });

  it.each(["/send/text", "/send/image", "/send/media", "/message/read", "/message/react", "/chat/presence", "/group/send", "/instance/delete"])("denies %s regardless of provider enablement", async (path) => {
    vi.stubEnv("FOUNDATION_PROVIDER_ENABLED", "true");
    await expect(providerRequest("POST", path)).rejects.toThrow("OUTBOUND_DISABLED");
    expect(fetch).not.toHaveBeenCalled();
  });
});
