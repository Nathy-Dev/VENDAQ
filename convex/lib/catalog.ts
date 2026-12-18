import { v } from "convex/values";

/**
 * Product/service catalogue primitives.
 *
 * Prices are stored as integer kobo (like billing amounts) so quoting is exact.
 * Matching is deterministic and runs before the general assistant; the model is
 * never asked to invent or copy a price from free text.
 */

export const catalogItemKind = v.union(v.literal("product"), v.literal("service"));
export const catalogAvailability = v.union(v.literal("in_stock"), v.literal("made_to_order"), v.literal("out_of_stock"));
export const catalogQuoteMode = v.union(v.literal("auto"), v.literal("owner_only"));
export const catalogMediaResourceType = v.union(v.literal("image"), v.literal("video"));

export const catalogVariant = v.object({
  label: v.string(),
  options: v.array(v.string()),
});

export const catalogMedia = v.object({
  publicId: v.string(),
  url: v.string(),
  resourceType: catalogMediaResourceType,
  format: v.optional(v.string()),
  bytes: v.optional(v.number()),
  width: v.optional(v.number()),
  height: v.optional(v.number()),
  durationMs: v.optional(v.number()),
  thumbnailUrl: v.optional(v.string()),
});

export const MAX_CATALOG_ITEMS_PER_BUSINESS = 200;
export const MAX_CATALOG_MEDIA_PER_ITEM = 6;
// WhatsApp limits: images up to 5 MB (JPEG/PNG/WebP) and videos up to 16 MB
// (MP4). Evolution Go only uploads the same image types and video/mp4, so
// anything outside these bounds would upload to Cloudinary but fail at send.
export const MAX_CATALOG_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_CATALOG_VIDEO_BYTES = 16 * 1024 * 1024;
const ALLOWED_IMAGE_FORMATS = new Set(["jpg", "jpeg", "png", "webp"]);
const ALLOWED_VIDEO_FORMATS = new Set(["mp4"]);

export type CatalogKind = "product" | "service";
export type CatalogAvailability = "in_stock" | "made_to_order" | "out_of_stock";
export type CatalogQuoteMode = "auto" | "owner_only";
export type CatalogMediaResourceType = "image" | "video";

export type CatalogMediaInput = {
  publicId: string;
  url: string;
  resourceType: CatalogMediaResourceType;
  format?: string;
  bytes?: number;
  width?: number;
  height?: number;
  durationMs?: number;
  thumbnailUrl?: string;
};

export type CatalogMatcherItem = {
  id: string;
  kind: CatalogKind;
  name: string;
  aliases: string[];
  category?: string;
};

// Words that describe the question rather than the product. Keeping them out of
// the token set stops "how much is it" from matching every item.
const STOPWORDS = new Set([
  "a", "abeg", "about", "after", "all", "am", "an", "and", "any", "are", "as", "at", "be", "been",
  "before", "be", "biko", "but", "buy", "can", "catalog", "catalogue", "cost", "costs", "could",
  "did", "do", "does", "for", "from", "get", "give", "got", "have", "has", "hello", "hi", "how",
  "i", "if", "in", "is", "it", "its", "just", "kind", "kinds", "let", "like", "list", "make",
  "me", "money", "much", "my", "naira", "need", "not", "of", "on", "one", "or", "order", "our",
  "pls", "please", "price", "prices", "send", "she", "show", "so", "some", "still", "tell", "than",
  "thank", "thanks", "that", "the", "their", "them", "there", "these", "they", "this", "those",
  "to", "u", "una", "us", "want", "was", "we", "were", "wetin", "what", "whats", "when", "where",
  "which", "who", "why", "will", "with", "would", "you", "your", "colour", "colours", "color",
  "colors", "size", "sizes", "picture", "pictures", "photo", "photos", "video", "videos", "sample",
  "samples", "available", "availability", "stock", "shop", "store", "sell", "selling", "dey", "na",
]);

const PRODUCT_INTENT = /\b(?:price|prices|pricing|cost|costs|how much|how mush|wetin be|wetin dey|do you (?:have|sell|stock|get)|did you have|you get|una get|available|availability|in stock|out of stock|send (?:me )?(?:the )?(?:picture|pictures|photo|photos|video|videos|sample|samples)|pictures|photos|videos|examples?|demos?|what sizes|which sizes|sizes|colours|colors|price list|catalogue|catalog|show me|can i see|could i see|may i see|want to see|let me see|can i view|ask(?:ed|ing)? (?:me |us |you )?to see|try(?:ing)? to see|wanna see|would like to see|'d like to see|look like|(?:what|how) does [a-z0-9 ]{1,50} look|have a look|take a look|a (?:picture|photo|video|sample|image|example|demo|pic|clip) of)\b/i;
const PRICE_INTENT = /\b(?:price|prices|pricing|cost|costs|how much|how mush|wetin be|how many naira|naira|amount)\b/i;
const MEDIA_INTENT = /\b(?:picture|pictures|photo|photos|photograph|photographs|video|videos|sample|samples|image|images|media|example|examples|demo|demos|pic|pics|clip|clips|snapshot|snapshots|vid|vids)\b/i;
// An explicit request verb next to what the customer wants to see. Used on its
// own so a price question that also asks to see media ("show me the pictures
// and the price") still sends the media, while "show me the price" and "how
// much is the picture frame?" do not.
const EXPLICIT_MEDIA = "(?:pictures?|photos?|photographs?|videos?|samples?|images?|examples?|demos?|media|pics?|clips?|snapshots?|vids?)";
const MEDIA_REQUEST = new RegExp(
  [
    // "see/show/view the pictures", "can I look at it", "show me the product".
    // Not "see the product price" or "show me the product cost".
    `\\b(?:see|view|watch|look\\s+at|show)\\s+(?:(?:me|us|some|the|a|an|any|your|more)\\s+)*(?:${EXPLICIT_MEDIA}|it|them|am|dem|this|that|product|products|item|items|service|services)(?!\\s+(?:s\\s+)?(?:price|prices|cost|costs|pricing|fee|fees|amount|details?|info|information|sizes?|colours?|colors?|variants?|specs?|specifications?))\\b`,
    // "send/share the photos" only counts with a media noun: "send it" may
    // refer to an address or document the customer asked for earlier. Not
    // "send me the video price".
    `\\b(?:send|share|get|drop|forward)\\s+(?:(?:me|us|some|the|a|an|any|your|more)\\s+)*${EXPLICIT_MEDIA}(?!\\s+(?:price|prices|cost|costs|pricing|fee|fees|amount|details?|info|information|sizes?|colours?|colors?|variants?))\\b`,
    // "a picture of the abaya", "a video of it".
    `\\b${EXPLICIT_MEDIA}\\s+of\\b`,
  ].join("|"),
  "i",
);
const PLURAL_MEDIA_INTENT = /\b(?:pictures|photos|photographs|videos|samples|images|examples|demos|pics|clips|snapshots|vids)\b/i;
// "the price of the pictures", "photo price": the media noun belongs to the
// price question, not to a request to see media.
const PRICE_OF_MEDIA = new RegExp(
  `\\b(?:price|prices|pricing|cost|costs|fee|fees|amount)s?\\s+(?:of|for)\\s+(?:(?:the|a|an|your|this|that|those|these)\\s+)?(?:${EXPLICIT_MEDIA}|it|them)\\b`
  + `|\\b(?:${EXPLICIT_MEDIA})\\s+(?:price|prices|pricing|cost|costs|fee|fees|amount)\\b`
  + `|\\bhow much\\s+(?:is|are|for|do|does|would|will)\\s+(?:(?:the|a|an|your|this|that|those|these)\\s+)?${EXPLICIT_MEDIA}\\b`,
  "i",
);
// "I watched your video, how much?" refers to media the customer already has,
// not a request to see more. An explicit new request in the same message
// ("I saw the video, can I see pictures?") still counts. "Got" is deliberately
// absent: "have you got pictures?" is a request for media.
const PAST_MEDIA_REFERENCE = new RegExp(
  `\\b(?:saw|seen|watched|viewed|received)\\s+(?:(?:the|your|a|an|some|those|these|that)\\s+)*${EXPLICIT_MEDIA}\\b`,
  "i",
);
// "Can I see the abaya price?" / "show me the cost" targets the price, not
// the photos. "How much" is handled separately by PRICE_OF_MEDIA so a combined
// "Can I see the abaya and how much?" still sends both.
const VIEW_ASKS_PRICE = /\b(?:see|view|look\s+at|show)\b.{0,50}\b(?:price|prices|pricing|cost|costs|fee|fees)\b/i;
// "I don't want pictures", "don't send photos", "no need for videos" are not
// requests to see anything. Questions such as "don't you have pictures?" are
// intentionally not matched because they ask for the media.
const NO_MEDIA_REQUEST = new RegExp(
  [
    `\\b(?:don(?: t)?|dont|do not|didn(?: t)?|did not|never)\\s+(?:really\\s+)?(?:want|ask(?:ed)?|need)\\s+(?:(?:to\\s+)?(?:see|view|get|receive|have)\\s+)?(?:(?:any|the|a|an|more|that|this)\\s+)?(?:${EXPLICIT_MEDIA}|it|them|the\\s+(?:product|service|item))\\b`,
    `\\b(?:don(?: t)?|dont|do not|stop)\\s+(?:sending|showing|sharing|send|show|share)\\s+(?:(?:me|us|any|the|a|an|more)\\s+)*(?:${EXPLICIT_MEDIA}|it|them|the\\s+(?:product|service|item))\\b`,
    `\\bno need (?:for )?(?:(?:a|an|the|any)\\s+)?(?:${EXPLICIT_MEDIA}|to\\s+see\\s+(?:it|them|the\\s+(?:product|service|item)))\\b`,
    `\\bnot (?:asking|looking|trying)\\s+(?:for|to\\s+(?:see|view))\\s+(?:(?:any|the|a|an|more)\\s+)?(?:${EXPLICIT_MEDIA}|it|them|the\\s+(?:product|service|item))\\b`,
    `\\b(?:wasn|weren|isn|aren)(?: t)?\\s+(?:asking|looking|trying)\\s+(?:for|to\\s+(?:see|view))\\s+(?:(?:any|the|a|an|more)\\s+)?(?:${EXPLICIT_MEDIA}|it|them|the\\s+(?:product|service|item))\\b`,
    `\\bnot interested in (?:(?:any|the|a|an|more)\\s+)*(?:${EXPLICIT_MEDIA}|seeing\\s+(?:it|them|the\\s+(?:product|service|item)))\\b`,
  ].join("|"),
  "i",
);
// "Can I see your catalogue?" or "what do you sell?" asks for the list, not
// for a photo or video of one item.
const CATALOGUE_LISTING_REQUEST = /\b(?:catalogue|catalog|price list|list of (?:products?|services?|items?|goods?)|what (?:do you|you) (?:have|sell|stock))\b/i;
// "Show me the product details", "tell me about the price": an information
// question, not a request to see photos or video.
const DETAILS_REQUEST = new RegExp(
  `\\b(?:show|see|view|tell|give|send|share|get)\\s+(?:me\\s+|us\\s+)?(?:(?:the|some|a|an|any|more|your)\\s+)*(?:(?:product|item|service)\\s+)?(?:details?|info|information|prices?|costs?|pricing|specs?|specifications?|description)\\b`
  + `|\\b(?:details?|info|information|prices?|costs?|pricing|specs?|specifications?|description)\\s+(?:of|for|about|on)\\s+(?:the\\s+|this\\s+|that\\s+)?(?:product|item|service|it|them)\\b`,
  "i",
);
const VIEW_INTENT = new RegExp(
  [
    // "Can I see it?" / "can I view" / "can I look at it" — but "can I see if
    // it is available" or "can I see how much it costs" is a condition, not a
    // request for images.
    "(?:can|could|may|fit)\\s+i\\s+(?:(?:please|pls|also|just)\\s+)?(?:see|view|look\\s+at)(?!\\s+(?:if|whether|where|when|who|why|how\\s+(?:to|much|many)|what\\s+(?:it\\s+(?:costs?|prices?)|the\\s+(?:costs?|prices?)|(?:available\\s+)?(?:sizes?|colours?|colors?|prices?|costs?|variants?|options?))|(?:(?:the|your|a)\\s+)?(?:available\\s+)?(?:price|prices|cost|costs|details?|info|information|location|address|directions?|sizes?|colours?|colors?|variants?|options?))\\b)",
    // "Can you show ..." / "show me ..." (not "show me how to ...").
    "(?:can|could|will|would)\\s+(?:you|u)\\s+(?:please\\s+)?show\\b(?!\\s+(?:me\\s+)?(?:how|why|when|where|if|whether)\\b)",
    "show\\s+me(?!\\s+(?:how|why|when|where|if|whether|(?:some|the|a|an|more|your)?\\s*(?:available\\s+)?(?:details?|info|information|price|prices|cost|costs|pricing|sizes?|colours?|colors?|variants?|options?|location|address|directions?))\\b)",
    "show\\s+(?:(?:the|a|an|some)\\s+)?(?:product|service|item|it|them|this|that|something|anything|pictures?|photos?|videos?|samples?|images?|examples?|demos?|media|pics?|clips?)\\b",
    // "I want to see it" / "I was asking to see the product" / "let me see".
    "(?:want(?:ed|ing)?|need(?:ed|ing)?)\\s+(?:me\\s+|us\\s+)?to\\s+(?:see|view|look\\s+at)(?!\\s+(?:if|whether|how\\s+(?:to|much|many)|what\\s+(?:it|the)\\s+(?:costs?|prices?))\\b)",
    "wanna\\s+(?:see|view|look\\s+at)(?!\\s+(?:if|whether|how\\s+(?:to|much|many))\\b)",
    "(?:(?:would|will)\\s+(?:like|love)|'?d\\s+(?:like|love))\\s+to\\s+(?:see|view|look\\s+at)(?!\\s+(?:if|whether|how\\s+(?:to|much|many))\\b)",
    "(?:ask(?:ed|ing)?|try(?:ing)?)\\s+(?:me\\s+|us\\s+|you\\s+)?to\\s+(?:see|view|look\\s+at)(?!\\s+(?:if|whether|how\\s+(?:to|much|many))\\b)",
    "let\\s+me\\s+(?:see|view|look\\s+at)(?!\\s+(?:if|whether|how\\s+(?:to|much|many))\\b)",
    // "Can I have a look at it?" / "let me have a look".
    "(?:can|could|may)\\s+i\\s+(?:have|take)\\s+a\\s+look\\b",
    "(?:let\\s+me|i\\s+want\\s+to)\\s+(?:have|take)\\s+a\\s+look\\b",
    // "What does it look like?" / "how does the abaya look?"
    "(?:what|how)\\s+(?:does|do|is|are|will|would)\\s+(?:it|they|this|that|the\\s+[a-z0-9]+(?:\\s+[a-z0-9]+){0,3})\\s+look(?:\\s+like)?\\b",
  ]
    .map((pattern) => `\\b(?:${pattern})`)
    .join("|"),
  "i",
);
// Words that only point back to an item already discussed ("the product",
// "pictures", "an example") instead of naming one. They let a follow-up
// resolve to the last catalogue item in the conversation without matching an
// unrelated item.
const GENERIC_REFERENCE_TOKENS = new Set([
  "see", "view", "look", "product", "service", "item", "thing", "something", "anything",
  "media", "image", "more", "detail", "info", "information", "about", "picture", "photo",
  "video", "sample", "example", "demo", "pic", "clip", "snapshot", "ones", "stuff",
  "am", "dem", "vid", "photograph", "work", "works", "portfolio",
]);
// Conversational filler around a follow-up ("I was asking to see it", "can I
// see an example, maybe a picture"). These never name an item, but they are
// kept out of STOPWORDS so product names that use them as adjectives ("Full
// Set", "Original Leather") still match normally. Noun-like words that could
// belong to a product name are deliberately left out.
const GENERIC_FILLER_TOKENS = new Set([
  "again", "also", "another", "ask", "asked", "asking", "better", "clear", "clearer",
  "clearly", "closer", "closeup", "different", "discuss", "discussed", "discussing",
  "don", "doesn", "isn", "aren", "wasn", "weren", "won", "couldn", "wouldn", "shouldn",
  "haven", "hasn", "hadn", "ain", "drop", "dropping", "earlier", "forward", "forwarding",
  "gonna", "gotta", "kindly", "looking", "maybe", "meant", "mention", "mentioned", "mean",
  "now", "once", "other", "perhaps", "plz", "probably", "really", "referring", "said",
  "same", "saying", "seeing", "sending", "sent", "share", "shared", "sharing", "showing",
  "talk", "talked", "talking", "too", "tried", "trying", "viewing", "wan", "wanna",
  "wanted", "wanting", "watching", "dis", "dat", "saw", "seen", "watched", "viewed",
  "received",
]);
// Words that frame a question ("can I see") but are not part of what the
// customer asked about, so gap keys stay stable across wordings.
const QUESTION_WORDS = new Set(["see", "view", "look", "fit", "show", "can", "could", "may", "would", "will", "wanna", "need"]);
// "Abeg" is a common polite filler in Nigerian messages ("abeg show me the
// pics"), so it only signals bargaining when paired with a price-cutting word.
const BARGAIN_INTENT = /\b(?:last price|best price|final price|reduce|discount|negotiate|cheaper|lower the|manage|beat (?:the )?price|price drop|whats? your last|abeg\s+(?:reduce|discount|lower|consider|manage|do (?:something|better)|last|best|final))\b/i;
const BOOKING_INTENT = /\b(?:book|booking|appointment|appointments|schedule|reschedule|slot|slots|cancel my)\b/i;
// When the customer states an amount they are usually negotiating, not asking a
// catalogue question. Leave those to the commercial-review gate and the owner.
const STATED_AMOUNT = /[₦$€£¥]|\b(?:ngn|naira|kobo)\b|\b\d[\d,.]*\s*(?:k|m|thousand|million)\b/i;

export function normalizeCatalogText(value: string): string {
  return value
    .normalize("NFKC")
    .replace(/[​-‍﻿]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function stemCatalogToken(token: string): string {
  if (token.length <= 3) return token;
  if (token.endsWith("ies") && token.length > 4) return `${token.slice(0, -3)}y`;
  if (/(?:ses|xes|zes|ches|shes)$/.test(token)) return token.slice(0, -2);
  if (token.endsWith("s") && !token.endsWith("ss")) return token.slice(0, -1);
  return token;
}

export function catalogTokens(value: string): string[] {
  return [...new Set(
    normalizeCatalogText(value)
      .split(" ")
      .filter((token) => token.length > 1 && !STOPWORDS.has(token))
      .map(stemCatalogToken),
  )];
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function containsPhrase(haystack: string, phrase: string) {
  if (!phrase) return false;
  return new RegExp(`(?:^| )${escapeRegExp(phrase)}(?: |$)`).test(haystack);
}

function coverageScore(phrase: string, query: string, queryTokens: Set<string>) {
  const phraseTokens = catalogTokens(phrase);
  if (phraseTokens.length === 0) return 0;
  const overlap = phraseTokens.filter((token) => queryTokens.has(token)).length;
  if (overlap === 0) return 0;
  if (containsPhrase(query, normalizeCatalogText(phrase))) return 18;
  const ratio = overlap / phraseTokens.length;
  if (ratio === 1) return 10;
  if (ratio >= 0.5) return 8;
  return overlap * 2;
}

export type CatalogMatch<T extends CatalogMatcherItem = CatalogMatcherItem> =
  | { kind: "none"; gapKey: string | null }
  | { kind: "single"; item: T; score: number }
  | { kind: "ambiguous"; items: T[]; score: number };

export function matchCatalogItems<T extends CatalogMatcherItem>(query: string, items: T[]): CatalogMatch<T> {
  const normalizedQuery = normalizeCatalogText(query);
  const queryTokens = new Set(catalogTokens(query));
  const scored = items
    .map((item) => {
      let score = coverageScore(item.name, normalizedQuery, queryTokens);
      for (const alias of item.aliases) score = Math.max(score, coverageScore(alias, normalizedQuery, queryTokens));
      if (item.category) {
        const categoryTokens = catalogTokens(item.category);
        if (categoryTokens.length && categoryTokens.every((token) => queryTokens.has(token))) score += 4;
      }
      return { item, score };
    })
    .filter((entry) => entry.score >= 6)
    .sort((a, b) => b.score - a.score);

  const gapKey = catalogGapKey(query);
  const best = scored[0];
  if (!best) return { kind: "none", gapKey };
  const second = scored.find((entry) => entry.item.id !== best.item.id);
  if (second && second.score >= 8 && second.score >= best.score - 2) {
    return { kind: "ambiguous", items: scored.slice(0, 3).map((entry) => entry.item), score: best.score };
  }
  if (best.score < 8) return { kind: "none", gapKey };
  return { kind: "single", item: best.item, score: best.score };
}

export function catalogGapKey(value: string): string | null {
  const tokens = catalogTokens(value);
  if (tokens.length === 0) return null;
  const subject = tokens.filter((token) => !QUESTION_WORDS.has(token) && !GENERIC_FILLER_TOKENS.has(token) && !GENERIC_REFERENCE_TOKENS.has(token));
  const chosen = subject.length > 0 ? subject : tokens;
  return chosen.slice(0, 6).join(" ").slice(0, 80);
}

export function significantCatalogTokenCount(value: string): number {
  return catalogTokens(value).length;
}

export function isCatalogInfoIntent(value: string): boolean {
  return PRODUCT_INTENT.test(normalizeCatalogText(value)) || PRODUCT_INTENT.test(value);
}

export function asksCatalogPrice(value: string): boolean {
  return PRICE_INTENT.test(value);
}

export function asksCatalogMedia(value: string): boolean {
  const normalized = normalizeCatalogText(value);
  if (!normalized) return false;
  if (NO_MEDIA_REQUEST.test(normalized)) return false;
  const explicitRequest = MEDIA_REQUEST.test(normalized);
  const pluralMedia = PLURAL_MEDIA_INTENT.test(normalized);
  const viewRequest = VIEW_INTENT.test(normalized);
  const pastReference = PAST_MEDIA_REFERENCE.test(normalized);
  if (asksCatalogPrice(value)) {
    if (PRICE_OF_MEDIA.test(normalized)) return false;
    const priceSafeView = viewRequest && !DETAILS_REQUEST.test(normalized) && !pastReference && !VIEW_ASKS_PRICE.test(normalized);
    if (pastReference) return explicitRequest || priceSafeView;
    // "Can I see the price and pictures?" or "Can I see the abaya and how
    // much?" asks both; an explicit media request, plural media noun, or a
    // view request that is not itself about price/details sends media too.
    return explicitRequest || pluralMedia || priceSafeView;
  }
  if (pastReference) {
    if (!explicitRequest && !viewRequest) return false;
    return true;
  }
  if (DETAILS_REQUEST.test(normalized) && !explicitRequest && !pluralMedia) return false;
  if (CATALOGUE_LISTING_REQUEST.test(normalized) && !explicitRequest && !pluralMedia) return false;
  if (explicitRequest || pluralMedia || viewRequest) return true;
  // A lone media noun ("Do you have a picture?") is a media request; "Do you
  // sell video editing?" names a service and is not.
  return MEDIA_INTENT.test(normalized) && isGenericCatalogReference(value);
}

export function isGenericCatalogReference(value: string): boolean {
  const normalized = normalizeCatalogText(value);
  if (!normalized || NO_MEDIA_REQUEST.test(normalized)) return false;
  const words = normalized
    .split(" ")
    .filter((word) => word.length > 1 && word !== "t");
  if (words.length === 0) return false;
  // Check every word before stopword removal: media nouns such as "picture"
  // are both stopwords for matching and generic references for follow-ups.
  return words.every((word) => (
    STOPWORDS.has(word)
    || GENERIC_REFERENCE_TOKENS.has(word)
    || GENERIC_FILLER_TOKENS.has(word)
    || GENERIC_REFERENCE_TOKENS.has(stemCatalogToken(word))
    || GENERIC_FILLER_TOKENS.has(stemCatalogToken(word))
  ));
}

export function isBargainingTurn(value: string): boolean {
  return BARGAIN_INTENT.test(normalizeCatalogText(value)) || BARGAIN_INTENT.test(value);
}

export function isBookingTurn(value: string): boolean {
  return BOOKING_INTENT.test(normalizeCatalogText(value)) || BOOKING_INTENT.test(value);
}

export function containsStatedAmount(value: string): boolean {
  return STATED_AMOUNT.test(value);
}

export function formatNaira(kobo: number): string {
  const whole = Math.floor(Math.abs(kobo) / 100);
  const remainder = Math.abs(kobo) % 100;
  const grouped = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const sign = kobo < 0 ? "-" : "";
  return remainder === 0 ? `${sign}₦${grouped}` : `${sign}₦${grouped}.${String(remainder).padStart(2, "0")}`;
}

export type CatalogReplyItem = CatalogMatcherItem & {
  availability: CatalogAvailability;
  priceKobo?: number;
  priceNote?: string;
  quoteMode: CatalogQuoteMode;
  variants: Array<{ label: string; options: string[] }>;
  mediaCount: number;
};

export type CatalogReplyTone = "friendly" | "professional" | "playful" | null;

export type CatalogReplyOptions = {
  quotePrice: boolean;
  asksPrice: boolean;
  asksMedia: boolean;
  tone: CatalogReplyTone;
};

/**
 * Builds the WhatsApp reply from catalogue fields only. No model is involved, so
 * the price in the message is exactly the saved price. The wording avoids
 * commercial-review trigger words ("price", "payment", "discount") so the reply
 * can pass the dispatch gate; `quotePrice` is what authorizes the amount.
 */
export function composeCatalogReply(item: CatalogReplyItem, options: CatalogReplyOptions): string {
  const availability = item.availability;
  let reply: string;
  if (availability === "out_of_stock") {
    reply = `${item.name} is out of stock right now.`;
    if (options.asksPrice) reply += " The team will confirm the next options with you shortly.";
    return reply;
  }
  reply = options.tone === "professional"
    ? `Yes, ${item.name} is available.`
    : options.tone === "playful"
      ? `Good news — we have ${item.name}.`
      : `Yes — we have ${item.name}.`;
  if (availability === "made_to_order") reply += " It's made to order.";
  if (options.quotePrice && item.priceKobo !== undefined) {
    const note = item.priceNote && !/price|payment|discount|percent|%/i.test(item.priceNote) ? ` ${item.priceNote}` : "";
    reply += ` It's ${formatNaira(item.priceKobo)}${note}.`;
  } else if (options.asksPrice) {
    reply += " The team will confirm the details with you shortly.";
  }
  const variant = item.variants.find((entry) => entry.options.length > 0);
  if (variant) {
    const options = variant.options.slice(0, 5).join(", ");
    const label = variant.label.toLowerCase();
    reply += ` Available in ${label}s: ${options}.`;
    reply += ` Which ${label} would you like?`;
  }
  if (options.asksMedia) {
    reply += item.mediaCount > 0
      ? " I'll send the photos or video here now."
      : " I don't have photos or video to share for it yet.";
  }
  return reply;
}

function catalogMediaFormat(media: { format?: string; url: string }): string {
  const declared = media.format?.trim().toLowerCase();
  if (declared) return declared === "jpeg" ? "jpg" : declared;
  const match = media.url.split(/[?#]/, 1)[0].match(/\.([a-z0-9]{2,5})$/i);
  const extension = match?.[1]?.toLowerCase();
  return extension === "jpeg" ? "jpg" : extension ?? "";
}

/**
 * Media may only be attached from this business's Cloudinary folder. The UI
 * posts the file to Cloudinary directly, so the metadata is checked again when
 * it is saved to Convex.
 */
export function normalizeCatalogMediaInput(value: CatalogMediaInput, businessId: string): CatalogMediaInput {
  const publicId = value.publicId.trim().slice(0, 200);
  const url = value.url.trim().slice(0, 500);
  const prefix = `businesses/${businessId}/`;
  if (!publicId.startsWith(prefix) || publicId.length <= prefix.length) throw new Error("INVALID_CATALOG_MEDIA");
  if (!/^https:\/\/res\.cloudinary\.com\//.test(url)) throw new Error("INVALID_CATALOG_MEDIA");
  if (value.resourceType !== "image" && value.resourceType !== "video") throw new Error("INVALID_CATALOG_MEDIA");
  const bytes = value.bytes;
  if (bytes !== undefined && (!Number.isFinite(bytes) || bytes < 0 || bytes > MAX_CATALOG_VIDEO_BYTES)) throw new Error("INVALID_CATALOG_MEDIA");
  if (value.resourceType === "image" && bytes !== undefined && bytes > MAX_CATALOG_IMAGE_BYTES) throw new Error("INVALID_CATALOG_MEDIA");
  const format = value.format?.trim().slice(0, 12) || undefined;
  const detectedFormat = catalogMediaFormat({ ...(format ? { format } : {}), url });
  const allowedFormats = value.resourceType === "image" ? ALLOWED_IMAGE_FORMATS : ALLOWED_VIDEO_FORMATS;
  if (!allowedFormats.has(detectedFormat)) throw new Error("INVALID_CATALOG_MEDIA");
  const thumbnailUrl = value.thumbnailUrl?.trim().slice(0, 500) || undefined;
  if (thumbnailUrl && !/^https:\/\/res\.cloudinary\.com\//.test(thumbnailUrl)) throw new Error("INVALID_CATALOG_MEDIA");
  return {
    publicId,
    url,
    resourceType: value.resourceType,
    ...(format ? { format } : {}),
    ...(bytes !== undefined ? { bytes } : {}),
    ...(value.width !== undefined && value.width >= 0 ? { width: Math.round(value.width) } : {}),
    ...(value.height !== undefined && value.height >= 0 ? { height: Math.round(value.height) } : {}),
    ...(value.durationMs !== undefined && value.durationMs >= 0 ? { durationMs: Math.round(value.durationMs) } : {}),
    ...(thumbnailUrl ? { thumbnailUrl } : {}),
  };
}
