import { httpRouter } from "convex/server";
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { encryptSecret, identityDigest, secretMatches, sha256 } from "./lib/crypto";
import { normalizeEvent, readBoundedBytes, readBoundedJson, semanticEventKey, text } from "./lib/events";
import { logEvent } from "./lib/policy";
import type { NormalizedEvent } from "./lib/validators";
import { businessAiOptions, streamBusinessSystemPrompt, transcribeBusinessDescription } from "./businessProfileHttp";
import { verifyPaystackSignature, paystackCasePaymentFacts, paystackFacts, paystackNumericId, paystackRefundFacts, paystackTimestamp, providerObject, safeProviderString, type ProviderObject } from "./lib/paystack";
import { receive as receiveMetaWebhook, verify as verifyMetaWebhook } from "./metaHttp";

// This is the only active HTTP router during the foundation phase.
const http = httpRouter();

http.route({ path: "/api/webhook/meta/whatsapp", method: "GET", handler: verifyMetaWebhook });
http.route({ path: "/api/webhook/meta/whatsapp", method: "POST", handler: receiveMetaWebhook });

http.route({
  path: "/api/webhook/evolution", method: "POST",
  handler: httpAction(async (ctx, request) => {
    const receivedAt = Date.now();
    const correlationId = crypto.randomUUID();
    const headers = { "Cache-Control": "no-store", "X-Correlation-ID": correlationId };
    try {
      const body = await readBoundedJson(request);
      const providerInstanceId = text(body.instanceId);
      const token = text(body.instanceToken, 1024);
      if (!providerInstanceId || !token) return Response.json({ error: "INVALID_WEBHOOK_AUTH" }, { status: 401, headers });
      const source = await ctx.runQuery(internal.foundation.sessionByProvider, { providerInstanceId, receivedAt });
      const session = source?.session;
      const tokenHash = await sha256(token);
      if (!session || session.provider === "meta" || session.state === "revoked" || !secretMatches(session.tokenHash, tokenHash)) return Response.json({ error: "INVALID_WEBHOOK_AUTH" }, { status: 401, headers });
      let payload: NormalizedEvent;
      let quarantineCode: string | undefined;
      try {
        payload = normalizeEvent(body, receivedAt, source.aiProcessingEpoch !== null);
      } catch (error) {
        const known = ["INVALID_IDENTITY", "INVALID_TIMESTAMP", "INVALID_MESSAGE_METADATA", "INVALID_RECEIPT", "INVALID_QR_EVENT"];
        if (!(error instanceof Error) || !known.includes(error.message)) throw error;
        quarantineCode = error.message;
        payload = { kind: "ignored", reason: quarantineCode };
      }
      // Invalid-but-authenticated events keep only a digest and safe error code.
      const eventKey = await sha256(quarantineCode ? JSON.stringify({ event: body.event, data: body.data, state: body.state }) : semanticEventKey(payload));
      if (payload.kind === "message") payload.identityKey = await identityDigest(session.businessId, payload.chat);
      if (payload.kind === "receipt") payload.identityKey = await identityDigest(session.businessId, payload.chat === "status@broadcast" ? payload.sender : payload.chat);
      if (payload.kind === "connection" && payload.qrCiphertext) payload.qrCiphertext = await encryptSecret(payload.qrCiphertext, `session:${session._id}:qr`);
      const accepted = await ctx.runMutation(internal.ingestion.enqueue, { sessionId: session._id, generation: session.generation, tokenHash, eventKey, correlationId, payload, receivedAt, observedAiEpoch: source.aiProcessingEpoch, ...(quarantineCode ? { quarantineCode } : {}) });
      logEvent(accepted.duplicate ? "webhook_duplicate" : "webhook_accepted", { correlationId: accepted.correlationId, businessId: session.businessId, eventId: accepted.eventId });
      return Response.json({ accepted: true, duplicate: accepted.duplicate, correlationId: accepted.correlationId }, { status: 202, headers: { ...headers, "X-Correlation-ID": accepted.correlationId } });
    } catch (error) {
      const code = error instanceof Error && ["PAYLOAD_TOO_LARGE", "INVALID_CONTENT_TYPE", "INVALID_JSON", "INVALID_IDENTITY", "INVALID_TIMESTAMP", "INVALID_MESSAGE_METADATA", "INVALID_RECEIPT", "INVALID_QR_EVENT"].includes(error.message) ? error.message : error instanceof SyntaxError ? "INVALID_JSON" : "INGESTION_UNAVAILABLE";
      logEvent("webhook_rejected", { correlationId, code });
      return Response.json({ error: code, correlationId }, { status: code === "PAYLOAD_TOO_LARGE" ? 413 : code === "INGESTION_UNAVAILABLE" ? 503 : 400, headers });
    }
  }),
});

http.route({ path: "/api/worker", method: "POST", handler: httpAction(async () => Response.json({ error: "LEGACY_WORKER_DISABLED" }, { status: 410 })) });
http.route({ path: "/api/health", method: "GET", handler: httpAction(async () => Response.json({ status: "ok", phase: 1, assistantRepliesAvailable: true, statusToCashEnabled: false })) });

http.route({
  path: "/api/integrations/google/callback",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const url = new URL(request.url);
    const state = url.searchParams.get("state") ?? "";
    const code = url.searchParams.get("code") ?? "";
    const denied = url.searchParams.get("error") ?? "";
    const redirect = (result: "connected" | "error", errorCode?: string) => {
      let origin: string | null = null;
      try { origin = process.env.AUTH_JWT_ISSUER ? new URL(process.env.AUTH_JWT_ISSUER).origin : null; }
      catch { origin = null; }
      if (!origin) return new Response("Google Calendar connection finished. Return to settings.", { status: 200, headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" } });
      const target = new URL("/settings", origin);
      target.searchParams.set("section", "appointments");
      target.searchParams.set("google", result);
      if (errorCode) target.searchParams.set("google_error", errorCode.slice(0, 80));
      return new Response(null, { status: 302, headers: { Location: target.toString(), "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
    };
    if (denied) return redirect("error", "GOOGLE_ACCESS_DENIED");
    if (!/^[A-Za-z0-9_-]{32,128}$/.test(state) || !code) return redirect("error", "INVALID_OAUTH_CALLBACK");
    try {
      const result = await ctx.runAction(internal.appointments.completeGoogleOAuth, {
        stateHash: await sha256(state),
        code: code.slice(0, 2_048),
      });
      return redirect(result.ok ? "connected" : "error", result.ok ? undefined : result.errorCode ?? "GOOGLE_CONNECTION_FAILED");
    } catch (error) {
      logEvent("google_calendar_oauth_failed", { correlationId: crypto.randomUUID(), code: error instanceof Error ? error.message.slice(0, 80) : "UNKNOWN" });
      return redirect("error", "GOOGLE_CONNECTION_FAILED");
    }
  }),
});

http.route({ path: "/api/business-ai/transcribe", method: "POST", handler: transcribeBusinessDescription });
http.route({ path: "/api/business-ai/generate", method: "POST", handler: streamBusinessSystemPrompt });
http.route({ path: "/api/business-ai/transcribe", method: "OPTIONS", handler: businessAiOptions });
http.route({ path: "/api/business-ai/generate", method: "OPTIONS", handler: businessAiOptions });

http.route({
  path: "/api/webhook/paystack",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const signature = request.headers.get("x-paystack-signature") ?? "";
    if (!/^[a-f0-9]{128}$/i.test(signature)) return Response.json({ error: "INVALID_SIGNATURE" }, { status: 401 });
    let rawBody: string;
    try { rawBody = new TextDecoder("utf-8", { fatal: true }).decode(await readBoundedBytes(request, 256_000)); }
    catch (error) { return Response.json({ error: "INVALID_PAYLOAD" }, { status: error instanceof Error && error.message === "PAYLOAD_TOO_LARGE" ? 413 : 400 }); }
    if (!(await verifyPaystackSignature(rawBody, signature))) return Response.json({ error: "INVALID_SIGNATURE" }, { status: 401 });
    let payload: ProviderObject;
    try { payload = JSON.parse(rawBody) as ProviderObject; }
    catch { return Response.json({ error: "INVALID_JSON" }, { status: 400 }); }
    const eventType = safeProviderString(payload?.event, 120);
    if (!eventType) return Response.json({ error: "INVALID_EVENT" }, { status: 400 });
    const data = providerObject(payload.data);
      const eventDigest = await sha256(rawBody);
      const result = /^refund\.(pending|processing|processed|failed|needs-attention)$/.test(eventType) ? await ctx.runMutation(internal.billingMoney.processMoneyWebhook, {
        eventDigest, eventType, refund: paystackRefundFacts(data, eventType),
      }) : /^charge\.dispute\.(create|remind|resolve)$/.test(eventType) ? await ctx.runMutation(internal.billingMoney.processMoneyWebhook, {
        eventDigest, eventType,
        dispute: { ...paystackCasePaymentFacts(data), disputeId: paystackNumericId(data.id), status: safeProviderString(data.status, 40) ?? (eventType === "charge.dispute.resolve" ? "resolved" : "open"),
          amountKobo: typeof data.refund_amount === "number" && Number.isSafeInteger(data.refund_amount) && data.refund_amount > 0 ? data.refund_amount : undefined, updatedAt: paystackTimestamp(data.updatedAt ?? data.updated_at) },
      }) : await ctx.runMutation(internal.billing.processWebhook, {
        eventDigest,
      eventType,
      ...await paystackFacts(data),
      ...(eventType === "subscription.create" ? { subscriptionCreatedAt: paystackTimestamp(data.createdAt ?? data.created_at) } : {}),
    });
    return Response.json({ received: true, processed: result.processed }, { status: 200, headers: { "Cache-Control": "no-store" } });
  }),
});

export default http;
