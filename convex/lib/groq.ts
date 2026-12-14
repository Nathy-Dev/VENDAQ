export const GROQ_CHAT_URL = "https://api.groq.com/openai/v1/chat/completions";

const REASONING_MODEL = /gpt-oss|deepseek-r1|qwq/i;

/**
 * Reasoning models such as openai/gpt-oss draw hidden reasoning tokens from the
 * completion budget. A small max_tokens can therefore return an empty answer or
 * a half-written JSON object, which used to look like the assistant going silent.
 * Always budget for reasoning, and cap effort where latency matters.
 */
export function groqChatOptions(model: string, maxCompletionTokens: number, reasoningEffort?: "low" | "medium" | "high") {
  return {
    max_completion_tokens: maxCompletionTokens,
    ...(reasoningEffort && REASONING_MODEL.test(model) ? { reasoning_effort: reasoningEffort } : {}),
  };
}

/** Compress a Groq failure into a short, log-safe code without leaking the body. */
export function groqFailureCode(status: number, body: string): string {
  let code = "";
  try {
    const parsed = JSON.parse(body) as { error?: { code?: unknown; type?: unknown } };
    const value = parsed.error?.code ?? parsed.error?.type;
    if (typeof value === "string") code = value.replace(/[^A-Za-z0-9_]/g, "_").slice(0, 60);
  } catch {
    // The body was not JSON; the status is still enough to diagnose.
  }
  return `GROQ_HTTP_${status}${code ? `_${code}` : ""}`;
}
