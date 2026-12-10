import { handlers } from "../../../../../auth";
import { NextRequest } from "next/server";
import { readBoundedBytes } from "../../../../../convex/lib/events";

export const { GET } = handlers;

export async function POST(request: NextRequest) {
  const origin = request.headers.get("origin");
  if ((origin && origin !== (process.env.AUTH_JWT_ISSUER || request.nextUrl.origin)) || request.headers.get("sec-fetch-site") === "cross-site") return new Response(null, { status: 403 });
  if (!request.body) return handlers.POST(request);
  let body: ArrayBuffer;
  try { body = await readBoundedBytes(request, 16_384, ["application/json", "application/x-www-form-urlencoded"]); }
  catch (error) { return new Response(null, { status: error instanceof Error && error.message === "PAYLOAD_TOO_LARGE" ? 413 : 415 }); }
  return handlers.POST(new NextRequest(request.url, { method: "POST", headers: request.headers, body }));
}
