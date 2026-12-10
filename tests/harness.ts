/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { vi } from "vitest";
import schema from "../convex/schema";
import { api } from "../convex/_generated/api";
import { encryptSecret, sha256 } from "../convex/lib/crypto";
import { createHmac } from "node:crypto";
import type { Id } from "../convex/_generated/dataModel";

// Include generated JS modules so convex-test discovers the real function root.
const modules = import.meta.glob("../convex/**/*.*s");
export const createHarness = () => convexTest(schema, modules);
export type Harness = ReturnType<typeof createHarness>;

export const authServiceIdentity = { subject: "service:auth", issuer: "https://auth.example.test" };
export const syntheticAuthSource = "a".repeat(64);

export async function browserSession(harness: Harness, identity: { subject: string; issuer: string; email?: string; email_verified?: boolean }, userId: Id<"users">, credentialVersion = 0) {
  const sessionId = await harness.withIdentity(identity.subject.startsWith("google:") ? identity : authServiceIdentity).mutation(api.users.openSession, { userId, credentialVersion });
  return { sessionId, client: harness.withIdentity({ ...identity, pipelixr_user_id: userId, pipelixr_session_id: sessionId }) };
}

export async function registeredGoogle(harness: Harness, label: string) {
  const identity = { subject: `google:${label}`, issuer: authServiceIdentity.issuer, email: `${label}@example.test`, email_verified: true };
  const userId = await harness.withIdentity(identity).mutation(api.users.upsertGoogleUser, {});
  return (await browserSession(harness, identity, userId)).client;
}

export const syntheticAdminSecret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

export function adminCode(at = Date.now(), key = "12345678901234567890") {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const digest = createHmac("sha1", key).update(counter).digest();
  const offset = digest[digest.length - 1] & 15;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

export async function tenant(harness: Harness, label = "seller-one") {
  const owner = await registeredGoogle(harness, label);
  const businessId = await owner.mutation(api.foundation.createBusiness, { name: label });
  const token = `synthetic-token-${label}`;
  const tokenHash = await sha256(token);
  const tokenCiphertext = await encryptSecret(token, `business:${businessId}:session-token`);
  const instanceId = `synthetic-instance-${label}`;
  const sessionId = await harness.run((ctx) => ctx.db.insert("whatsappSessions", {
    businessId, instanceName: `pipelixr-${businessId}`, providerInstanceId: instanceId,
    generation: 1, state: "connected", tokenHash, tokenCiphertext,
    disclosureVersion: "phase-1-2026-10-27", consentAt: Date.now() - 1000,
    createdAt: Date.now(), updatedAt: Date.now(), nextHealthAt: Date.now() + 86400000,
  }));
  return { owner, businessId, token, tokenHash, tokenCiphertext, instanceId, sessionId };
}

export async function aiTenant(harness: Harness, label?: string) {
  const source = await tenant(harness, label);
  await source.owner.mutation(api.businessProfile.setAssistantEnabled, { businessId: source.businessId, enabled: true });
  vi.setSystemTime(Date.now() + 1);
  return source;
}

export function message(source: Awaited<ReturnType<typeof tenant>>, options: {
  id?: string; chat?: string; content?: Record<string, unknown>; fromMe?: boolean; at?: number; name?: string; info?: Record<string, unknown>; data?: Record<string, unknown>;
} = {}) {
  return {
    event: options.fromMe ? "SendMessage" : "Message", instanceId: source.instanceId, instanceToken: source.token,
    data: {
      Info: { ID: options.id ?? "message-1", Chat: options.chat ?? "2348000000001@s.whatsapp.net", IsFromMe: options.fromMe ?? false, IsGroup: false, PushName: options.name ?? "Synthetic Buyer", Timestamp: new Date(options.at ?? Date.now()).toISOString(), ...options.info },
      Message: options.content ?? { conversation: "How much for this one?" },
      ...options.data,
    },
  };
}

export function webhook(harness: Harness, body: unknown) {
  return harness.fetch("/api/webhook/evolution", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}

export async function drain(harness: Harness) {
  await harness.finishAllScheduledFunctions(() => vi.runAllTimers());
}
