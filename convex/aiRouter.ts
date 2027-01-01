import { ConvexError, v } from "convex/values";
import { internalMutation, internalQuery, mutation, query, type ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { requireAdmin } from "./lib/adminAuthorization";
import {
  AiRouterError,
  callChatProvider,
  callTranscriptionProvider,
  callVisionProvider,
  CIRCUIT_DEFAULTS,
  isRetryableErrorKind,
  openChatStreamProvider,
  orderTargetsByHealth,
  resolveChatChain,
  resolveProviderTimeoutMs,
  resolveTranscriptionChain,
  resolveVisionChain,
  shouldShedWorkload,
  shouldTripCircuit,
  transitionCircuitOnFailure,
  type AiCapability,
  type AiProvider,
  type AiTarget,
  type AiWorkload,
  type ChatCompletionResult,
  type ChatMessage,
  type ChatStreamResult,
  type CircuitRecord,
  type TranscriptionResult,
  type VisionResult,
} from "./lib/aiRouter";

const providerValidator = v.union(
  v.literal("groq"),
  v.literal("openai"),
  v.literal("anthropic"),
  v.literal("gemini"),
  v.literal("openai_compatible"),
);
const capabilityValidator = v.union(v.literal("chat"), v.literal("transcription"), v.literal("vision"));
const workloadValidator = v.union(
  v.literal("reply"),
  v.literal("qualification"),
  v.literal("followup_draft"),
  v.literal("followup_suggestion"),
  v.literal("prompt_generation"),
  v.literal("transcription"),
  v.literal("vision"),
);
const circuitStateValidator = v.union(v.literal("closed"), v.literal("open"), v.literal("half_open"));

export const healthSnapshot = internalQuery({
  args: { capability: capabilityValidator },
  returns: v.array(v.object({
    key: v.string(),
    provider: providerValidator,
    model: v.string(),
    capability: capabilityValidator,
    state: circuitStateValidator,
    consecutiveFailures: v.number(),
    windowStartedAt: v.number(),
    windowFailures: v.number(),
    windowRateLimits: v.number(),
    openedAt: v.optional(v.number()),
    openUntil: v.optional(v.number()),
    halfOpenProbeStartedAt: v.optional(v.number()),
    lastErrorCode: v.optional(v.string()),
    lastErrorKind: v.optional(v.string()),
    lastFailureAt: v.optional(v.number()),
    lastSuccessAt: v.optional(v.number()),
    updatedAt: v.number(),
  })),
  handler: async (ctx, args) => {
    const rows = await ctx.db.query("aiProviderHealth").take(100);
    return rows.filter((row) => row.capability === args.capability).map((row) => ({
      key: row.key,
      provider: row.provider,
      model: row.model,
      capability: row.capability,
      state: row.state,
      consecutiveFailures: row.consecutiveFailures,
      windowStartedAt: row.windowStartedAt,
      windowFailures: row.windowFailures,
      windowRateLimits: row.windowRateLimits,
      ...(row.openedAt !== undefined ? { openedAt: row.openedAt } : {}),
      ...(row.openUntil !== undefined ? { openUntil: row.openUntil } : {}),
      ...(row.halfOpenProbeStartedAt !== undefined ? { halfOpenProbeStartedAt: row.halfOpenProbeStartedAt } : {}),
      ...(row.lastErrorCode !== undefined ? { lastErrorCode: row.lastErrorCode } : {}),
      ...(row.lastErrorKind !== undefined ? { lastErrorKind: row.lastErrorKind } : {}),
      ...(row.lastFailureAt !== undefined ? { lastFailureAt: row.lastFailureAt } : {}),
      ...(row.lastSuccessAt !== undefined ? { lastSuccessAt: row.lastSuccessAt } : {}),
      updatedAt: row.updatedAt,
    }));
  },
});

export const tryClaimHalfOpenProbe = internalMutation({
  args: { key: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const row = await ctx.db.query("aiProviderHealth").withIndex("by_key", (b) => b.eq("key", args.key)).unique();
    if (!row || row.state === "closed") return true;
    const now = Date.now();
    if (row.state === "open" && (row.openUntil ?? 0) > now) return false;
    if (row.state === "half_open" && (row.halfOpenProbeStartedAt ?? 0) + CIRCUIT_DEFAULTS.halfOpenProbeTimeoutMs > now) return false;
    await ctx.db.patch(row._id, {
      state: "half_open",
      halfOpenProbeStartedAt: now,
      updatedAt: now,
    });
    return true;
  },
});

export const recordFailure = internalMutation({
  args: {
    key: v.string(),
    provider: providerValidator,
    model: v.string(),
    capability: capabilityValidator,
    errorCode: v.string(),
    errorKind: v.string(),
    retryAfterMs: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const now = Date.now();
    const existing = await ctx.db.query("aiProviderHealth").withIndex("by_key", (b) => b.eq("key", args.key)).unique();
    const next = transitionCircuitOnFailure({
      existing: existing ? {
        key: existing.key,
        provider: existing.provider,
        model: existing.model,
        capability: existing.capability,
        state: existing.state,
        consecutiveFailures: existing.consecutiveFailures,
        windowStartedAt: existing.windowStartedAt,
        windowFailures: existing.windowFailures,
        windowRateLimits: existing.windowRateLimits,
        openedAt: existing.openedAt,
        openUntil: existing.openUntil,
        halfOpenProbeStartedAt: existing.halfOpenProbeStartedAt,
        lastErrorCode: existing.lastErrorCode,
        lastErrorKind: existing.lastErrorKind,
        lastFailureAt: existing.lastFailureAt,
        lastSuccessAt: existing.lastSuccessAt,
        updatedAt: existing.updatedAt,
      } : null,
      target: {
        key: args.key,
        provider: args.provider,
        model: args.model,
        capability: args.capability,
      },
      error: new AiRouterError({
        code: args.errorCode,
        kind: args.errorKind as "rate_limit" | "quota_exhausted" | "auth" | "transient" | "non_retryable" | "aborted",
        provider: args.provider,
        model: args.model,
        retryAfterMs: args.retryAfterMs,
      }),
      now,
    });
    if (existing) {
      await ctx.db.patch(existing._id, {
        state: next.state,
        consecutiveFailures: next.consecutiveFailures,
        windowStartedAt: next.windowStartedAt,
        windowFailures: next.windowFailures,
        windowRateLimits: next.windowRateLimits,
        openedAt: next.openedAt,
        openUntil: next.openUntil,
        halfOpenProbeStartedAt: undefined,
        lastErrorCode: next.lastErrorCode,
        lastErrorKind: next.lastErrorKind,
        lastFailureAt: next.lastFailureAt,
        updatedAt: now,
      });
    } else {
      await ctx.db.insert("aiProviderHealth", next);
    }
    if (next.state === "open" && existing?.state !== "open") {
      console.warn("ai_circuit_opened", JSON.stringify({
        key: next.key,
        provider: next.provider,
        model: next.model,
        capability: next.capability,
        errorCode: next.lastErrorCode,
        errorKind: next.lastErrorKind,
        openUntil: next.openUntil,
      }));
    }
    return null;
  },
});

export const recordSuccess = internalMutation({
  args: { key: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const existing = await ctx.db.query("aiProviderHealth").withIndex("by_key", (b) => b.eq("key", args.key)).unique();
    // Zero writes on the healthy happy path.
    if (!existing || (existing.state === "closed" && existing.consecutiveFailures === 0 && existing.windowFailures === 0 && existing.windowRateLimits === 0)) {
      return null;
    }
    const now = Date.now();
    await ctx.db.patch(existing._id, {
      state: "closed",
      consecutiveFailures: 0,
      windowStartedAt: now,
      windowFailures: 0,
      windowRateLimits: 0,
      openedAt: undefined,
      openUntil: undefined,
      halfOpenProbeStartedAt: undefined,
      lastSuccessAt: now,
      updatedAt: now,
    });
    if (existing.state !== "closed") {
      console.info(JSON.stringify({ event: "ai_circuit_closed", key: existing.key, provider: existing.provider, model: existing.model }));
    }
    return null;
  },
});

export const recordMetric = internalMutation({
  args: {
    provider: v.string(),
    model: v.string(),
    capability: capabilityValidator,
    workload: workloadValidator,
    success: v.boolean(),
    errorKind: v.optional(v.string()),
    fallbackUsed: v.boolean(),
    shed: v.optional(v.boolean()),
    latencyMs: v.number(),
    promptTokens: v.optional(v.number()),
    completionTokens: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const now = Date.now();
    const hourStart = Math.floor(now / 3_600_000) * 3_600_000;
    const provider = args.provider.slice(0, 40);
    const model = args.model.slice(0, 120);
    const bucketKey = `${hourStart}:${provider}:${model}:${args.capability}:${args.workload}`;
    const latencyMs = Math.max(0, Math.round(args.latencyMs));
    const promptTokens = Math.max(0, Math.floor(args.promptTokens ?? 0));
    const completionTokens = Math.max(0, Math.floor(args.completionTokens ?? 0));
    const shed = args.shed === true;
    const existing = await ctx.db.query("aiInvocationMetrics").withIndex("by_bucket_key", (b) => b.eq("bucketKey", bucketKey)).unique();
    if (existing) {
      await ctx.db.patch(existing._id, {
        requests: existing.requests + 1,
        successes: existing.successes + (args.success && !shed ? 1 : 0),
        failures: existing.failures + (!args.success && !shed ? 1 : 0),
        rateLimits: existing.rateLimits + (args.errorKind === "rate_limit" ? 1 : 0),
        quotaExhausted: existing.quotaExhausted + (args.errorKind === "quota_exhausted" ? 1 : 0),
        timeouts: existing.timeouts + (args.errorKind === "transient" ? 1 : 0),
        fallbacks: existing.fallbacks + (args.fallbackUsed ? 1 : 0),
        shed: existing.shed + (shed ? 1 : 0),
        totalLatencyMs: existing.totalLatencyMs + latencyMs,
        maxLatencyMs: Math.max(existing.maxLatencyMs, latencyMs),
        promptTokens: existing.promptTokens + promptTokens,
        completionTokens: existing.completionTokens + completionTokens,
      });
      return null;
    }
    await ctx.db.insert("aiInvocationMetrics", {
      bucketKey,
      hourStart,
      provider,
      model,
      capability: args.capability,
      workload: args.workload,
      requests: 1,
      successes: args.success && !shed ? 1 : 0,
      failures: !args.success && !shed ? 1 : 0,
      rateLimits: args.errorKind === "rate_limit" ? 1 : 0,
      quotaExhausted: args.errorKind === "quota_exhausted" ? 1 : 0,
      timeouts: args.errorKind === "transient" ? 1 : 0,
      fallbacks: args.fallbackUsed ? 1 : 0,
      shed: shed ? 1 : 0,
      totalLatencyMs: latencyMs,
      maxLatencyMs: latencyMs,
      promptTokens,
      completionTokens,
      expiresAt: hourStart + CIRCUIT_DEFAULTS.metricsRetentionMs,
    });
    return null;
  },
});

export const adminHealth = query({
  args: { windowHours: v.optional(v.number()) },
  returns: v.object({
    circuits: v.array(v.object({
      key: v.string(),
      provider: providerValidator,
      model: v.string(),
      capability: capabilityValidator,
      state: circuitStateValidator,
      consecutiveFailures: v.number(),
      windowFailures: v.number(),
      windowRateLimits: v.number(),
      openUntil: v.union(v.number(), v.null()),
      lastErrorCode: v.union(v.string(), v.null()),
      lastErrorKind: v.union(v.string(), v.null()),
      lastFailureAt: v.union(v.number(), v.null()),
      lastSuccessAt: v.union(v.number(), v.null()),
    })),
    metrics: v.array(v.object({
      provider: v.string(),
      model: v.string(),
      capability: capabilityValidator,
      workload: workloadValidator,
      requests: v.number(),
      successes: v.number(),
      failures: v.number(),
      rateLimits: v.number(),
      quotaExhausted: v.number(),
      fallbacks: v.number(),
      shed: v.number(),
      avgLatencyMs: v.number(),
      maxLatencyMs: v.number(),
      promptTokens: v.number(),
      completionTokens: v.number(),
    })),
  }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const windowHours = Math.min(168, Math.max(1, Math.floor(args.windowHours ?? 24)));
    const since = Date.now() - windowHours * 3_600_000;
    const circuits = await ctx.db.query("aiProviderHealth").take(100);
    const rows = await ctx.db.query("aiInvocationMetrics").withIndex("by_hour", (b) => b.gte("hourStart", since)).take(1_000);
    const grouped = new Map<string, {
      provider: string; model: string; capability: AiCapability; workload: AiWorkload;
      requests: number; successes: number; failures: number; rateLimits: number; quotaExhausted: number;
      fallbacks: number; shed: number; totalLatencyMs: number; maxLatencyMs: number;
      promptTokens: number; completionTokens: number;
    }>();
    for (const row of rows) {
      const k = `${row.provider}:${row.model}:${row.capability}:${row.workload}`;
      const acc = grouped.get(k) ?? {
        provider: row.provider,
        model: row.model,
        capability: row.capability,
        workload: row.workload,
        requests: 0,
        successes: 0,
        failures: 0,
        rateLimits: 0,
        quotaExhausted: 0,
        fallbacks: 0,
        shed: 0,
        totalLatencyMs: 0,
        maxLatencyMs: 0,
        promptTokens: 0,
        completionTokens: 0,
      };
      acc.requests += row.requests;
      acc.successes += row.successes;
      acc.failures += row.failures;
      acc.rateLimits += row.rateLimits;
      acc.quotaExhausted += row.quotaExhausted;
      acc.fallbacks += row.fallbacks;
      acc.shed += row.shed;
      acc.totalLatencyMs += row.totalLatencyMs;
      acc.maxLatencyMs = Math.max(acc.maxLatencyMs, row.maxLatencyMs);
      acc.promptTokens += row.promptTokens;
      acc.completionTokens += row.completionTokens;
      grouped.set(k, acc);
    }
    return {
      circuits: circuits.map((row) => ({
        key: row.key,
        provider: row.provider,
        model: row.model,
        capability: row.capability,
        state: row.state,
        consecutiveFailures: row.consecutiveFailures,
        windowFailures: row.windowFailures,
        windowRateLimits: row.windowRateLimits,
        openUntil: row.openUntil ?? null,
        lastErrorCode: row.lastErrorCode ?? null,
        lastErrorKind: row.lastErrorKind ?? null,
        lastFailureAt: row.lastFailureAt ?? null,
        lastSuccessAt: row.lastSuccessAt ?? null,
      })),
      metrics: Array.from(grouped.values()).map((acc) => ({
        provider: acc.provider,
        model: acc.model,
        capability: acc.capability,
        workload: acc.workload,
        requests: acc.requests,
        successes: acc.successes,
        failures: acc.failures,
        rateLimits: acc.rateLimits,
        quotaExhausted: acc.quotaExhausted,
        fallbacks: acc.fallbacks,
        shed: acc.shed,
        avgLatencyMs: acc.requests > 0 ? Math.round(acc.totalLatencyMs / acc.requests) : 0,
        maxLatencyMs: acc.maxLatencyMs,
        promptTokens: acc.promptTokens,
        completionTokens: acc.completionTokens,
      })),
    };
  },
});

export const resetProviderCircuit = mutation({
  args: { key: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const row = await ctx.db.query("aiProviderHealth").withIndex("by_key", (b) => b.eq("key", args.key)).unique();
    if (!row) throw new ConvexError({ code: "NOT_FOUND" });
    const now = Date.now();
    await ctx.db.patch(row._id, {
      state: "closed",
      consecutiveFailures: 0,
      windowStartedAt: now,
      windowFailures: 0,
      windowRateLimits: 0,
      openedAt: undefined,
      openUntil: undefined,
      halfOpenProbeStartedAt: undefined,
      updatedAt: now,
    });
    return true;
  },
});

// ── Action Orchestrators (No Convex AI Gateway required) ───────────────────

async function safeHealthMap(ctx: ActionCtx, capability: AiCapability): Promise<Map<string, CircuitRecord>> {
  try {
    const rows = await ctx.runQuery(internal.aiRouter.healthSnapshot, { capability });
    return new Map(rows.map((row) => [row.key, row]));
  } catch {
    return new Map();
  }
}

async function safeClaimProbe(ctx: ActionCtx, key: string): Promise<boolean> {
  try {
    return await ctx.runMutation(internal.aiRouter.tryClaimHalfOpenProbe, { key });
  } catch {
    return true;
  }
}

async function safeRecordSuccess(ctx: ActionCtx, target: AiTarget, healthByKey: Map<string, CircuitRecord>): Promise<void> {
  const existing = healthByKey.get(target.key);
  if (!existing || (existing.state === "closed" && existing.consecutiveFailures === 0 && existing.windowFailures === 0 && existing.windowRateLimits === 0)) {
    return;
  }
  try {
    await ctx.runMutation(internal.aiRouter.recordSuccess, { key: target.key });
  } catch {
    // Telemetry must never break a live response.
  }
}

async function safeRecordFailure(ctx: ActionCtx, target: AiTarget, error: AiRouterError): Promise<void> {
  if (!shouldTripCircuit(error.kind)) return;
  try {
    await ctx.runMutation(internal.aiRouter.recordFailure, {
      key: target.key,
      provider: target.provider,
      model: target.model,
      capability: target.capability,
      errorCode: error.code,
      errorKind: error.kind,
      ...(error.retryAfterMs !== undefined ? { retryAfterMs: error.retryAfterMs } : {}),
    });
  } catch {
    // Telemetry must never mask the provider error.
  }
}

async function safeRecordMetric(ctx: ActionCtx, args: {
  provider: string;
  model: string;
  capability: AiCapability;
  workload: AiWorkload;
  success: boolean;
  errorKind?: string;
  fallbackUsed: boolean;
  shed?: boolean;
  latencyMs: number;
  promptTokens?: number;
  completionTokens?: number;
}): Promise<void> {
  try {
    await ctx.runMutation(internal.aiRouter.recordMetric, args);
  } catch {
    // Telemetry must never break a live response.
  }
}

async function executeWithFailover<T>(args: {
  ctx: ActionCtx;
  capability: AiCapability;
  workload: AiWorkload;
  targets: AiTarget[];
  notConfiguredCode: string;
  authorize?: () => Promise<boolean>;
  invoke: (target: AiTarget) => Promise<{ result: T; promptTokens?: number; completionTokens?: number }>;
}): Promise<{ result: T; target: AiTarget; fallbackUsed: boolean; attempt: number; latencyMs: number; promptTokens: number; completionTokens: number }> {
  const { ctx, capability, workload, targets, notConfiguredCode, authorize, invoke } = args;
  if (targets.length === 0) {
    throw new AiRouterError({ code: notConfiguredCode, kind: "non_retryable" });
  }

  const now = Date.now();
  const healthByKey = await safeHealthMap(ctx, capability);
  if (shouldShedWorkload({ workload, targets, healthByKey, now })) {
    await safeRecordMetric(ctx, {
      provider: targets[0].provider,
      model: targets[0].model,
      capability,
      workload,
      success: false,
      errorKind: "rate_limit",
      fallbackUsed: false,
      shed: true,
      latencyMs: 0,
    });
    throw new AiRouterError({
      code: "AI_LOAD_SHED",
      kind: "rate_limit",
      provider: targets[0].provider,
      model: targets[0].model,
    });
  }

  const { active, soonestOpenUntil } = orderTargetsByHealth(targets, healthByKey, now);
  if (active.length === 0) {
    const retryAfterMs = soonestOpenUntil !== null ? Math.max(1_000, soonestOpenUntil - now) : CIRCUIT_DEFAULTS.openCooldownMs;
    await safeRecordMetric(ctx, {
      provider: targets[0].provider,
      model: targets[0].model,
      capability,
      workload,
      success: false,
      errorKind: "rate_limit",
      fallbackUsed: false,
      latencyMs: 0,
    });
    throw new AiRouterError({
      code: "ALL_PROVIDERS_CIRCUIT_OPEN",
      kind: "rate_limit",
      provider: targets[0].provider,
      model: targets[0].model,
      retryAfterMs,
    });
  }

  const primaryKey = targets[0].key;
  let lastError: AiRouterError | null = null;
  let attempt = 0;

  for (const { target, isProbe } of active) {
    if (isProbe && !(await safeClaimProbe(ctx, target.key))) {
      continue;
    }
    if (authorize && !(await authorize())) {
      throw new AiRouterError({ code: "AI_ASSISTANT_PAUSED", kind: "aborted", provider: target.provider, model: target.model });
    }
    attempt += 1;
    const fallbackUsed = target.key !== primaryKey || attempt > 1;
    const startedAt = Date.now();
    try {
      const invoked = await invoke(target);
      const latencyMs = Date.now() - startedAt;
      await safeRecordSuccess(ctx, target, healthByKey);
      await safeRecordMetric(ctx, {
        provider: target.provider,
        model: target.model,
        capability,
        workload,
        success: true,
        fallbackUsed,
        latencyMs,
        promptTokens: invoked.promptTokens ?? 0,
        completionTokens: invoked.completionTokens ?? 0,
      });
      return {
        result: invoked.result,
        target,
        fallbackUsed,
        attempt,
        latencyMs,
        promptTokens: invoked.promptTokens ?? 0,
        completionTokens: invoked.completionTokens ?? 0,
      };
    } catch (error) {
      const latencyMs = Date.now() - startedAt;
      const routerError = error instanceof AiRouterError
        ? error
        : new AiRouterError({
            code: error instanceof Error ? error.message : "AI_REQUEST_FAILED",
            kind: "transient",
            provider: target.provider,
            model: target.model,
          });
      if (routerError.kind === "aborted") throw routerError;
      lastError = routerError;
      await safeRecordFailure(ctx, target, routerError);
      await safeRecordMetric(ctx, {
        provider: target.provider,
        model: target.model,
        capability,
        workload,
        success: false,
        errorKind: routerError.kind,
        fallbackUsed,
        latencyMs,
      });
      if (!isRetryableErrorKind(routerError.kind)) {
        throw routerError;
      }
      if (attempt < active.length) {
        console.warn("ai_provider_failover", JSON.stringify({
          workload,
          fromProvider: target.provider,
          fromModel: target.model,
          errorCode: routerError.code,
          errorKind: routerError.kind,
          attempt,
        }));
      }
    }
  }

  throw lastError ?? new AiRouterError({
    code: "ALL_PROVIDERS_UNAVAILABLE",
    kind: "rate_limit",
    provider: targets[0].provider,
    model: targets[0].model,
    retryAfterMs: CIRCUIT_DEFAULTS.openCooldownMs,
  });
}

export async function runChatCompletion(ctx: ActionCtx, args: {
  workload: AiWorkload;
  messages: ChatMessage[];
  temperature: number;
  maxTokens: number;
  reasoningEffort?: "low" | "medium" | "high";
  timeoutMs?: number;
  rejectTruncated?: boolean;
  authorize?: () => Promise<boolean>;
  validate?: (text: string) => void;
}): Promise<ChatCompletionResult> {
  const targets = resolveChatChain(args.workload);
  const timeoutMs = resolveProviderTimeoutMs(args.timeoutMs ?? 10_000);
  const outcome = await executeWithFailover({
    ctx,
    capability: "chat",
    workload: args.workload,
    targets,
    notConfiguredCode: "AI_PROVIDER_NOT_CONFIGURED",
    authorize: args.authorize,
    invoke: async (target) => {
      const response = await callChatProvider({
        target,
        messages: args.messages,
        temperature: args.temperature,
        maxTokens: args.maxTokens,
        reasoningEffort: args.reasoningEffort,
        timeoutMs,
        rejectTruncated: args.rejectTruncated,
      });
      if (args.validate) args.validate(response.text);
      return {
        result: response,
        promptTokens: response.promptTokens,
        completionTokens: response.completionTokens,
      };
    },
  });
  return {
    text: outcome.result.text,
    provider: outcome.target.provider,
    model: outcome.target.model,
    fallbackUsed: outcome.fallbackUsed,
    attempt: outcome.attempt,
    latencyMs: outcome.latencyMs,
    finishReason: outcome.result.finishReason,
    promptTokens: outcome.promptTokens,
    completionTokens: outcome.completionTokens,
  };
}

export async function runChatStream(ctx: ActionCtx, args: {
  workload: AiWorkload;
  messages: ChatMessage[];
  temperature: number;
  maxTokens: number;
  reasoningEffort?: "low" | "medium" | "high";
  timeoutMs?: number;
}): Promise<ChatStreamResult> {
  const targets = resolveChatChain(args.workload);
  const timeoutMs = resolveProviderTimeoutMs(args.timeoutMs ?? 30_000);
  const outcome = await executeWithFailover({
    ctx,
    capability: "chat",
    workload: args.workload,
    targets,
    notConfiguredCode: "AI_PROVIDER_NOT_CONFIGURED",
    invoke: async (target) => {
      const stream = await openChatStreamProvider({
        target,
        messages: args.messages,
        temperature: args.temperature,
        maxTokens: args.maxTokens,
        reasoningEffort: args.reasoningEffort,
        timeoutMs,
      });
      return { result: stream };
    },
  });
  return {
    stream: outcome.result,
    provider: outcome.target.provider,
    model: outcome.target.model,
    fallbackUsed: outcome.fallbackUsed,
    attempt: outcome.attempt,
    latencyMs: outcome.latencyMs,
  };
}

export async function runTranscription(ctx: ActionCtx, args: {
  audio: Blob;
  fileName?: string;
  timeoutMs?: number;
  canProcess?: () => Promise<boolean>;
}): Promise<TranscriptionResult> {
  const targets = resolveTranscriptionChain();
  const outcome = await executeWithFailover({
    ctx,
    capability: "transcription",
    workload: "transcription",
    targets,
    notConfiguredCode: "OPENAI_TRANSCRIPTION_NOT_CONFIGURED",
    authorize: args.canProcess,
    invoke: async (target) => {
      const result = await callTranscriptionProvider({
        target,
        audio: args.audio,
        fileName: args.fileName,
        timeoutMs: args.timeoutMs,
        canProcess: args.canProcess,
      });
      return { result };
    },
  });
  return {
    text: outcome.result.text,
    ...(outcome.result.language ? { language: outcome.result.language } : {}),
    provider: outcome.target.provider,
    model: outcome.target.model,
    fallbackUsed: outcome.fallbackUsed,
    attempt: outcome.attempt,
    latencyMs: outcome.latencyMs,
  };
}

export async function runVisionAnalysis(ctx: ActionCtx, args: {
  prompt: string;
  dataUrl: string;
  maxTokens?: number;
  timeoutMs?: number;
  authorize?: () => Promise<boolean>;
}): Promise<VisionResult> {
  const targets = resolveVisionChain();
  const timeoutMs = resolveProviderTimeoutMs(args.timeoutMs ?? 45_000);
  const outcome = await executeWithFailover({
    ctx,
    capability: "vision",
    workload: "vision",
    targets,
    notConfiguredCode: "OPENAI_IMAGE_NOT_CONFIGURED",
    authorize: args.authorize,
    invoke: async (target) => {
      const result = await callVisionProvider({
        target,
        prompt: args.prompt,
        dataUrl: args.dataUrl,
        maxTokens: args.maxTokens ?? 700,
        timeoutMs,
      });
      return {
        result,
        promptTokens: result.promptTokens,
        completionTokens: result.completionTokens,
      };
    },
  });
  return {
    text: outcome.result.text,
    provider: outcome.target.provider,
    model: outcome.target.model,
    fallbackUsed: outcome.fallbackUsed,
    attempt: outcome.attempt,
    latencyMs: outcome.latencyMs,
    promptTokens: outcome.promptTokens,
    completionTokens: outcome.completionTokens,
  };
}

export type { AiProvider, AiTarget, AiCapability, AiWorkload };
