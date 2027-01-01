import { ConvexError, v } from "convex/values";
import { action, internalAction, internalMutation, internalQuery, mutation, query, type MutationCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { requireBusiness } from "./lib/authorization";
import { billingAccess } from "./lib/billingAccess";
import { canProcessInboxMessage } from "./lib/inboxAi";
import { containsCommercialClaim } from "./lib/suggestions";
import {
  MAX_CATALOG_ITEMS_PER_BUSINESS,
  MAX_CATALOG_MEDIA_PER_ITEM,
  asksCatalogMedia,
  asksCatalogPrice,
  catalogAvailability,
  catalogGapKey,
  catalogItemKind,
  catalogMedia,
  catalogQuoteMode,
  catalogVariant,
  composeCatalogReply,
  containsStatedAmount,
  formatNaira,
  isBargainingTurn,
  isBookingTurn,
  isCatalogInfoIntent,
  isGenericCatalogReference,
  matchCatalogItems,
  normalizeCatalogMediaInput,
  significantCatalogTokenCount,
  type CatalogMatcherItem,
  type CatalogReplyTone,
} from "./lib/catalog";
import {
  cloudinaryConfig,
  cloudinaryDestroyUrl,
  cloudinaryMediaFolder,
  signCloudinaryParams,
} from "./lib/cloudinary";

const MAX_PRICE_KOBO = 100_000_000_000;

const itemValue = v.object({
  id: v.id("catalogItems"),
  kind: catalogItemKind,
  name: v.string(),
  aliases: v.array(v.string()),
  category: v.optional(v.string()),
  description: v.optional(v.string()),
  priceKobo: v.optional(v.number()),
  priceNote: v.optional(v.string()),
  variants: v.array(catalogVariant),
  availability: catalogAvailability,
  stockCount: v.optional(v.number()),
  quoteMode: catalogQuoteMode,
  media: v.array(catalogMedia),
  isActive: v.boolean(),
  sortOrder: v.number(),
  updatedAt: v.number(),
});

const gapValue = v.object({
  id: v.id("catalogGaps"),
  query: v.string(),
  count: v.number(),
  lastSeenAt: v.number(),
});

function clean(value: string, max: number) {
  return value.replaceAll("\u0000", "").replace(/\s+/g, " ").trim().slice(0, max);
}

function itemRow(item: Doc<"catalogItems">) {
  return {
    id: item._id,
    kind: item.kind,
    name: item.name,
    aliases: item.aliases,
    category: item.category,
    description: item.description,
    priceKobo: item.priceKobo,
    priceNote: item.priceNote,
    variants: item.variants,
    availability: item.availability,
    stockCount: item.stockCount,
    quoteMode: item.quoteMode,
    media: item.media,
    isActive: item.isActive,
    sortOrder: item.sortOrder,
    updatedAt: item.updatedAt,
  };
}

function gapRow(gap: Doc<"catalogGaps">) {
  return { id: gap._id, query: gap.query, count: gap.count, lastSeenAt: gap.lastSeenAt };
}

function cleanVariants(value: Array<{ label: string; options: string[] }>) {
  if (value.length > 6) throw new ConvexError({ code: "INVALID_CATALOG_VARIANTS" });
  const variants = value
    .map((variant) => ({
      label: clean(variant.label, 30),
      options: [...new Set(variant.options.map((option) => clean(option, 30)).filter(Boolean))].slice(0, 20),
    }))
    .filter((variant) => variant.label && variant.options.length > 0);
  if (variants.some((variant) => variant.label.length < 1)) throw new ConvexError({ code: "INVALID_CATALOG_VARIANTS" });
  return variants;
}

export const workspace = query({
  args: { businessId: v.id("businesses") },
  returns: v.object({
    items: v.array(itemValue),
    gaps: v.array(gapValue),
    mediaConfigured: v.boolean(),
  }),
  handler: async (ctx, args) => {
    await requireBusiness(ctx, args.businessId, { allowReadOnly: true });
    const [items, gaps] = await Promise.all([
      ctx.db.query("catalogItems").withIndex("by_business_sort", (builder) => builder.eq("businessId", args.businessId)).order("asc").take(MAX_CATALOG_ITEMS_PER_BUSINESS),
      ctx.db.query("catalogGaps").withIndex("by_business_status_seen", (builder) => builder.eq("businessId", args.businessId).eq("status", "open")).order("desc").take(25),
    ]);
    return {
      items: items.map(itemRow),
      gaps: gaps.map(gapRow),
      mediaConfigured: cloudinaryConfig() !== null,
    };
  },
});

export const saveItem = mutation({
  args: {
    businessId: v.id("businesses"),
    itemId: v.optional(v.id("catalogItems")),
    kind: catalogItemKind,
    name: v.string(),
    aliases: v.array(v.string()),
    category: v.optional(v.string()),
    description: v.optional(v.string()),
    priceKobo: v.optional(v.number()),
    priceNote: v.optional(v.string()),
    variants: v.array(catalogVariant),
    availability: catalogAvailability,
    stockCount: v.optional(v.number()),
    quoteMode: catalogQuoteMode,
    media: v.array(catalogMedia),
    isActive: v.optional(v.boolean()),
    gapId: v.optional(v.id("catalogGaps")),
  },
  returns: v.id("catalogItems"),
  handler: async (ctx, args) => {
    const business = await requireBusiness(ctx, args.businessId);
    const name = clean(args.name, 120);
    if (name.length < 2) throw new ConvexError({ code: "INVALID_CATALOG_ITEM" });
    const aliases = [...new Map(
      args.aliases
        .map((alias) => clean(alias, 60))
        .filter((alias) => alias.length >= 2)
        .map((alias) => [alias.toLowerCase(), alias]),
    ).values()].slice(0, 12);
    const category = args.category ? clean(args.category, 60) || undefined : undefined;
    const description = args.description ? clean(args.description, 600) || undefined : undefined;
    const priceNote = args.priceNote ? clean(args.priceNote, 40) || undefined : undefined;
    if (args.priceKobo !== undefined && (!Number.isInteger(args.priceKobo) || args.priceKobo < 0 || args.priceKobo > MAX_PRICE_KOBO)) {
      throw new ConvexError({ code: "INVALID_CATALOG_PRICE" });
    }
    if (args.quoteMode === "auto" && args.priceKobo === undefined) throw new ConvexError({ code: "CATALOG_PRICE_REQUIRED" });
    if (args.stockCount !== undefined && (!Number.isInteger(args.stockCount) || args.stockCount < 0 || args.stockCount > 1_000_000)) {
      throw new ConvexError({ code: "INVALID_CATALOG_STOCK" });
    }
    const variants = cleanVariants(args.variants);
    if (args.media.length > MAX_CATALOG_MEDIA_PER_ITEM) throw new ConvexError({ code: "INVALID_CATALOG_MEDIA" });
    let media;
    try {
      media = args.media.map((entry) => normalizeCatalogMediaInput(entry, business._id));
    } catch {
      throw new ConvexError({ code: "INVALID_CATALOG_MEDIA" });
    }
    const now = Date.now();

    if (args.itemId) {
      const existing = await ctx.db.get(args.itemId);
      if (!existing || existing.businessId !== business._id) throw new ConvexError({ code: "NOT_FOUND" });
      await ctx.db.patch(existing._id, {
        kind: args.kind,
        name,
        aliases,
        category,
        description,
        priceKobo: args.priceKobo,
        priceNote,
        variants,
        availability: args.availability,
        stockCount: args.stockCount,
        quoteMode: args.quoteMode,
        media,
        isActive: args.isActive ?? existing.isActive,
        updatedAt: now,
      });
      // Delete assets the owner removed from this item. Their public URLs are
      // already detached from the item, so a failed destroy only leaves an
      // orphaned file in Cloudinary.
      const removed = existing.media.filter((asset) => !media.some((next) => next.publicId === asset.publicId));
      for (const asset of removed) {
        await ctx.scheduler.runAfter(0, internal.catalog.destroyMedia, { publicId: asset.publicId, resourceType: asset.resourceType });
      }
      if (args.gapId) await markGapConverted(ctx, business._id, args.gapId);
      return existing._id;
    }

    const count = (await ctx.db.query("catalogItems").withIndex("by_business_sort", (builder) => builder.eq("businessId", business._id)).take(MAX_CATALOG_ITEMS_PER_BUSINESS + 1)).length;
    if (count >= MAX_CATALOG_ITEMS_PER_BUSINESS) throw new ConvexError({ code: "CATALOG_LIMIT" });
    const last = await ctx.db.query("catalogItems").withIndex("by_business_sort", (builder) => builder.eq("businessId", business._id)).order("desc").first();
    const itemId = await ctx.db.insert("catalogItems", {
      businessId: business._id,
      kind: args.kind,
      name,
      aliases,
      category,
      description,
      priceKobo: args.priceKobo,
      priceNote,
      variants,
      availability: args.availability,
      stockCount: args.stockCount,
      quoteMode: args.quoteMode,
      media,
      isActive: args.isActive ?? true,
      sortOrder: (last?.sortOrder ?? 0) + 1,
      createdAt: now,
      updatedAt: now,
    });
    if (args.gapId) await markGapConverted(ctx, business._id, args.gapId);
    return itemId;
  },
});

async function markGapConverted(ctx: MutationCtx, businessId: Id<"businesses">, gapId: Id<"catalogGaps">) {
  const gap = await ctx.db.get(gapId);
  if (!gap || gap.businessId !== businessId) return;
  if (gap.status !== "converted") await ctx.db.patch(gap._id, { status: "converted" });
}

export const archiveItem = mutation({
  args: { businessId: v.id("businesses"), itemId: v.id("catalogItems") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireBusiness(ctx, args.businessId);
    const item = await ctx.db.get(args.itemId);
    if (!item || item.businessId !== args.businessId) throw new ConvexError({ code: "NOT_FOUND" });
    await ctx.db.patch(item._id, { isActive: false, updatedAt: Date.now() });
    return null;
  },
});

export const restoreItem = mutation({
  args: { businessId: v.id("businesses"), itemId: v.id("catalogItems") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireBusiness(ctx, args.businessId);
    const item = await ctx.db.get(args.itemId);
    if (!item || item.businessId !== args.businessId) throw new ConvexError({ code: "NOT_FOUND" });
    await ctx.db.patch(item._id, { isActive: true, updatedAt: Date.now() });
    return null;
  },
});

export const dismissGap = mutation({
  args: { businessId: v.id("businesses"), gapId: v.id("catalogGaps") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireBusiness(ctx, args.businessId);
    const gap = await ctx.db.get(args.gapId);
    if (!gap || gap.businessId !== args.businessId) throw new ConvexError({ code: "NOT_FOUND" });
    if (gap.status === "open") await ctx.db.patch(gap._id, { status: "dismissed" });
    return null;
  },
});

export const mediaOwner = internalQuery({
  args: { businessId: v.id("businesses") },
  returns: v.object({ businessId: v.id("businesses") }),
  handler: async (ctx, args) => {
    const business = await requireBusiness(ctx, args.businessId, { allowReadOnly: false });
    return { businessId: business._id };
  },
});

export const mediaSignature = action({
  args: { businessId: v.id("businesses") },
  returns: v.object({
    cloudName: v.string(),
    apiKey: v.string(),
    timestamp: v.number(),
    signature: v.string(),
    folder: v.string(),
  }),
  handler: async (ctx, args) => {
    const owner = await ctx.runQuery(internal.catalog.mediaOwner, { businessId: args.businessId });
    const config = cloudinaryConfig();
    if (!config) throw new ConvexError({ code: "MEDIA_NOT_CONFIGURED" });
    const timestamp = Math.floor(Date.now() / 1000);
    const folder = cloudinaryMediaFolder(owner.businessId);
    const signature = await signCloudinaryParams({ folder, timestamp }, config.apiSecret);
    return { cloudName: config.cloudName, apiKey: config.apiKey, timestamp, signature, folder };
  },
});

export const destroyMedia = internalAction({
  args: { publicId: v.string(), resourceType: v.union(v.literal("image"), v.literal("video")) },
  returns: v.null(),
  handler: async (_ctx, args) => {
    const config = cloudinaryConfig();
    if (!config || !args.publicId.startsWith("businesses/")) return null;
    try {
      const timestamp = Math.floor(Date.now() / 1000);
      const signature = await signCloudinaryParams({ public_id: args.publicId, timestamp }, config.apiSecret);
      const form = new URLSearchParams({
        public_id: args.publicId,
        timestamp: String(timestamp),
        api_key: config.apiKey,
        signature,
        invalidate: "true",
      });
      const response = await fetch(cloudinaryDestroyUrl(config.cloudName, args.resourceType), { method: "POST", body: form });
      if (!response.ok) console.error("catalog_media_destroy_failed", response.status);
    } catch (error) {
      console.error("catalog_media_destroy_failed", error instanceof Error ? error.message : "UNKNOWN");
    }
    return null;
  },
});

const candidateItemValue = v.object({
  id: v.id("catalogItems"),
  kind: catalogItemKind,
  name: v.string(),
  aliases: v.array(v.string()),
  category: v.optional(v.string()),
  priceKobo: v.optional(v.number()),
  priceNote: v.optional(v.string()),
  variants: v.array(catalogVariant),
  availability: catalogAvailability,
  quoteMode: catalogQuoteMode,
  mediaCount: v.number(),
});

const RECENT_CATALOG_TURN_MS = 7 * 86_400_000;

export const turnCandidate = internalQuery({
  args: { interactionId: v.id("interactions") },
  returns: v.union(v.null(), v.object({
    interactionId: v.id("interactions"),
    businessId: v.id("businesses"),
    customerId: v.id("customers"),
    conversationId: v.id("conversations"),
    content: v.string(),
    aiNeverQuotePrice: v.boolean(),
    tone: v.union(v.literal("friendly"), v.literal("professional"), v.literal("playful"), v.null()),
    recentCatalogItemId: v.union(v.id("catalogItems"), v.null()),
    items: v.array(candidateItemValue),
  })),
  handler: async (ctx, args) => {
    const interaction = await ctx.db.get(args.interactionId);
    if (!interaction || interaction.role !== "customer" || interaction.isGroup || interaction.manualReviewRequired || !interaction.conversationId) return null;
    if (!["text", "audio", "image"].includes(interaction.messageType ?? "")) return null;
    const [business, customer, conversation] = await Promise.all([
      ctx.db.get(interaction.businessId),
      ctx.db.get(interaction.customerId),
      ctx.db.get(interaction.conversationId),
    ]);
    if (!business || business.foundationVersion !== 1 || business.killSwitch === true || business.customerAutoReplyEnabled !== true) return null;
    if (!canProcessInboxMessage(business, interaction, conversation)) return null;
    if (!customer || customer.deletedAt !== undefined || customer.businessId !== business._id || customer.isGroup) return null;
    if (!conversation || conversation.businessId !== business._id || conversation.customerId !== customer._id) return null;
    const access = await billingAccess(ctx, business);
    if (!access.aiAvailable || !access.automation) return null;
    const items = await ctx.db.query("catalogItems")
      .withIndex("by_business_active_sort", (builder) => builder.eq("businessId", business._id).eq("isActive", true))
      .order("asc")
      .take(MAX_CATALOG_ITEMS_PER_BUSINESS);
    if (items.length === 0) return null;
    // Follow-ups like "Can I see the product" or "Can I see pictures" name no
    // item, so resolve them against the last item this conversation quoted or
    // shared media for.
    const recentDispatches = await ctx.db.query("assistantDispatches")
      .withIndex("by_customer_kind", (builder) => builder.eq("customerId", customer._id).eq("kind", "assistant_reply"))
      .order("desc")
      .take(20);
    let recentCatalogItemId: Id<"catalogItems"> | null = null;
    for (const dispatch of recentDispatches) {
      if (dispatch.state !== "accepted" || dispatch.businessId !== business._id) continue;
      if (Date.now() - dispatch.createdAt > RECENT_CATALOG_TURN_MS) break;
      const itemId = dispatch.catalogContextItemId ?? dispatch.catalogMediaItemId ?? dispatch.catalogItemId;
      if (!itemId) continue;
      const turn = await ctx.db.get(dispatch.interactionId);
      if (turn?.conversationId !== conversation._id) continue;
      if (items.some((item) => item._id === itemId)) {
        recentCatalogItemId = itemId;
        break;
      }
    }
    return {
      interactionId: interaction._id,
      businessId: business._id,
      customerId: customer._id,
      conversationId: conversation._id,
      content: interaction.content,
      aiNeverQuotePrice: business.aiNeverQuotePrice === true,
      tone: business.aiTone ?? null,
      recentCatalogItemId,
      items: items.map((item) => ({
        id: item._id,
        kind: item.kind,
        name: item.name,
        aliases: item.aliases,
        category: item.category,
        priceKobo: item.priceKobo,
        priceNote: item.priceNote,
        variants: item.variants,
        availability: item.availability,
        quoteMode: item.quoteMode,
        mediaCount: item.media.length,
      })),
    };
  },
});

export const recordGap = internalMutation({
  args: { interactionId: v.id("interactions"), query: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const interaction = await ctx.db.get(args.interactionId);
    if (!interaction || interaction.role !== "customer" || !interaction.conversationId) return null;
    const query = clean(args.query, 160);
    const queryKey = catalogGapKey(query);
    if (!queryKey) return null;
    const now = Date.now();
    const existing = await ctx.db.query("catalogGaps").withIndex("by_business_key", (builder) => builder.eq("businessId", interaction.businessId).eq("queryKey", queryKey)).first();
    if (existing) {
      if (existing.lastInteractionId === interaction._id) return null;
      await ctx.db.patch(existing._id, {
        status: "open",
        count: existing.count + 1,
        query,
        lastCustomerId: interaction.customerId,
        lastConversationId: interaction.conversationId,
        lastInteractionId: interaction._id,
        lastSeenAt: now,
      });
      return null;
    }
    await ctx.db.insert("catalogGaps", {
      businessId: interaction.businessId,
      queryKey,
      query,
      status: "open",
      count: 1,
      lastCustomerId: interaction.customerId,
      lastConversationId: interaction.conversationId,
      lastInteractionId: interaction._id,
      firstSeenAt: now,
      lastSeenAt: now,
    });
    return null;
  },
});

type TurnMedia = { publicId: string; url: string; resourceType: "image" | "video"; format?: string; bytes?: number; width?: number; height?: number; durationMs?: number; thumbnailUrl?: string };
type TurnResult = { handled: boolean; reply: string | null; catalogItemId: Id<"catalogItems"> | null; catalogMediaItemId: Id<"catalogItems"> | null; catalogContextItemId: Id<"catalogItems"> | null; media: TurnMedia[] };

const emptyTurn: TurnResult = { handled: false, reply: null, catalogItemId: null, catalogMediaItemId: null, catalogContextItemId: null, media: [] };

export const itemMedia = internalQuery({
  args: { interactionId: v.id("interactions"), itemId: v.id("catalogItems") },
  returns: v.union(v.null(), v.object({ itemId: v.id("catalogItems"), media: v.array(catalogMedia) })),
  handler: async (ctx, args) => {
    const interaction = await ctx.db.get(args.interactionId);
    if (!interaction || interaction.role !== "customer" || interaction.isGroup || interaction.manualReviewRequired) return null;
    const item = await ctx.db.get(args.itemId);
    if (!item || item.businessId !== interaction.businessId || !item.isActive) return null;
    return { itemId: item._id, media: item.media };
  },
});

const turnResultValidator = v.object({
  handled: v.boolean(),
  reply: v.union(v.string(), v.null()),
  catalogItemId: v.union(v.id("catalogItems"), v.null()),
  catalogMediaItemId: v.union(v.id("catalogItems"), v.null()),
  catalogContextItemId: v.union(v.id("catalogItems"), v.null()),
  media: v.array(catalogMedia),
});

function ambiguousReply(items: CatalogMatcherItem[]): string {
  const names = items.slice(0, 3).map((item) => item.name);
  if (names.length <= 1) return `Did you mean ${names[0] ?? "that item"}?`;
  return `I can help with that — did you mean ${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}?`;
}

export const handleAssistantTurn = internalAction({
  args: { interactionId: v.id("interactions") },
  returns: turnResultValidator,
  handler: async (ctx, args): Promise<TurnResult> => {
    const candidate = await ctx.runQuery(internal.catalog.turnCandidate, args);
    if (!candidate) return emptyTurn;
    const content = candidate.content;
    // Booking, bargaining, and stated amounts stay with the existing flows.
    if (isBookingTurn(content) || isBargainingTurn(content) || containsStatedAmount(content)) return emptyTurn;
    const mediaAsked = asksCatalogMedia(content);
    const genericMedia = mediaAsked && isGenericCatalogReference(content);
    const match = matchCatalogItems(content, candidate.items);
    const intent = isCatalogInfoIntent(content);
    let item: (typeof candidate.items)[number] | null = null;
    if (genericMedia) {
      // "Can I see it", "I was asking to see the product", "can I see an
      // example, maybe a picture or something" name no item, so resolve them
      // against the last item this conversation quoted or showed, or the only
      // item in a single-item catalogue. This runs before item matching so a
      // different item that happens to share a generic word ("Product Design")
      // cannot hijack a follow-up to the item just quoted.
      const fallbackId = candidate.recentCatalogItemId ?? (candidate.items.length === 1 ? candidate.items[0].id : null);
      if (fallbackId) item = candidate.items.find((entry) => entry.id === fallbackId) ?? null;
      // No recent or single catalogue item to fall back to: fall through to
      // the normal assistant instead of inventing an item.
      if (!item) return emptyTurn;
    } else if (match.kind === "single") {
      const shortQuery = significantCatalogTokenCount(content) > 0 && significantCatalogTokenCount(content) <= 4;
      if (!intent && !(shortQuery && match.score >= 10)) return emptyTurn;
      item = match.item;
    }
    if (!item) {
      if (match.kind === "none") {
        if (intent && match.gapKey && !isGenericCatalogReference(content)) {
          await ctx.runMutation(internal.catalog.recordGap, { interactionId: args.interactionId, query: content });
        }
        return emptyTurn;
      }
      if (match.kind === "ambiguous") {
        if (!intent) return emptyTurn;
        const reply = ambiguousReply(match.items);
        if (containsCommercialClaim(reply)) return emptyTurn;
        return { handled: true, reply, catalogItemId: null, catalogMediaItemId: null, catalogContextItemId: null, media: [] };
      }
    }
    if (!item) return emptyTurn;

    const priceAsked = asksCatalogPrice(content);
    const quotePrice = item.quoteMode === "auto"
      && item.priceKobo !== undefined
      && !candidate.aiNeverQuotePrice
      && item.availability !== "out_of_stock";
    const tone = candidate.tone as CatalogReplyTone;
    const reply = composeCatalogReply(item, { quotePrice, asksPrice: priceAsked, asksMedia: mediaAsked, tone });
    const quotedPrice = quotePrice && item.priceKobo !== undefined ? formatNaira(item.priceKobo) : null;
    // Only the catalogue amount is authorized. Any other commercial-looking
    // content sends the turn back to the normal review gate.
    const remainder = quotedPrice ? reply.replaceAll(quotedPrice, "") : reply;
    if (containsCommercialClaim(remainder)) return emptyTurn;

    let media: TurnMedia[] = [];
    if (mediaAsked && item.mediaCount > 0 && item.availability !== "out_of_stock") {
      const assets = await ctx.runQuery(internal.catalog.itemMedia, { interactionId: args.interactionId, itemId: item.id });
      if (!assets || assets.itemId !== item.id) return emptyTurn;
      media = assets.media;
    }

    let rescueQuestion: string | null = null;
    if (priceAsked && !quotePrice) rescueQuestion = `Confirm the current details for "${item.name}" for this customer.`;
    if (rescueQuestion) {
      await ctx.runMutation(internal.commerceIntelligence.createGenerationRescue, {
        interactionId: args.interactionId,
        reason: "missing_fact",
        question: rescueQuestion,
        holdingReply: reply,
      });
    }
    return {
      handled: true,
      reply,
      catalogItemId: quotePrice && item.priceKobo !== undefined ? item.id : null,
      catalogMediaItemId: media.length > 0 ? item.id : null,
      catalogContextItemId: item.id,
      media,
    };
  },
});

