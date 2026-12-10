import bcrypt from "bcryptjs";
import { describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { decryptSecret } from "../convex/lib/crypto";
import { POST } from "../src/app/api/auth/account-email/route";
import { authSource } from "../src/lib/auth-service";
import { authServiceIdentity, browserSession, createHarness, drain, syntheticAuthSource, type Harness } from "./harness";

const email = "seller@example.test";
const password = "long-synthetic-password";
const source = syntheticAuthSource;

async function emailLink(harness: Harness, purpose: "signup" | "reset") {
  await harness.withIdentity(authServiceIdentity).action(api.auth.requestEmail, { purpose, email, source });
  await drain(harness);
  const challenge = await harness.run((ctx) => ctx.db.query("authEmailChallenges").withIndex("by_email_purpose", (index) => index.eq("email", email).eq("purpose", purpose)).unique());
  if (!challenge) throw new Error("missing test email challenge");
  const token = await decryptSecret(challenge.sealedToken, `auth-email:${challenge.tokenHash}`);
  expect(JSON.stringify(challenge)).not.toContain(token);
  return token;
}

describe("password account emails", () => {
  it("sends branded signup mail and creates an account only after single-use proof", async () => {
    const harness = createHarness();
    const service = harness.withIdentity(authServiceIdentity);
    vi.stubEnv("RESEND_API_KEY", "test-only-email-key");
    vi.mocked(fetch).mockResolvedValue(Response.json({ id: "synthetic-email" }));
    await expect(harness.action(api.auth.requestEmail, { purpose: "signup", email, source })).rejects.toThrow("UNAUTHENTICATED");
    const token = await emailLink(harness, "signup");
    expect(await harness.run((ctx) => ctx.db.query("users").first())).toBeNull();
    const [url, options] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe("https://api.resend.com/emails");
    expect(new Headers(options?.headers).get("authorization")).toBe("Bearer test-only-email-key");
    expect(JSON.parse(String(options?.body))).toMatchObject({ from: "Pipelixr <verify@pipelixr.com>", to: [email], subject: "Verify your email for Pipelixr", text: expect.stringContaining(`https://auth.example.test/verify-email#token=${token}`), html: expect.stringContaining("The Pipelixr Team") });
    vi.useRealTimers();
    // Rebase this isolated fixture on real time once bcrypt's asynchronous work begins.
    await harness.run(async (ctx) => {
      const challenge = await ctx.db.query("authEmailChallenges").first();
      if (challenge) await ctx.db.patch(challenge._id, { expiresAt: Date.now() + 30 * 60_000 });
    });
    await expect(service.action(api.auth.completeEmail, { purpose: "reset", token, password, source })).resolves.toBe("invalid");
    await expect(service.action(api.auth.completeEmail, { purpose: "signup", token, name: "Private Seller", password, source })).resolves.toBe("complete");
    await expect(service.action(api.auth.completeEmail, { purpose: "signup", token, name: "Private Seller", password, source })).resolves.toBe("invalid");
    const user = await harness.run((ctx) => ctx.db.query("users").first());
    expect(user).toMatchObject({ email, emailVerified: expect.any(Number), credentialVersion: 1 });
    expect(user?.password).not.toBe(password);
    expect(await harness.action(api.auth.verifyUser, { email, password, source })).toBeNull();
    expect(await service.action(api.auth.verifyUser, { email, password, source })).toMatchObject({ id: user?._id });
  });

  it("requires an older user's original password and rejects expired links", async () => {
    const harness = createHarness();
    const service = harness.withIdentity(authServiceIdentity);
    await harness.run((ctx) => ctx.db.insert("users", { email, name: "Original owner", password: bcrypt.hashSync(password, 4) }));
    const token = await emailLink(harness, "reset");
    const attempt = { purpose: "reset" as const, token, password: "new-synthetic-password", source };
    expect(await service.action(api.auth.completeEmail, attempt)).toBe("current_password_required");
    vi.setSystemTime(Date.now() + 30 * 60_000 + 1);
    expect(await service.action(api.auth.completeEmail, { ...attempt, currentPassword: password })).toBe("invalid");
    expect(await harness.run((ctx) => ctx.db.query("users").first())).not.toHaveProperty("emailVerified");
    await harness.mutation(internal.maintenance.sweep, {});
    expect(await harness.run((ctx) => ctx.db.query("authEmailChallenges").first())).toBeNull();
  });

  it("verifies an older password account without changing its account identity", async () => {
    vi.useRealTimers();
    const harness = createHarness();
    const service = harness.withIdentity(authServiceIdentity);
    const userId = await harness.run((ctx) => ctx.db.insert("users", { email, name: "Original owner", password: bcrypt.hashSync(password, 4) }));
    const businessId = await harness.run((ctx) => ctx.db.insert("businesses", { ownerId: `credentials:${userId}`, name: "Existing workspace", foundationVersion: 1, whatsappStatus: "disconnected", onboardingStep: 0 }));
    expect(await service.action(api.auth.verifyUser, { email, password, source })).toBeNull();
    await service.action(api.auth.requestEmail, { purpose: "reset", email, source });
    const challenge = await harness.run((ctx) => ctx.db.query("authEmailChallenges").first());
    if (!challenge) throw new Error("missing legacy account challenge");
    const token = await decryptSecret(challenge.sealedToken, `auth-email:${challenge.tokenHash}`);
    const attempt = { purpose: "reset" as const, token, password: "replacement-test-password", source };
    expect(await service.action(api.auth.completeEmail, { ...attempt, currentPassword: "incorrect-test-password" })).toBe("current_password_required");
    expect(await service.action(api.auth.completeEmail, { ...attempt, currentPassword: password })).toBe("complete");
    expect(await service.action(api.auth.verifyUser, { email, password: attempt.password, source })).toMatchObject({ id: userId, credentialVersion: 1 });
    expect(await harness.run((ctx) => ctx.db.get(businessId))).toMatchObject({ ownerId: `credentials:${userId}` });
    await harness.finishInProgressScheduledFunctions();
  });

  it("revokes every old session on a password reset and one browser session on sign-out", async () => {
    vi.useRealTimers();
    const harness = createHarness();
    const userId = await harness.run((ctx) => ctx.db.insert("users", { email, password: bcrypt.hashSync(password, 4), emailVerified: Date.now() }));
    const identity = { ...authServiceIdentity, subject: `credentials:${userId}` };
    const first = await browserSession(harness, identity, userId);
    const second = await browserSession(harness, identity, userId);
    const service = harness.withIdentity(authServiceIdentity);
    await service.mutation(api.users.endSession, { userId, sessionId: first.sessionId, subject: identity.subject });
    expect(await first.client.query(api.users.sessionActive, {})).toBe(false);
    expect(await second.client.query(api.users.sessionActive, {})).toBe(true);
    await service.action(api.auth.requestEmail, { purpose: "reset", email, source });
    const challenge = await harness.run((ctx) => ctx.db.query("authEmailChallenges").first());
    if (!challenge) throw new Error("missing test reset challenge");
    const token = await decryptSecret(challenge.sealedToken, `auth-email:${challenge.tokenHash}`);
    expect(await service.action(api.auth.completeEmail, { purpose: "reset", token, password: "new-synthetic-password", source })).toBe("complete");
    expect(await second.client.query(api.users.sessionActive, {})).toBe(false);
    await expect(browserSession(harness, identity, userId)).rejects.toThrow("UNAUTHENTICATED");
    expect(await (await browserSession(harness, identity, userId, 1)).client.query(api.users.sessionActive, {})).toBe(true);
    await harness.finishInProgressScheduledFunctions();
  });

  it("rejects mismatched origins, untrusted source headers, and oversized requests", async () => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("AUTH_SECRET", "synthetic-request-source-key");
    const endpoint = "https://auth.example.test/api/auth/account-email";
    const request = (headers: Record<string, string>, body = "{}") => new Request(endpoint, { method: "POST", headers: { "content-type": "application/json", ...headers }, body });
    expect((await POST(request({ origin: "https://unrelated.example.test" }))).status).toBe(403);
    expect((await POST(request({ origin: "https://auth.example.test", "x-forwarded-for": "192.0.2.5" }))).status).toBe(503);
    const headers = { origin: "https://auth.example.test", "x-vercel-forwarded-for": "192.0.2.5" };
    expect((await POST(request(headers, " ".repeat(4_500)))).status).toBe(400);
    expect(authSource(request(headers))).toMatch(/^[a-f0-9]{64}$/);
    expect(authSource(request({ ...headers, "x-vercel-forwarded-for": "192.0.2.5, 192.0.2.6" }))).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});
