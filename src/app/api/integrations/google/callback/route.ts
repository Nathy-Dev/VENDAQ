import { NextResponse } from "next/server";

export const runtime = "nodejs";

/**
 * Public Google Calendar callback.
 *
 * Google displays the redirect URI's host on the consent screen, so this route
 * lives on the app's own domain. The authorization code is forwarded to the
 * Convex HTTP route, which holds the client secret and the encrypted token
 * store. The user never sees the raw Convex deployment host.
 */
export async function GET(request: Request) {
  const incoming = new URL(request.url);
  const site = process.env.NEXT_PUBLIC_CONVEX_SITE_URL?.replace(/\/$/, "");
  if (!site) return fail(incoming, "GOOGLE_CALLBACK_NOT_CONFIGURED");

  let upstream: URL;
  try {
    upstream = new URL("/api/integrations/google/callback", site);
  } catch {
    return fail(incoming, "GOOGLE_CALLBACK_NOT_CONFIGURED");
  }
  for (const key of ["state", "code", "error"]) {
    const value = incoming.searchParams.get(key);
    if (value) upstream.searchParams.set(key, value.slice(0, 2_048));
  }

  let response: Response;
  try {
    response = await fetch(upstream, {
      redirect: "manual",
      cache: "no-store",
      headers: { Accept: "text/plain" },
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return fail(incoming, "GOOGLE_CALLBACK_UNAVAILABLE");
  }

  const location = response.headers.get("location");
  if (response.status >= 300 && response.status < 400 && location) {
    const destination = settingsDestination(location, incoming.origin);
    if (destination) return NextResponse.redirect(destination, 302);
  }
  return fail(incoming, "GOOGLE_CONNECTION_FAILED");
}

/**
 * Continue only to this app's own settings page. The apex and www hosts (and
 * the configured canonical origin) are all acceptable so a user who arrives on
 * either spelling lands on a working page, but no other host ever is.
 */
function settingsDestination(location: string, requestOrigin: string): URL | null {
  let destination: URL;
  try {
    destination = new URL(location, requestOrigin);
  } catch {
    return null;
  }
  if (destination.pathname !== "/settings") return null;
  const allowed = new Set<string>([requestOrigin]);
  for (const value of [process.env.AUTH_JWT_ISSUER, process.env.NEXT_PUBLIC_SITE_URL]) {
    try {
      if (value) allowed.add(new URL(value).origin);
    } catch {
      // A malformed configuration value simply does not widen the allowlist.
    }
  }
  return allowed.has(destination.origin) ? destination : null;
}

function fail(request: URL, code: string) {
  const target = new URL("/settings", request.origin);
  target.searchParams.set("section", "appointments");
  target.searchParams.set("google", "error");
  target.searchParams.set("google_error", code);
  return NextResponse.redirect(target, 302);
}
