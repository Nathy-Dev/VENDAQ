import { groqChatOptions, groqFailureCode, GROQ_CHAT_URL } from "./groq";
import {
  audioExtension,
  NIGERIAN_SPEECH_PROMPT,
  resolveTranscriptionModel,
  transcribeWithOpenAI,
  transcriptionErrorCode,
  transcriptionHttpError,
  transcriptionLanguage,
} from "./openaiTranscription";

export type AiProvider = "groq" | "openai" | "anthropic" | "gemini" | "openai_compatible";
export type AiCapability = "chat" | "transcription" | "vision";
export type AiWorkload =
  | "reply"
  | "qualification"
  | "followup_draft"
  | "followup_suggestion"
  | "prompt_generation"
  | "transcription"
  | "vision";
export type AiPriority = "P0" | "P1" | "P2" | "P3";
export type AiErrorKind = "rate_limit" | "quota_exhausted" | "auth" | "transient" | "non_retryable" | "aborted";
export type CircuitState = "closed" | "open" | "half_open";

export type AiTarget = {
  key: string;
  provider: AiProvider;
  model: string;
  capability: AiCapability;
  apiKey: string;
  baseUrl?: string;
};

export type CircuitRecord = {
  key: string;
  provider: AiProvider;
  model: string;
  capability: AiCapability;
  state: CircuitState;
  consecutiveFailures: number;
  windowStartedAt: number;
  windowFailures: number;
  windowRateLimits: number;
  openedAt?: number;
  openUntil?: number;
  halfOpenProbeStartedAt?: number;
  lastErrorCode?: string;
  lastErrorKind?: string;
  lastFailureAt?: number;
  lastSuccessAt?: number;
  updatedAt: number;
};

export type ChatMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

export type ChatCompletionResult = {
  text: string;
  provider: AiProvider;
  model: string;
  fallbackUsed: boolean;
  attempt: number;
  latencyMs: number;
  finishReason?: string;
  promptTokens: number;
  completionTokens: number;
};

export type ChatStreamResult = {
  stream: ReadableStream<Uint8Array>;
  provider: AiProvider;
  model: string;
  fallbackUsed: boolean;
  attempt: number;
  latencyMs: number;
};

export type TranscriptionResult = {
  text: string;
  language?: string;
  provider: AiProvider;
  model: string;
  fallbackUsed: boolean;
  attempt: number;
  latencyMs: number;
};

export type VisionResult = {
  text: string;
  provider: AiProvider;
  model: string;
  fallbackUsed: boolean;
  attempt: number;
  latencyMs: number;
  promptTokens: number;
  completionTokens: number;
};

export const WORKLOAD_PRIORITY: Record<AiWorkload, AiPriority> = {
  reply: "P0",
  transcription: "P1",
  vision: "P1",
  qualification: "P2",
  followup_draft: "P2",
  followup_suggestion: "P2",
  prompt_generation: "P3",
};

export const CIRCUIT_DEFAULTS = {
  failureThreshold: 3,
  windowFailureThreshold: 5,
  rateLimitThreshold: 2,
  windowMs: 60_000,
  openCooldownMs: 45_000,
  quotaCooldownMs: 300_000,
  authCooldownMs: 600_000,
  halfOpenProbeTimeoutMs: 30_000,
  minRetryAfterMs: 1_000,
  maxRetryAfterMs: 300_000,
  metricsRetentionMs: 14 * 86_400_000,
} as const;

const QUOTA_CODES = new Set([
  "billing_hard_limit_reached",
  "billing_not_active",
  "credit_balance_exhausted",
  "insufficient_quota",
  "organization_spend_limit_exceeded",
  "organization_usage_limit_exceeded",
  "project_spend_limit_exceeded",
  "quota_exceeded",
  "resource_exhausted",
]);

const OPENAI_REASONING_MODEL = /^(?:o[1-9]|gpt-5)/i;

const KNOWN_PROVIDERS = new Set<AiProvider>(["groq", "openai", "anthropic", "gemini", "openai_compatible"]);

export class AiRouterError extends Error {
  readonly code: string;
  readonly kind: AiErrorKind;
  readonly status?: number;
  readonly provider?: AiProvider;
  readonly model?: string;
  readonly retryAfterMs?: number;

  constructor(args: {
    code: string;
    kind: AiErrorKind;
    status?: number;
    provider?: AiProvider;
    model?: string;
    retryAfterMs?: number;
  }) {
    super(args.code);
    this.name = "AiRouterError";
    this.code = args.code;
    this.kind = args.kind;
    this.status = args.status;
    this.provider = args.provider;
    this.model = args.model;
    this.retryAfterMs = args.retryAfterMs;
  }
}

export function isRetryableErrorKind(kind: AiErrorKind): boolean {
  return kind === "rate_limit" || kind === "quota_exhausted" || kind === "auth" || kind === "transient";
}

export function isTransientRetryableKind(kind: AiErrorKind): boolean {
  return kind === "rate_limit" || kind === "quota_exhausted" || kind === "transient";
}

export function shouldTripCircuit(kind: AiErrorKind): boolean {
  return kind === "rate_limit" || kind === "quota_exhausted" || kind === "auth" || kind === "transient";
}

export function providerTargetKey(provider: AiProvider, model: string, capability: AiCapability): string {
  return `${provider}:${capability}:${model}`;
}

export function parseRetryAfterMs(headerValue: string | null | undefined, now = Date.now()): number | undefined {
  if (!headerValue) return undefined;
  const trimmed = headerValue.trim();
  if (!trimmed) return undefined;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const ms = Math.round(Number(trimmed) * 1_000);
    return Number.isFinite(ms) ? Math.min(CIRCUIT_DEFAULTS.maxRetryAfterMs, Math.max(CIRCUIT_DEFAULTS.minRetryAfterMs, ms)) : undefined;
  }
  const parsed = Date.parse(trimmed);
  if (Number.isFinite(parsed)) {
    const ms = Math.max(0, parsed - now);
    if (ms === 0) return CIRCUIT_DEFAULTS.minRetryAfterMs;
    return Math.min(CIRCUIT_DEFAULTS.maxRetryAfterMs, Math.max(CIRCUIT_DEFAULTS.minRetryAfterMs, ms));
  }
  return undefined;
}

export function backoffWithJitterMs(args: {
  baseMs: number;
  attempt: number;
  maxMs: number;
  retryAfterMs?: number;
  random?: number;
}): number {
  const exponential = Math.min(args.maxMs, args.baseMs * (2 ** Math.max(0, args.attempt)));
  const floor = args.retryAfterMs !== undefined ? Math.min(args.maxMs, Math.max(exponential, args.retryAfterMs)) : exponential;
  const factor = 0.8 + (Math.min(1, Math.max(0, args.random ?? Math.random())) * 0.4);
  return Math.round(Math.min(args.maxMs, floor * factor));
}

function extractProviderCode(body: string): string | undefined {
  try {
    const parsed = JSON.parse(body) as { error?: { code?: unknown; type?: unknown; status?: unknown } };
    const value = parsed.error?.code ?? parsed.error?.type ?? parsed.error?.status;
    if (typeof value === "string" && value.trim()) return value.trim();
  } catch {
    // Provider body is untrusted and may not be JSON.
  }
  return undefined;
}

function sanitizeErrorFragment(value: string | undefined): string {
  return value ? value.replace(/[^A-Za-z0-9_]/g, "_").slice(0, 60) : "";
}

export function providerFailureCode(provider: AiProvider, capability: AiCapability, status: number, body: string): string {
  if (provider === "groq" && capability === "chat") return groqFailureCode(status, body);
  if (provider === "openai" && capability === "transcription") return transcriptionHttpError(status, extractProviderCode(body));
  if (provider === "openai" && capability === "vision") {
    if (status === 401 || status === 403) return "OPENAI_IMAGE_AUTH_FAILED";
    if (status === 413) return "IMAGE_SIZE_NOT_SUPPORTED";
    if (status === 429) return "OPENAI_IMAGE_RATE_LIMITED";
    return `OPENAI_IMAGE_HTTP_${status}`;
  }
  const code = sanitizeErrorFragment(extractProviderCode(body));
  return `${provider.toUpperCase()}_HTTP_${status}${code ? `_${code}` : ""}`;
}

export function classifyHttpFailure(
  provider: AiProvider,
  model: string,
  capability: AiCapability,
  status: number,
  body: string,
  retryAfterHeader?: string | null,
): AiRouterError {
  const providerCode = extractProviderCode(body)?.toLowerCase();
  const code = providerFailureCode(provider, capability, status, body);
  const retryAfterMs = parseRetryAfterMs(retryAfterHeader);

  if (status === 401 || status === 403) {
    return new AiRouterError({ code, kind: "auth", status, provider, model, retryAfterMs });
  }
  if (status === 429) {
    const quota = code === "OPENAI_TRANSCRIPTION_QUOTA_EXHAUSTED" || (providerCode ? QUOTA_CODES.has(providerCode) : false);
    return new AiRouterError({ code, kind: quota ? "quota_exhausted" : "rate_limit", status, provider, model, retryAfterMs });
  }
  if (status === 408 || status === 409 || status === 425 || status >= 500 || status === 529) {
    return new AiRouterError({ code, kind: "transient", status, provider, model, retryAfterMs });
  }
  // OpenAI's billing errors occasionally return 402.
  if (status === 402) {
    return new AiRouterError({ code, kind: "quota_exhausted", status, provider, model, retryAfterMs });
  }
  return new AiRouterError({ code, kind: "non_retryable", status, provider, model });
}

export function classifyThrownError(
  provider: AiProvider,
  model: string,
  capability: AiCapability,
  error: unknown,
): AiRouterError {
  if (error instanceof AiRouterError) return error;
  const message = error instanceof Error ? error.message : String(error ?? "UNKNOWN");
  if (message === "AI_ASSISTANT_PAUSED") {
    return new AiRouterError({ code: "AI_ASSISTANT_PAUSED", kind: "aborted", provider, model });
  }
  if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")) {
    const code = provider === "openai" && capability === "vision"
      ? "OPENAI_IMAGE_TIMEOUT"
      : provider === "openai" && capability === "transcription"
        ? "OPENAI_TRANSCRIPTION_TIMEOUT"
        : `${provider.toUpperCase()}_TIMEOUT`;
    return new AiRouterError({ code, kind: "transient", provider, model });
  }
  if (capability === "transcription" && provider === "openai") {
    const code = transcriptionErrorCode(error);
    if (code === "OPENAI_TRANSCRIPTION_QUOTA_EXHAUSTED") {
      return new AiRouterError({ code, kind: "quota_exhausted", provider, model });
    }
    if (code === "OPENAI_TRANSCRIPTION_RATE_LIMITED") {
      return new AiRouterError({ code, kind: "rate_limit", provider, model });
    }
    if (code === "OPENAI_TRANSCRIPTION_AUTH_FAILED") {
      return new AiRouterError({ code, kind: "auth", provider, model });
    }
    if (code === "AUDIO_SIZE_NOT_SUPPORTED" || code === "OPENAI_TRANSCRIPTION_HTTP_400") {
      return new AiRouterError({ code, kind: "non_retryable", provider, model });
    }
    const statusMatch = /^OPENAI_TRANSCRIPTION_HTTP_(\d{3})$/.exec(code);
    if (statusMatch) {
      const status = Number(statusMatch[1]);
      return new AiRouterError({
        code,
        kind: status === 408 || status === 409 || status >= 500 ? "transient" : "non_retryable",
        status,
        provider,
        model,
      });
    }
    return new AiRouterError({ code, kind: "transient", provider, model });
  }
  return new AiRouterError({
    code: /^[A-Z0-9_]{3,80}$/.test(message) ? message : `${provider.toUpperCase()}_REQUEST_FAILED`,
    kind: "transient",
    provider,
    model,
  });
}

// ── Circuit Breaker Pure Transitions ────────────────────────────────────────

export type CircuitAvailability = "available" | "probe_due" | "open";

export function evaluateCircuitAvailability(record: CircuitRecord | null | undefined, now: number): CircuitAvailability {
  if (!record || record.state === "closed") return "available";
  if (record.state === "open") {
    return (record.openUntil ?? 0) <= now ? "probe_due" : "open";
  }
  // half_open: allow a new probe only if no active probe started recently.
  const startedAt = record.halfOpenProbeStartedAt ?? 0;
  return startedAt + CIRCUIT_DEFAULTS.halfOpenProbeTimeoutMs <= now ? "probe_due" : "open";
}

export function transitionCircuitOnFailure(args: {
  existing: CircuitRecord | null;
  target: Pick<AiTarget, "key" | "provider" | "model" | "capability">;
  error: AiRouterError;
  now: number;
}): CircuitRecord {
  const { existing, target, error, now } = args;
  const windowReset = !existing || existing.windowStartedAt + CIRCUIT_DEFAULTS.windowMs <= now;
  const windowStartedAt = windowReset ? now : existing.windowStartedAt;
  const windowFailures = (windowReset ? 0 : existing.windowFailures) + 1;
  const windowRateLimits = (windowReset ? 0 : existing.windowRateLimits) + (error.kind === "rate_limit" ? 1 : 0);
  const consecutiveFailures = (existing?.consecutiveFailures ?? 0) + 1;

  const immediateOpen =
    error.kind === "quota_exhausted" ||
    error.kind === "auth" ||
    existing?.state === "half_open";
  const thresholdTripped =
    consecutiveFailures >= CIRCUIT_DEFAULTS.failureThreshold ||
    windowFailures >= CIRCUIT_DEFAULTS.windowFailureThreshold ||
    windowRateLimits >= CIRCUIT_DEFAULTS.rateLimitThreshold;

  const open = immediateOpen || thresholdTripped || existing?.state === "open";
  const baseCooldown =
    error.kind === "auth"
      ? CIRCUIT_DEFAULTS.authCooldownMs
      : error.kind === "quota_exhausted"
        ? CIRCUIT_DEFAULTS.quotaCooldownMs
        : CIRCUIT_DEFAULTS.openCooldownMs;
  const cooldownMs = error.retryAfterMs !== undefined ? Math.max(baseCooldown, error.retryAfterMs) : baseCooldown;

  return {
    key: target.key,
    provider: target.provider,
    model: target.model,
    capability: target.capability,
    state: open ? "open" : "closed",
    consecutiveFailures,
    windowStartedAt,
    windowFailures,
    windowRateLimits,
    ...(open ? { openedAt: existing?.state === "open" ? (existing.openedAt ?? now) : now, openUntil: now + cooldownMs } : {}),
    halfOpenProbeStartedAt: undefined,
    lastErrorCode: error.code.slice(0, 120),
    lastErrorKind: error.kind,
    lastFailureAt: now,
    ...(existing?.lastSuccessAt !== undefined ? { lastSuccessAt: existing.lastSuccessAt } : {}),
    updatedAt: now,
  };
}

export function shouldShedWorkload(args: {
  workload: AiWorkload;
  targets: AiTarget[];
  healthByKey: Map<string, CircuitRecord>;
  now: number;
  envShedLevel?: string;
}): boolean {
  const priority = WORKLOAD_PRIORITY[args.workload];
  if (priority === "P0" || priority === "P1") return false;
  const level = (args.envShedLevel ?? process.env.AI_LOAD_SHED_LEVEL ?? "").trim().toLowerCase();
  if (level === "all_background" && (priority === "P2" || priority === "P3")) return true;
  if (level === "degraded" && priority === "P2") return true;
  if (args.targets.length === 0) return false;
  const availabilities = args.targets.map((target) => evaluateCircuitAvailability(args.healthByKey.get(target.key), args.now));
  const healthyCount = availabilities.filter((status) => status === "available").length;
  // Shed P2 background work when no provider is cleanly closed so P0/P1 traffic
  // gets 100% of recovery probe headroom.
  if (priority === "P2" && healthyCount === 0) return true;
  // Also shed P2 if the primary provider is open and only a single fallback remains
  // in degraded/rate-limited mode — wait, allow healthy secondary fallback to run P2
  // only when healthyCount >= 1. If every target is open/probe_due, shed.
  return false;
}

export function orderTargetsByHealth(
  targets: AiTarget[],
  healthByKey: Map<string, CircuitRecord>,
  now: number,
): { active: Array<{ target: AiTarget; isProbe: boolean }>; soonestOpenUntil: number | null } {
  const closed: Array<{ target: AiTarget; isProbe: boolean }> = [];
  const probes: Array<{ target: AiTarget; isProbe: boolean }> = [];
  let soonestOpenUntil: number | null = null;

  for (const target of targets) {
    const record = healthByKey.get(target.key);
    const availability = evaluateCircuitAvailability(record, now);
    if (availability === "available") {
      closed.push({ target, isProbe: false });
    } else if (availability === "probe_due") {
      probes.push({ target, isProbe: true });
    } else {
      const openUntil = record?.openUntil ?? (now + CIRCUIT_DEFAULTS.openCooldownMs);
      if (soonestOpenUntil === null || openUntil < soonestOpenUntil) {
        soonestOpenUntil = openUntil;
      }
    }
  }
  return { active: [...closed, ...probes], soonestOpenUntil };
}

// ── Env-Driven Provider Chain Resolution ────────────────────────────────────

function parseCustomBaseUrl(raw: string | undefined): string | undefined {
  const value = raw?.trim().replace(/\/+$/, "");
  if (!value) return undefined;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:") return undefined;
    return value;
  } catch {
    return undefined;
  }
}

function apiKeyForProvider(provider: AiProvider): string | undefined {
  switch (provider) {
    case "groq": return process.env.GROQ_API_KEY?.trim() || undefined;
    case "openai": return process.env.OPENAI_API_KEY?.trim() || undefined;
    case "anthropic": return process.env.ANTHROPIC_API_KEY?.trim() || undefined;
    case "gemini": return process.env.GEMINI_API_KEY?.trim() || undefined;
    case "openai_compatible": return process.env.AI_CUSTOM_API_KEY?.trim() || undefined;
  }
}

function buildTarget(provider: AiProvider, model: string, capability: AiCapability): AiTarget | null {
  const trimmedModel = model.trim();
  const apiKey = apiKeyForProvider(provider);
  if (!trimmedModel || !apiKey) return null;
  if (provider === "openai_compatible") {
    const baseUrl = parseCustomBaseUrl(process.env.AI_CUSTOM_BASE_URL);
    if (!baseUrl) return null;
    return { key: providerTargetKey(provider, trimmedModel, capability), provider, model: trimmedModel, capability, apiKey, baseUrl };
  }
  return { key: providerTargetKey(provider, trimmedModel, capability), provider, model: trimmedModel, capability, apiKey };
}

function parseModelChainSpec(spec: string, capability: AiCapability): AiTarget[] {
  const targets: AiTarget[] = [];
  const seen = new Set<string>();
  for (const entry of spec.split(",")) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const colon = trimmed.indexOf(":");
    if (colon <= 0) continue;
    const provider = trimmed.slice(0, colon).trim().toLowerCase() as AiProvider;
    const model = trimmed.slice(colon + 1).trim();
    if (!KNOWN_PROVIDERS.has(provider) || !model) continue;
    const target = buildTarget(provider, model, capability);
    if (target && !seen.has(target.key)) {
      seen.add(target.key);
      targets.push(target);
    }
  }
  return targets;
}

function dedupeTargets(candidates: Array<AiTarget | null>): AiTarget[] {
  const result: AiTarget[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (!candidate || seen.has(candidate.key)) continue;
    seen.add(candidate.key);
    result.push(candidate);
  }
  return result;
}

export function resolveChatChain(workload: AiWorkload): AiTarget[] {
  const workloadEnv =
    workload === "reply" ? process.env.AI_REPLY_MODEL_CHAIN
      : workload === "qualification" ? process.env.AI_QUALIFICATION_MODEL_CHAIN
        : workload === "followup_draft" || workload === "followup_suggestion" ? process.env.AI_FOLLOWUP_MODEL_CHAIN
          : workload === "prompt_generation" ? process.env.AI_PROMPT_MODEL_CHAIN
            : undefined;
  const explicitSpec = workloadEnv?.trim() || process.env.AI_CHAT_MODEL_CHAIN?.trim();
  if (explicitSpec) {
    const parsed = parseModelChainSpec(explicitSpec, "chat");
    if (parsed.length > 0) return parsed;
  }

  // Default cross-provider order: Groq primary → OpenAI → Anthropic → Gemini → custom → Groq secondary model.
  // Keeping cross-provider fallbacks before a second Groq model ensures an org-wide
  // Groq 429 or outage immediately routes to independent infrastructure.
  return dedupeTargets([
    process.env.GROQ_LLM_MODEL ? buildTarget("groq", process.env.GROQ_LLM_MODEL, "chat") : null,
    process.env.OPENAI_LLM_MODEL ? buildTarget("openai", process.env.OPENAI_LLM_MODEL, "chat") : null,
    process.env.ANTHROPIC_LLM_MODEL ? buildTarget("anthropic", process.env.ANTHROPIC_LLM_MODEL, "chat") : null,
    process.env.GEMINI_LLM_MODEL ? buildTarget("gemini", process.env.GEMINI_LLM_MODEL, "chat") : null,
    process.env.AI_CUSTOM_MODEL ? buildTarget("openai_compatible", process.env.AI_CUSTOM_MODEL, "chat") : null,
    process.env.GROQ_FALLBACK_LLM_MODEL ? buildTarget("groq", process.env.GROQ_FALLBACK_LLM_MODEL, "chat") : null,
  ]);
}

export function resolveTranscriptionChain(): AiTarget[] {
  const explicitSpec = process.env.AI_TRANSCRIPTION_MODEL_CHAIN?.trim();
  if (explicitSpec) {
    const parsed = parseModelChainSpec(explicitSpec, "transcription");
    if (parsed.length > 0) return parsed;
  }
  // Groq Whisper is only enabled when GROQ_TRANSCRIPTION_MODEL is explicitly set
  // so audio is never silently sent to an unapproved subprocessor.
  return dedupeTargets([
    buildTarget("openai", resolveTranscriptionModel(process.env.OPENAI_TRANSCRIPTION_MODEL), "transcription"),
    process.env.GROQ_TRANSCRIPTION_MODEL ? buildTarget("groq", process.env.GROQ_TRANSCRIPTION_MODEL, "transcription") : null,
  ]);
}

export function resolveVisionChain(): AiTarget[] {
  const explicitSpec = process.env.AI_VISION_MODEL_CHAIN?.trim();
  if (explicitSpec) {
    const parsed = parseModelChainSpec(explicitSpec, "vision");
    if (parsed.length > 0) return parsed;
  }
  // Gemini Vision is only enabled when GEMINI_VISION_MODEL is explicitly set.
  return dedupeTargets([
    process.env.OPENAI_VISION_MODEL ? buildTarget("openai", process.env.OPENAI_VISION_MODEL, "vision") : null,
    process.env.GEMINI_VISION_MODEL ? buildTarget("gemini", process.env.GEMINI_VISION_MODEL, "vision") : null,
  ]);
}

export function resolveProviderTimeoutMs(fallbackMs: number): number {
  const raw = Number(process.env.AI_PROVIDER_TIMEOUT_MS);
  if (Number.isFinite(raw) && raw >= 1_000 && raw <= 60_000) return Math.floor(raw);
  return fallbackMs;
}

// ── Provider HTTP Adapters ──────────────────────────────────────────────────

function extractOpenAiUsage(payload: unknown): { promptTokens: number; completionTokens: number } {
  const usage = (payload as { usage?: { prompt_tokens?: unknown; completion_tokens?: unknown; input_tokens?: unknown; output_tokens?: unknown } } | null)?.usage;
  const promptTokens = typeof usage?.prompt_tokens === "number" ? usage.prompt_tokens : typeof usage?.input_tokens === "number" ? usage.input_tokens : 0;
  const completionTokens = typeof usage?.completion_tokens === "number" ? usage.completion_tokens : typeof usage?.output_tokens === "number" ? usage.output_tokens : 0;
  return {
    promptTokens: Math.max(0, Math.floor(promptTokens)),
    completionTokens: Math.max(0, Math.floor(completionTokens)),
  };
}

function openAiCompatibleChatUrl(target: AiTarget): string {
  if (target.provider === "groq") return GROQ_CHAT_URL;
  if (target.provider === "openai") return "https://api.openai.com/v1/chat/completions";
  if (target.provider === "gemini") return "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
  return `${target.baseUrl}/chat/completions`;
}

function openAiCompatibleChatBody(args: {
  target: AiTarget;
  messages: ChatMessage[];
  temperature: number;
  maxTokens: number;
  reasoningEffort?: "low" | "medium" | "high";
  stream?: boolean;
}): Record<string, unknown> {
  const { target, messages, temperature, maxTokens, reasoningEffort, stream } = args;
  if (target.provider === "groq") {
    return {
      model: target.model,
      temperature,
      ...groqChatOptions(target.model, maxTokens, reasoningEffort),
      ...(stream ? { stream: true } : {}),
      messages,
    };
  }
  if (target.provider === "openai") {
    const isReasoning = OPENAI_REASONING_MODEL.test(target.model);
    return {
      model: target.model,
      ...(isReasoning ? {} : { temperature }),
      max_completion_tokens: maxTokens,
      ...(isReasoning && reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
      store: false,
      ...(stream ? { stream: true } : {}),
      messages,
    };
  }
  // Gemini OpenAI-compatible & custom OpenAI-compatible providers.
  return {
    model: target.model,
    temperature,
    max_tokens: maxTokens,
    ...(stream ? { stream: true } : {}),
    messages,
  };
}

function anthropicRequestPayload(args: {
  target: AiTarget;
  messages: ChatMessage[];
  temperature: number;
  maxTokens: number;
  stream?: boolean;
}): Record<string, unknown> {
  const systemParts: string[] = [];
  const conversation: Array<{ role: "user" | "assistant"; content: string }> = [];
  for (const message of args.messages) {
    if (message.role === "system") {
      if (message.content.trim()) systemParts.push(message.content);
      continue;
    }
    const previous = conversation.at(-1);
    if (previous && previous.role === message.role) {
      previous.content = `${previous.content}\n\n${message.content}`;
    } else {
      conversation.push({ role: message.role, content: message.content });
    }
  }
  // Anthropic requires the first non-system turn to be from the user.
  if (conversation.length === 0 || conversation[0].role !== "user") {
    conversation.unshift({ role: "user", content: "Please respond." });
  }
  return {
    model: args.target.model,
    max_tokens: args.maxTokens,
    temperature: args.temperature,
    ...(systemParts.length ? { system: systemParts.join("\n\n") } : {}),
    messages: conversation,
    ...(args.stream ? { stream: true } : {}),
  };
}

export async function callChatProvider(args: {
  target: AiTarget;
  messages: ChatMessage[];
  temperature: number;
  maxTokens: number;
  reasoningEffort?: "low" | "medium" | "high";
  timeoutMs: number;
  rejectTruncated?: boolean;
}): Promise<{ text: string; finishReason?: string; promptTokens: number; completionTokens: number }> {
  const { target, timeoutMs } = args;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    if (target.provider === "anthropic") {
      const response = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": target.apiKey,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify(anthropicRequestPayload(args)),
        signal: controller.signal,
      });
      if (!response.ok) {
        const body = await response.text().catch(() => "");
        throw classifyHttpFailure(target.provider, target.model, "chat", response.status, body, response.headers.get("retry-after"));
      }
      const result = await response.json() as {
        content?: Array<{ type?: unknown; text?: unknown }>;
        stop_reason?: string;
        usage?: { input_tokens?: number; output_tokens?: number };
      };
      const finishReason = result.stop_reason === "max_tokens" ? "length" : result.stop_reason;
      if (args.rejectTruncated && finishReason === "length") {
        throw new AiRouterError({ code: "AI_GENERATION_TRUNCATED", kind: "transient", provider: target.provider, model: target.model });
      }
      const text = (result.content ?? [])
        .filter((block) => block.type === "text" && typeof block.text === "string")
        .map((block) => String(block.text))
        .join("");
      if (!text.trim()) {
        throw new AiRouterError({ code: "AI_GENERATION_EMPTY", kind: "transient", provider: target.provider, model: target.model });
      }
      return {
        text,
        finishReason,
        promptTokens: Math.max(0, Math.floor(result.usage?.input_tokens ?? 0)),
        completionTokens: Math.max(0, Math.floor(result.usage?.output_tokens ?? 0)),
      };
    }

    const response = await fetch(openAiCompatibleChatUrl(target), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${target.apiKey}`,
      },
      body: JSON.stringify(openAiCompatibleChatBody(args)),
      signal: controller.signal,
    });
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw classifyHttpFailure(target.provider, target.model, "chat", response.status, body, response.headers.get("retry-after"));
    }
    const result = await response.json() as {
      choices?: Array<{ message?: { content?: string }; finish_reason?: string }>;
      usage?: unknown;
    };
    const choice = result.choices?.[0];
    if (args.rejectTruncated && choice?.finish_reason === "length") {
      throw new AiRouterError({ code: "AI_GENERATION_TRUNCATED", kind: "transient", provider: target.provider, model: target.model });
    }
    const text = choice?.message?.content ?? "";
    if (!text.trim()) {
      throw new AiRouterError({ code: "AI_GENERATION_EMPTY", kind: "transient", provider: target.provider, model: target.model });
    }
    const usage = extractOpenAiUsage(result);
    return { text, finishReason: choice?.finish_reason, ...usage };
  } catch (error) {
    throw classifyThrownError(target.provider, target.model, "chat", error);
  } finally {
    clearTimeout(timer);
  }
}

function sseToPlainTextStream(body: ReadableStream<Uint8Array>, provider: AiProvider): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const reader = body.getReader();
  let buffer = "";

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          return;
        }
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? "";
        let emitted = false;
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:")) continue;
          const payload = trimmed.slice(5).trim();
          if (!payload || payload === "[DONE]") continue;
          try {
            if (provider === "anthropic") {
              const event = JSON.parse(payload) as { type?: string; delta?: { type?: string; text?: string } };
              if (event.type === "content_block_delta" && event.delta?.type === "text_delta" && typeof event.delta.text === "string" && event.delta.text) {
                controller.enqueue(encoder.encode(event.delta.text));
                emitted = true;
              }
            } else {
              const event = JSON.parse(payload) as { choices?: Array<{ delta?: { content?: string } }> };
              const chunk = event.choices?.[0]?.delta?.content;
              if (typeof chunk === "string" && chunk) {
                controller.enqueue(encoder.encode(chunk));
                emitted = true;
              }
            }
          } catch {
            // Skip malformed provider SSE lines.
          }
        }
        if (emitted) return;
      }
    },
    async cancel(reason) {
      await reader.cancel(reason);
    },
  });
}

export async function openChatStreamProvider(args: {
  target: AiTarget;
  messages: ChatMessage[];
  temperature: number;
  maxTokens: number;
  reasoningEffort?: "low" | "medium" | "high";
  timeoutMs: number;
}): Promise<ReadableStream<Uint8Array>> {
  const { target, timeoutMs } = args;
  try {
    const response = target.provider === "anthropic"
      ? await fetch("https://api.anthropic.com/v1/messages", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-api-key": target.apiKey,
            "anthropic-version": "2023-06-01",
          },
          body: JSON.stringify(anthropicRequestPayload({ ...args, stream: true })),
          signal: AbortSignal.timeout(timeoutMs),
        })
      : await fetch(openAiCompatibleChatUrl(target), {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${target.apiKey}`,
          },
          body: JSON.stringify(openAiCompatibleChatBody({ ...args, stream: true })),
          signal: AbortSignal.timeout(timeoutMs),
        });

    if (!response.ok || !response.body) {
      const body = await response.text().catch(() => "");
      throw classifyHttpFailure(target.provider, target.model, "chat", response.status || 502, body, response.headers.get("retry-after"));
    }
    return sseToPlainTextStream(response.body, target.provider);
  } catch (error) {
    throw classifyThrownError(target.provider, target.model, "chat", error);
  }
}

export async function callTranscriptionProvider(args: {
  target: AiTarget;
  audio: Blob;
  fileName?: string;
  timeoutMs?: number;
  canProcess?: () => Promise<boolean>;
}): Promise<{ text: string; language?: string }> {
  const { target, audio, fileName, timeoutMs, canProcess } = args;
  if (target.provider === "openai") {
    try {
      return await transcribeWithOpenAI({
        audio,
        apiKey: target.apiKey,
        model: target.model,
        fileName,
        timeoutMs,
        canProcess,
      });
    } catch (error) {
      throw classifyThrownError(target.provider, target.model, "transcription", error);
    }
  }
  if (target.provider === "groq") {
    if (canProcess && !(await canProcess())) {
      throw new AiRouterError({ code: "AI_ASSISTANT_PAUSED", kind: "aborted", provider: target.provider, model: target.model });
    }
    const mimeType = audio.type.split(";")[0].trim().toLowerCase() || "audio/ogg";
    const form = new FormData();
    form.append("file", audio, fileName ?? `voice-note.${audioExtension(mimeType)}`);
    form.append("model", target.model);
    form.append("prompt", NIGERIAN_SPEECH_PROMPT);
    form.append("response_format", "verbose_json");
    try {
      const response = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
        method: "POST",
        headers: { Authorization: `Bearer ${target.apiKey}` },
        body: form,
        signal: AbortSignal.timeout(timeoutMs ?? 45_000),
      });
      if (!response.ok) {
        const body = await response.text().catch(() => "");
        throw classifyHttpFailure(target.provider, target.model, "transcription", response.status, body, response.headers.get("retry-after"));
      }
      const result = await response.json() as { text?: unknown; language?: unknown; languages?: unknown };
      const language = transcriptionLanguage(result);
      return {
        text: typeof result.text === "string" ? result.text : "",
        ...(language ? { language } : {}),
      };
    } catch (error) {
      throw classifyThrownError(target.provider, target.model, "transcription", error);
    }
  }
  throw new AiRouterError({ code: "TRANSCRIPTION_PROVIDER_UNSUPPORTED", kind: "non_retryable", provider: target.provider, model: target.model });
}

function responsesApiText(result: {
  output_text?: unknown;
  output?: Array<{ content?: Array<{ type?: unknown; text?: unknown }> }>;
}): string {
  if (typeof result.output_text === "string") return result.output_text;
  for (const output of result.output ?? []) {
    for (const content of output.content ?? []) {
      if (content.type === "output_text" && typeof content.text === "string") return content.text;
    }
  }
  return "";
}

export async function callVisionProvider(args: {
  target: AiTarget;
  prompt: string;
  dataUrl: string;
  maxTokens: number;
  timeoutMs: number;
}): Promise<{ text: string; promptTokens: number; completionTokens: number }> {
  const { target, prompt, dataUrl, maxTokens, timeoutMs } = args;
  try {
    if (target.provider === "openai") {
      const response = await fetch("https://api.openai.com/v1/responses", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${target.apiKey}` },
        body: JSON.stringify({
          model: target.model,
          input: [{ role: "user", content: [{ type: "input_text", text: prompt }, { type: "input_image", image_url: dataUrl, detail: "low" }] }],
          max_output_tokens: maxTokens,
          store: false,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        const body = await response.text().catch(() => "");
        throw classifyHttpFailure(target.provider, target.model, "vision", response.status, body, response.headers.get("retry-after"));
      }
      const result = await response.json() as {
        output_text?: unknown;
        output?: Array<{ content?: Array<{ type?: unknown; text?: unknown }> }>;
        usage?: unknown;
      };
      const text = responsesApiText(result).trim();
      if (!text) {
        throw new AiRouterError({ code: "OPENAI_IMAGE_EMPTY_RESULT", kind: "transient", provider: target.provider, model: target.model });
      }
      return { text, ...extractOpenAiUsage(result) };
    }

    if (target.provider === "gemini") {
      const response = await fetch("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${target.apiKey}` },
        body: JSON.stringify({
          model: target.model,
          max_tokens: maxTokens,
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: prompt },
                { type: "image_url", image_url: { url: dataUrl } },
              ],
            },
          ],
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        const body = await response.text().catch(() => "");
        throw classifyHttpFailure(target.provider, target.model, "vision", response.status, body, response.headers.get("retry-after"));
      }
      const result = await response.json() as { choices?: Array<{ message?: { content?: string } }>; usage?: unknown };
      const text = result.choices?.[0]?.message?.content?.trim() ?? "";
      if (!text) {
        throw new AiRouterError({ code: "GEMINI_IMAGE_EMPTY_RESULT", kind: "transient", provider: target.provider, model: target.model });
      }
      return { text, ...extractOpenAiUsage(result) };
    }

    throw new AiRouterError({ code: "VISION_PROVIDER_UNSUPPORTED", kind: "non_retryable", provider: target.provider, model: target.model });
  } catch (error) {
    throw classifyThrownError(target.provider, target.model, "vision", error);
  }
}
