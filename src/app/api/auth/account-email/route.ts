import { api } from "../../../../../convex/_generated/api";
import { normalizeEmail } from "../../../../../convex/lib/authentication";
import { readBoundedBytes } from "../../../../../convex/lib/events";
import { authService, authSource } from "@/lib/auth-service";

export const runtime = "nodejs";

function reply(status: string, httpStatus = 200) {
  return Response.json({ status }, { status: httpStatus, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const origin = process.env.AUTH_JWT_ISSUER;
  if (!origin || request.headers.get("origin") !== origin || request.headers.get("sec-fetch-site") === "cross-site") return reply("invalid", 403);
  if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") return reply("invalid", 415);
  const source = authSource(request);
  if (!source) return reply("unavailable", 503);
  let body: { operation?: unknown; purpose?: unknown; email?: unknown; token?: unknown; name?: unknown; password?: unknown; currentPassword?: unknown };
  try { body = JSON.parse(new TextDecoder().decode(await readBoundedBytes(request, 4096))); }
  catch { return reply("invalid", 400); }
  if (!body || (body.purpose !== "signup" && body.purpose !== "reset")) return reply("invalid", 400);

  try {
    if (body.operation === "request" && typeof body.email === "string" && body.email.length <= 254) {
      let email: string;
      try { email = normalizeEmail(body.email); }
      catch { return reply("invalid", 400); }
      await (await authService()).action(api.auth.requestEmail, { purpose: body.purpose, email, source });
      return reply("accepted", 202);
    }
    if (body.operation === "complete" && typeof body.token === "string" && typeof body.password === "string") {
      const status = await (await authService()).action(api.auth.completeEmail, {
        purpose: body.purpose, token: body.token, password: body.password, source,
        ...(typeof body.name === "string" ? { name: body.name } : {}),
        ...(typeof body.currentPassword === "string" ? { currentPassword: body.currentPassword } : {}),
      });
      return reply(status);
    }
    return reply("invalid", 400);
  } catch {
    console.error("account_email_request_failed");
    return reply("unavailable", 503);
  }
}
