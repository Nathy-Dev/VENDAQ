const ACK_CORE_WORDS = new Set([
  "ok", "okay", "kk", "k", "alright", "right", "cool", "fine", "good", "great", "nice",
  "noted", "got", "understood", "understand", "thanks", "thank", "thx", "ty", "problem",
  "welcome", "appreciate", "appreciated",
]);
const ACK_TOLERATED_WORDS = new Set([
  ...ACK_CORE_WORDS,
  "it", "you", "u", "i", "we", "oh", "ah", "well", "so", "very", "much", "really", "just",
  "o", "na", "sir", "ma", "madam", "boss", "dear", "a", "lot", "too", "that", "this",
  "all", "please", "pls", "abeg", "thing", "wahala", "now", "then", "for", "the",
  "info", "information", "details", "help", "assistance", "response", "reply", "message",
  "its", "im", "thats", "youre",
  // Short confirmations only count when paired with a clear acknowledgement
  // word. On their own ("Yes", "No", "Done" after a payment request) they can
  // answer a question or report an action, so they must go through the normal
  // model and safety-review path instead of the acknowledgement fallback.
  "yes", "yeah", "yep", "no", "sure", "done",
]);

/**
 * Detects short acknowledgement turns ("okay", "alright, thanks", "got it").
 * These carry no new request, so a failed commercial-gate rewrite can safely
 * fall back to a neutral acknowledgement instead of escalating to the owner.
 */
export function isAcknowledgementTurn(value: string): boolean {
  const normalized = value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/['’`]/g, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized) return false;
  const words = normalized.split(" ").filter(Boolean);
  if (words.length === 0 || words.length > 7) return false;
  if (!words.some((word) => ACK_CORE_WORDS.has(word))) return false;
  return words.every((word) => ACK_TOLERATED_WORDS.has(word));
}

export function safeAcknowledgementReply(value: string): string {
  const lower = value.toLowerCase();
  if (/\b(?:thank|thanks|thx|ty)\b/.test(lower)) return "You're welcome. Let me know if you need anything else.";
  return "Got it. Let me know if you need anything else.";
}

/**
 * A reply that promises an internal team/owner review or check. A simple
 * acknowledgement never needs a handoff, so generated replies matching this on
 * an acknowledgement turn are rewritten or replaced with a neutral reply.
 */
export function looksLikeHandoffReply(value: string): boolean {
  const text = value.toLowerCase().replace(/[’`]/g, "'");
  return /\b(?:(?:pass|passes|passed|passing|forward|forwarded|forwarding|escalate|escalated|escalating)\b.{0,60}\b(?:team|owner|manager|human|agent|staff|review)\b|(?:team|owner|manager|human|staff|someone)\s+(?:will|would|is going to|'ll)\s+(?:review|check|confirm|look into|get back|contact|handle|follow up|reply)\b|(?:pass|send|forward)\s+(?:this|it|your\s+message)\s+(?:to|on to)\s+(?:the\s+)?(?:team|owner|manager|human)\b|(?:let|tell|inform|ask|notify|have)\s+(?:the\s+|our\s+)?(?:team|owner|manager|human|someone)\b|(?:let me|i'll|i will|we'll|we will)\s+(?:check|confirm|verify|review|find out|look into)\b|(?:i'll|i will|we'll|we will)\s+get back to you\b)/.test(text);
}

export const COMMERCIAL_SAFE_REWRITE_RULES = `Rewrite rules for this attempt only:
- Your previous draft was blocked by the safety review for this reply.
- Do not mention pricing, prices, costs, fees, discounts, promos, stock, delivery promises, refunds, bank details, or naira amounts at all.
- Do not mention payment, paying, accounts, receipts, orders, or any money amount.
- Answer the customer's latest message directly using only approved context, or acknowledge it briefly and offer one neutral next step.
- Never say you will pass the message to a team, owner, or someone else unless the customer clearly asked for a human.
- If the customer's latest message is a short acknowledgement, reply briefly and naturally without asking a qualification or budget question.`;
