import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import { ConvexHttpClient } from "convex/browser";
import { mintConvexServiceToken } from "./convex-auth";

export function authClient(token: string) {
  const deploymentUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
  if (!deploymentUrl) throw new Error("AUTH_SERVICE_UNAVAILABLE");
  return new ConvexHttpClient(deploymentUrl, {
    auth: token,
    fetch: (input, init) => fetch(input, { ...init, cache: "no-store", signal: AbortSignal.timeout(10_000) }),
  });
}

export async function authService() {
  return authClient(await mintConvexServiceToken());
}

export function authSource(request: Request): string | null {
  const secret = process.env.AUTH_SECRET;
  if (!secret) return null;
  const header = process.env.VERCEL === "1" ? "x-vercel-forwarded-for" : process.env.AUTH_TRUSTED_IP_HEADER;
  const ip = header ? request.headers.get(header)?.trim() : process.env.NODE_ENV === "production" ? undefined : "127.0.0.1";
  if (!ip || !isIP(ip)) return null;
  const canonical = isIP(ip) === 6 ? new URL(`http://[${ip}]`).hostname : ip;
  return createHmac("sha256", secret).update(`auth-source:${canonical}`).digest("hex");
}
