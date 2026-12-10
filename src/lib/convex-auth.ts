import { exportJWK, importPKCS8, SignJWT } from "jose";
import { createPublicKey } from "node:crypto";

async function signingKey() {
  const encoded = process.env.AUTH_JWT_PRIVATE_KEY;
  if (!encoded) throw new Error("AUTH_BRIDGE_NOT_CONFIGURED");
  return importPKCS8(Buffer.from(encoded, "base64").toString("utf8"), "RS256");
}

export async function mintConvexToken(subject: string, claims?: {
  userId?: string;
  sessionId?: string;
  email?: string | null;
  emailVerified?: boolean;
  name?: string | null;
  image?: string | null;
}) {
  if (!/^(google|credentials):.+$/.test(subject)) throw new Error("INVALID_AUTH_SUBJECT");
  return signConvexToken(subject, {
    ...(claims?.userId ? { pipelixr_user_id: claims.userId } : {}),
    ...(claims?.sessionId ? { pipelixr_session_id: claims.sessionId } : {}),
    ...(claims?.email ? { email: claims.email } : {}),
    ...(claims?.emailVerified ? { email_verified: true } : {}),
    ...(claims?.name ? { name: claims.name } : {}),
    ...(claims?.image ? { picture: claims.image } : {}),
  }, "5m");
}

export function mintConvexServiceToken() {
  return signConvexToken("service:auth", {}, "1m");
}

async function signConvexToken(subject: string, payload: Record<string, unknown>, lifetime: string) {
  const issuer = process.env.AUTH_JWT_ISSUER;
  const kid = process.env.AUTH_JWT_KEY_ID;
  if (!issuer || !kid) throw new Error("AUTH_BRIDGE_NOT_CONFIGURED");
  return new SignJWT(payload).setProtectedHeader({ alg: "RS256", kid, typ: "JWT" }).setSubject(subject).setIssuer(issuer).setAudience("pipelixr").setIssuedAt().setExpirationTime(lifetime).sign(await signingKey());
}

export async function publicJwks() {
  const encoded = process.env.AUTH_JWT_PRIVATE_KEY;
  const kid = process.env.AUTH_JWT_KEY_ID;
  if (!encoded || !kid) throw new Error("AUTH_BRIDGE_NOT_CONFIGURED");
  const publicKey = createPublicKey(Buffer.from(encoded, "base64").toString("utf8"));
  const jwk = await exportJWK(publicKey);
  return { keys: [{ ...jwk, kid, alg: "RS256", use: "sig" }] };
}
