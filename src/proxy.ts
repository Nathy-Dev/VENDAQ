import { NextRequest, NextResponse } from "next/server";

export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const workspace = /^\/(?:dashboard|onboarding|pipeline|status|revenue|settings|profile|billing)(?:\/|$)/.test(request.nextUrl.pathname);
  const development = process.env.NODE_ENV === "development";
  const csp = [
    "default-src 'self'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
    "form-action 'self' https://checkout.paystack.com",
    "object-src 'none'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    "style-src 'self' 'unsafe-inline'",
    `script-src 'self' 'nonce-${nonce}'${workspace ? " https://js.paystack.co https://connect.facebook.net" : ""}${development ? " 'unsafe-eval'" : ""}`,
    `connect-src 'self' https://*.convex.cloud https://*.convex.site wss://*.convex.cloud${workspace ? " https://www.facebook.com https://graph.facebook.com https://connect.facebook.net https://api.paystack.co https://api.cloudinary.com" : ""}${development ? " ws: http://127.0.0.1:* http://localhost:*" : ""}`,
    workspace ? "frame-src https://checkout.paystack.com https://www.facebook.com https://web.facebook.com" : "frame-src 'none'",
    "media-src 'self' blob: https:",
    ...(development ? [] : ["upgrade-insecure-requests"]),
  ].join("; ");
  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce);
  headers.set("Content-Security-Policy", csp);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", csp);
  response.headers.set("Cache-Control", "private, no-store");
  if (workspace) response.headers.set("Cross-Origin-Opener-Policy", "same-origin-allow-popups");
  if (["/verify-email", "/reset-password", "/billing", "/login"].includes(request.nextUrl.pathname)) response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}

export const config = {
  matcher: ["/((?!api/|_next/|favicon.ico|icon.png|robots.txt|sitemap.xml|.*\\.(?:png|svg|webp|gif|mp4|jpg|woff2)$).*)"],
};
