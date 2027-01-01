import { describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import {
  backoffWithJitterMs,
  CIRCUIT_DEFAULTS,
  classifyHttpFailure,
  evaluateCircuitAvailability,
  parseRetryAfterMs,
  providerTargetKey,
  resolveChatChain,
  resolveTranscriptionChain,
  resolveVisionChain,
  shouldShedWorkload,
  transitionCircuitOnFailure,
  type CircuitRecord,
} from "../convex/lib/aiRouter";
import { aiTenant, createHarness, drain, message, tenant, webhook, type Harness } from "./harness";

const directPrompt = "You represent Router Safety, a Nigerian retail business. Answer only with verified facts from this system prompt, never invent prices, stock, delivery dates, policies, discounts, or payment details, ask one short clarifying question when information is missing, and escalate complaints, refunds, and uncertain requests to the owner using concise friendly WhatsApp language.";

async function inboundInteraction(harness: Harness, source: Awaited<ReturnType<typeof tenant>>, content = "Is this available?") {
  const now = Date.now();
  return await harness.run(async (ctx) => {
    const target = "2348000000777@s.whatsapp.net";
    const customerId = await ctx.db.insert("customers", {
      businessId: source.businessId,
      phone: target,
      identityKey: `router-${target}-${now}`,
      name: "Router buyer",
      totalValue: 0,
      lastInteraction: now,
      lastInboundAt: now,
      isGroup: false,
      tags: ["captured"],
    });
    const conversationId = await ctx.db.insert("conversations", {
      businessId: source.businessId,
      customerId,
      identityKey: `router-${target}-${now}`,
      revision: 1,
      lastEventAt: now,
      lastInboundAt: now,
      messageCount: 1,
    });
    return await ctx.db.insert("interactions", {
      businessId: source.businessId,
      customerId,
      conversationId,
      sessionId: source.sessionId,
      role: "customer",
      content,
      timestamp: now,
      receivedAt: now,
      aiProcessingEpoch: (await ctx.db.get(source.businessId))?.aiProcessingEpoch,
      messageType: "text",
      manualReviewRequired: false,
      isGroup: false,
    });
  });
}

describe("AI availability router pure logic", () => {
  it("parses numeric and HTTP-date Retry-After headers with clamping", () => {
    const now = Date.parse("2026-10-27T12:00:00.000Z");
    expect(parseRetryAfterMs("30", now)).toBe(30_000);
    expect(parseRetryAfterMs("0.2", now)).toBe(CIRCUIT_DEFAULTS.minRetryAfterMs);
    expect(parseRetryAfterMs("999", now)).toBe(CIRCUIT_DEFAULTS.maxRetryAfterMs);
    expect(parseRetryAfterMs("Tue, 27 Oct 2026 12:01:00 GMT", now)).toBe(60_000);
    expect(parseRetryAfterMs("invalid", now)).toBeUndefined();
  });

  it("computes bounded jittered exponential backoff respecting Retry-After", () => {
    expect(backoffWithJitterMs({ baseMs: 5_000, attempt: 0, maxMs: 45_000, random: 0.5 })).toBe(5_000);
    expect(backoffWithJitterMs({ baseMs: 5_000, attempt: 1, maxMs: 45_000, random: 0.5 })).toBe(10_000);
    expect(backoffWithJitterMs({ baseMs: 5_000, attempt: 0, maxMs: 45_000, retryAfterMs: 30_000, random: 0.5 })).toBe(30_000);
    expect(backoffWithJitterMs({ baseMs: 5_000, attempt: 10, maxMs: 45_000, random: 1 })).toBe(45_000);
  });

  it("classifies rate limits, quota exhaustion, auth, transient, and non-retryable errors", () => {
    expect(classifyHttpFailure("groq", "m", "chat", 429, JSON.stringify({ error: { code: "rate_limit_exceeded" } })).kind).toBe("rate_limit");
    expect(classifyHttpFailure("openai", "m", "chat", 429, JSON.stringify({ error: { code: "insufficient_quota" } })).kind).toBe("quota_exhausted");
    expect(classifyHttpFailure("anthropic", "m", "chat", 401, "{}").kind).toBe("auth");
    expect(classifyHttpFailure("gemini", "m", "chat", 503, "{}").kind).toBe("transient");
    expect(classifyHttpFailure("groq", "m", "chat", 400, "{}").kind).toBe("non_retryable");
  });

  it("opens circuits on 2 rate limits or immediately on quota exhaustion and allows half-open probes", () => {
    const now = Date.now();
    const target = { key: "groq:chat:m", provider: "groq" as const, model: "m", capability: "chat" as const };
    const rateLimit = classifyHttpFailure("groq", "m", "chat", 429, "{}", "60");
    const afterOne = transitionCircuitOnFailure({ existing: null, target, error: rateLimit, now });
    expect(afterOne.state).toBe("closed");
    const afterTwo = transitionCircuitOnFailure({ existing: afterOne, target, error: rateLimit, now: now + 1_000 });
    expect(afterTwo.state).toBe("open");
    expect(afterTwo.openUntil).toBe(now + 1_000 + 60_000);
    expect(evaluateCircuitAvailability(afterTwo, now + 10_000)).toBe("open");
    expect(evaluateCircuitAvailability(afterTwo, afterTwo.openUntil! + 1)).toBe("probe_due");

    const quota = classifyHttpFailure("openai", "m", "chat", 429, JSON.stringify({ error: { code: "insufficient_quota" } }));
    const afterQuota = transitionCircuitOnFailure({ existing: null, target: { ...target, provider: "openai", key: "openai:chat:m" }, error: quota, now });
    expect(afterQuota.state).toBe("open");
    expect(afterQuota.openUntil).toBe(now + CIRCUIT_DEFAULTS.quotaCooldownMs);
  });

  it("orders cross-provider fallbacks and rejects insecure custom base URLs", () => {
    vi.stubEnv("GROQ_API_KEY", "k1");
    vi.stubEnv("GROQ_LLM_MODEL", "groq-primary");
    vi.stubEnv("GROQ_FALLBACK_LLM_MODEL", "groq-secondary");
    vi.stubEnv("OPENAI_API_KEY", "k2");
    vi.stubEnv("OPENAI_LLM_MODEL", "gpt-4.1-mini");
    vi.stubEnv("ANTHROPIC_API_KEY", "k3");
    vi.stubEnv("ANTHROPIC_LLM_MODEL", "claude-haiku-4-5");
    vi.stubEnv("AI_CUSTOM_API_KEY", "k4");
    vi.stubEnv("AI_CUSTOM_MODEL", "custom-m");
    vi.stubEnv("AI_CUSTOM_BASE_URL", "http://insecure.example.com/v1");

    const chain = resolveChatChain("reply");
    expect(chain.map((t) => `${t.provider}:${t.model}`)).toEqual([
      "groq:groq-primary",
      "openai:gpt-4.1-mini",
      "anthropic:claude-haiku-4-5",
      "groq:groq-secondary",
    ]);

    vi.stubEnv("AI_QUALIFICATION_MODEL_CHAIN", "anthropic:claude-haiku-4-5,groq:groq-secondary");
    expect(resolveChatChain("qualification").map((t) => `${t.provider}:${t.model}`)).toEqual([
      "anthropic:claude-haiku-4-5",
      "groq:groq-secondary",
    ]);

    // Audio & vision failovers stay opt-in for subprocessor compliance.
    expect(resolveTranscriptionChain().map((t) => t.provider)).toEqual(["openai"]);
    vi.stubEnv("GROQ_TRANSCRIPTION_MODEL", "whisper-large-v3-turbo");
    expect(resolveTranscriptionChain().map((t) => t.provider)).toEqual(["openai", "groq"]);

    vi.stubEnv("OPENAI_VISION_MODEL", "gpt-4.1-mini");
    expect(resolveVisionChain().map((t) => t.provider)).toEqual(["openai"]);
    vi.stubEnv("GEMINI_API_KEY", "k5");
    vi.stubEnv("GEMINI_VISION_MODEL", "gemini-2.5-flash");
    expect(resolveVisionChain().map((t) => t.provider)).toEqual(["openai", "gemini"]);
  });

  it("sheds P2 background workloads when degraded while protecting P0 live replies", () => {
    vi.stubEnv("GROQ_API_KEY", "k1");
    vi.stubEnv("GROQ_LLM_MODEL", "m");
    const targets = resolveChatChain("reply");
    const now = Date.now();
    const openMap = new Map<string, CircuitRecord>([[targets[0].key, {
      key: targets[0].key, provider: "groq", model: "m", capability: "chat",
      state: "open", consecutiveFailures: 3, windowStartedAt: now, windowFailures: 3, windowRateLimits: 2,
      openUntil: now + 30_000, updatedAt: now,
    }]]);
    expect(shouldShedWorkload({ workload: "qualification", targets, healthByKey: openMap, now })).toBe(true);
    expect(shouldShedWorkload({ workload: "followup_draft", targets, healthByKey: openMap, now })).toBe(true);
    expect(shouldShedWorkload({ workload: "reply", targets, healthByKey: openMap, now })).toBe(false);
    expect(shouldShedWorkload({ workload: "qualification", targets, healthByKey: new Map(), now, envShedLevel: "degraded" })).toBe(true);
    expect(shouldShedWorkload({ workload: "reply", targets, healthByKey: new Map(), now, envShedLevel: "all_background" })).toBe(false);
  });
});

describe("AI availability end-to-end orchestration", () => {
  it("fails over live replies from Groq 429 to OpenAI and records the served model", async () => {
    const harness = createHarness();
    const source = await aiTenant(harness, "reply-failover-openai");
    await source.owner.mutation(api.businessProfile.save, {
      businessId: source.businessId,
      systemPrompt: directPrompt,
      customerAutoReplyEnabled: true,
      groupAutoReplyEnabled: false,
    });
    const interactionId = await inboundInteraction(harness, source, "Hello, do you deliver to Abuja?");
    vi.stubEnv("GROQ_API_KEY", "synthetic-groq");
    vi.stubEnv("GROQ_LLM_MODEL", "openai/gpt-oss-120b");
    vi.stubEnv("OPENAI_API_KEY", "synthetic-openai");
    vi.stubEnv("OPENAI_LLM_MODEL", "gpt-4.1-mini");
    vi.stubEnv("FOUNDATION_PROVIDER_ENABLED", "true");
    vi.stubEnv("EVOLUTION_GO_URL", "https://provider.example.test");
    vi.stubEnv("EVOLUTION_GO_API_KEY", "synthetic-provider-key");

    const seenUrls: string[] = [];
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async (input) => {
      const url = String(input);
      seenUrls.push(url);
      if (url === "https://api.groq.com/openai/v1/chat/completions") {
        return Response.json({ error: { code: "rate_limit_exceeded" } }, { status: 429, headers: { "Retry-After": "30" } });
      }
      if (url === "https://api.openai.com/v1/chat/completions") {
        return Response.json({
          choices: [{ finish_reason: "stop", message: { content: "Yes, we deliver to Abuja. Which area are you in?" } }],
          usage: { prompt_tokens: 120, completion_tokens: 14 },
        });
      }
      if (url.endsWith("/message/presence")) return Response.json({ message: "success" });
      if (url.endsWith("/send/text")) return Response.json({ messageId: "failover-msg-1" });
      return new Response(null, { status: 404 });
    }));

    await harness.action(internal.assistantReply.prepareForInteraction, { interactionId });
    await drain(harness);

    expect(seenUrls).toContain("https://api.groq.com/openai/v1/chat/completions");
    expect(seenUrls).toContain("https://api.openai.com/v1/chat/completions");

    const [dispatch] = await harness.run((ctx) => ctx.db.query("assistantDispatches").collect());
    expect(dispatch).toMatchObject({
      state: "accepted",
      aiProvider: "openai",
      aiModel: "gpt-4.1-mini",
      aiFallbackUsed: true,
      content: "Yes, we deliver to Abuja. Which area are you in?",
    });

    const [log] = await harness.run((ctx) => ctx.db.query("aiActivityLog").collect());
    expect(log).toMatchObject({ type: "smart_reply", model: "gpt-4.1-mini" });
    expect(JSON.parse(log.details!)).toMatchObject({ provider: "openai", fallbackUsed: true });

    const metrics = await harness.run((ctx) => ctx.db.query("aiInvocationMetrics").collect());
    expect(metrics.some((m) => m.provider === "groq" && m.rateLimits >= 1)).toBe(true);
    expect(metrics.some((m) => m.provider === "openai" && m.successes >= 1 && m.fallbacks >= 1)).toBe(true);
  });

  it("opens the circuit after repeated rate limits and skips the degraded provider immediately", async () => {
    const harness = createHarness();
    const source = await aiTenant(harness, "circuit-skip-groq");
    await source.owner.mutation(api.businessProfile.save, {
      businessId: source.businessId,
      systemPrompt: directPrompt,
      customerAutoReplyEnabled: true,
      groupAutoReplyEnabled: false,
    });
    vi.stubEnv("GROQ_API_KEY", "synthetic-groq");
    vi.stubEnv("GROQ_LLM_MODEL", "openai/gpt-oss-120b");
    vi.stubEnv("ANTHROPIC_API_KEY", "synthetic-anthropic");
    vi.stubEnv("ANTHROPIC_LLM_MODEL", "claude-haiku-4-5");

    let groqCalls = 0;
    let anthropicCalls = 0;
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async (input) => {
      const url = String(input);
      if (url === "https://api.groq.com/openai/v1/chat/completions") {
        groqCalls += 1;
        return Response.json({ error: { code: "rate_limit_exceeded" } }, { status: 429 });
      }
      if (url === "https://api.anthropic.com/v1/messages") {
        anthropicCalls += 1;
        return Response.json({
          content: [{ type: "text", text: "Hello! How can I help you today?" }],
          stop_reason: "end_turn",
          usage: { input_tokens: 90, output_tokens: 9 },
        });
      }
      return new Response(null, { status: 404 });
    }));

    // First two turns trigger 2 Groq 429s (plus qualification calls) → trips Groq circuit open.
    const i1 = await inboundInteraction(harness, source, "Hello there");
    const i2 = await inboundInteraction(harness, source, "Any update?");
    await harness.action(internal.assistantReply.prepareForInteraction, { interactionId: i1 });
    await harness.action(internal.assistantReply.prepareForInteraction, { interactionId: i2 });

    const groqCallsAfterTrip = groqCalls;
    const circuit = await harness.run((ctx) =>
      ctx.db.query("aiProviderHealth").withIndex("by_key", (b) => b.eq("key", providerTargetKey("groq", "openai/gpt-oss-120b", "chat"))).unique()
    );
    expect(circuit?.state).toBe("open");

    // Third turn must skip Groq completely while the circuit is open.
    const i3 = await inboundInteraction(harness, source, "Still waiting");
    await harness.action(internal.assistantReply.prepareForInteraction, { interactionId: i3 });
    expect(groqCalls).toBe(groqCallsAfterTrip);
    expect(anthropicCalls).toBeGreaterThanOrEqual(3);
  });

  it("retries exhausted P0 replies with owner-rescue holding fallback instead of silently dropping", async () => {
    const harness = createHarness();
    const source = await aiTenant(harness, "reply-exhaustion-rescue");
    await source.owner.mutation(api.businessProfile.save, {
      businessId: source.businessId,
      systemPrompt: directPrompt,
      customerAutoReplyEnabled: true,
      groupAutoReplyEnabled: false,
    });
    const interactionId = await inboundInteraction(harness, source, "When do you open tomorrow?");
    vi.stubEnv("GROQ_API_KEY", "synthetic-groq");
    vi.stubEnv("GROQ_LLM_MODEL", "openai/gpt-oss-120b");
    vi.stubEnv("AI_REPLY_MAX_RETRIES", "1");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ error: { code: "rate_limit_exceeded" } }, { status: 429 })));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});

    await harness.action(internal.assistantReply.prepareForInteraction, { interactionId });
    // Attempt 0 schedules retry rather than sending prematurely.
    expect(await harness.run((ctx) => ctx.db.query("assistantDispatches").collect())).toHaveLength(0);

    // Exhaust retries by advancing through the scheduled retry.
    await drain(harness);

    const [dispatch] = await harness.run((ctx) => ctx.db.query("assistantDispatches").collect());
    expect(dispatch).toMatchObject({ content: "Thanks for your message. I’ll pass this to the team to review." });
    const rescues = await harness.run((ctx) => ctx.db.query("ownerRescueRequests").collect());
    expect(rescues).toHaveLength(1);
    expect(rescues[0].question).toContain("AI reply unavailable");
  });

  it("fails over streaming business prompt generation from Groq to Anthropic", async () => {
    const harness = createHarness();
    const source = await tenant(harness, "stream-failover-anthropic");
    vi.stubEnv("GROQ_API_KEY", "synthetic-groq");
    vi.stubEnv("GROQ_LLM_MODEL", "synthetic-groq-model");
    vi.stubEnv("ANTHROPIC_API_KEY", "synthetic-anthropic");
    vi.stubEnv("ANTHROPIC_LLM_MODEL", "claude-haiku-4-5");
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async (input) => {
      const url = String(input);
      if (url === "https://api.groq.com/openai/v1/chat/completions") {
        return Response.json({ error: { code: "rate_limit_exceeded" } }, { status: 429 });
      }
      if (url === "https://api.anthropic.com/v1/messages") {
        return new Response([
          'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"You represent Stream Failover. "}}',
          'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Reply briefly using verified facts only."}}',
          'data: {"type":"message_stop"}',
        ].join("\n"), { headers: { "Content-Type": "text/event-stream" } });
      }
      return new Response(null, { status: 404 });
    }));

    const response = await source.owner.fetch("/api/business-ai/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://auth.example.test" },
      body: JSON.stringify({
        businessId: source.businessId,
        businessDescription: "We sell handmade shoes in Lagos, deliver nationwide, accept bank transfers, and confirm stock before payment.",
      }),
    });

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("You represent Stream Failover. Reply briefly using verified facts only.");
  });

  it("fails over voice-note transcription from OpenAI 429 to Groq Whisper when configured", async () => {
    const harness = createHarness();
    const source = await aiTenant(harness, "transcription-failover-groq");
    await source.owner.mutation(api.businessProfile.save, {
      businessId: source.businessId,
      systemPrompt: directPrompt,
      customerAutoReplyEnabled: true,
      groupAutoReplyEnabled: false,
    });
    vi.stubEnv("FOUNDATION_PROVIDER_ENABLED", "true");
    vi.stubEnv("EVOLUTION_GO_URL", "https://provider.example.test");
    vi.stubEnv("EVOLUTION_GO_API_KEY", "synthetic-provider-key");
    vi.stubEnv("OPENAI_API_KEY", "synthetic-openai");
    vi.stubEnv("OPENAI_TRANSCRIPTION_MODEL", "gpt-transcribe");
    vi.stubEnv("GROQ_API_KEY", "synthetic-groq");
    vi.stubEnv("GROQ_TRANSCRIPTION_MODEL", "whisper-large-v3-turbo");
    vi.stubEnv("GROQ_LLM_MODEL", "synthetic-chat");

    vi.stubGlobal("fetch", vi.fn().mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/message/downloadmedia")) {
        return Response.json({ data: { base64: Buffer.from("synthetic-ogg-audio").toString("base64"), mimetype: "audio/ogg" } });
      }
      if (url === "https://api.openai.com/v1/audio/transcriptions") {
        return Response.json({ error: { type: "rate_limit_error" } }, { status: 429 });
      }
      if (url === "https://api.groq.com/openai/v1/audio/transcriptions") {
        return Response.json({ text: "Abeg do you deliver to Ikeja?", language: "en" });
      }
      if (url === "https://api.groq.com/openai/v1/chat/completions") {
        return Response.json({ choices: [{ finish_reason: "stop", message: { content: "Yes, we can deliver to Ikeja. What item do you want?" } }] });
      }
      if (url.endsWith("/message/presence")) return Response.json({ message: "success" });
      if (url.endsWith("/send/text")) return Response.json({ messageId: "voice-failover-msg" });
      return new Response(null, { status: 404 });
    }));

    await webhook(harness, message(source, { id: "voice-failover", content: { audioMessage: { url: "https://private-media.test/audio", mimetype: "audio/ogg; codecs=opus", mediaKey: "k" } } }));
    await drain(harness);

    const interactions = await harness.run((ctx) => ctx.db.query("interactions").collect());
    expect(interactions.find((i) => i.role === "customer")).toMatchObject({
      transcriptionState: "completed",
      transcript: "Abeg do you deliver to Ikeja?",
    });
  });

  it("denies non-admin access to AI router health and circuit reset endpoints", async () => {
    const harness = createHarness();
    const source = await tenant(harness, "non-admin-ai-health");
    await expect(source.owner.query(api.aiRouter.adminHealth, {})).rejects.toThrow("ADMIN_FORBIDDEN");
    await expect(source.owner.mutation(api.aiRouter.resetProviderCircuit, { key: "groq:chat:m" })).rejects.toThrow("ADMIN_FORBIDDEN");
  });
});
