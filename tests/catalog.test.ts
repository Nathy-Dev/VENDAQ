import { beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import {
  MAX_CATALOG_IMAGE_BYTES,
  MAX_CATALOG_VIDEO_BYTES,
  asksCatalogMedia,
  composeCatalogReply,
  containsStatedAmount,
  formatNaira,
  isBargainingTurn,
  isBookingTurn,
  isCatalogInfoIntent,
  isGenericCatalogReference,
  matchCatalogItems,
  normalizeCatalogMediaInput,
  type CatalogReplyItem,
} from "../convex/lib/catalog";
import { cloudinaryMediaFolder, signCloudinaryParams } from "../convex/lib/cloudinary";
import { aiTenant, createHarness, type Harness } from "./harness";

const directPrompt = "You represent Launch Safety, a Nigerian retail business. Answer only with verified facts from this system prompt, never invent prices, stock, delivery dates, policies, discounts, or payment details, ask one short clarifying question when information is missing, and escalate complaints, refunds, and uncertain requests to the owner using concise friendly WhatsApp language.";

const abaya: CatalogReplyItem = {
  id: "item-1",
  kind: "product",
  name: "Black Ankara Abaya",
  aliases: ["abaya"],
  availability: "in_stock",
  priceKobo: 1_250_000,
  priceNote: "per piece",
  quoteMode: "auto",
  variants: [{ label: "Size", options: ["M", "L", "XL"] }],
  mediaCount: 2,
};

function item(overrides: Record<string, unknown> = {}) {
  return { ...abaya, ...overrides } as CatalogReplyItem;
}

let chatCounter = 0;

async function setup(harness: Harness, label: string) {
  const source = await aiTenant(harness, label);
  await source.owner.mutation(api.businessProfile.save, {
    businessId: source.businessId,
    systemPrompt: directPrompt,
    customerAutoReplyEnabled: true,
    groupAutoReplyEnabled: false,
  });
  return source;
}

type ItemSeed = {
  name?: string;
  aliases?: string[];
  kind?: "product" | "service";
  priceKobo?: number;
  quoteMode?: "auto" | "owner_only";
  availability?: "in_stock" | "made_to_order" | "out_of_stock";
  variants?: Array<{ label: string; options: string[] }>;
  media?: Array<{ publicId: string; url: string; resourceType: "image" | "video"; format?: string }>;
  gapId?: Id<"catalogGaps">;
};

function mediaSeed(source: Awaited<ReturnType<typeof setup>>) {
  return [
    { publicId: `businesses/${source.businessId}/catalog/abaya-1`, url: "https://res.cloudinary.com/demo/image/upload/v1/businesses/abaya-1.jpg", resourceType: "image" as const, format: "jpg" },
    { publicId: `businesses/${source.businessId}/catalog/abaya-2`, url: "https://res.cloudinary.com/demo/video/upload/v1/businesses/abaya-2.mp4", resourceType: "video" as const, format: "mp4" },
  ];
}

async function addItem(source: Awaited<ReturnType<typeof setup>>, seed: ItemSeed = {}) {
  return await source.owner.mutation(api.catalog.saveItem, {
    businessId: source.businessId,
    kind: seed.kind ?? "product",
    name: seed.name ?? "Black Ankara Abaya",
    aliases: seed.aliases ?? ["abaya", "ankara gown"],
    priceKobo: seed.priceKobo ?? 1_250_000,
    quoteMode: seed.quoteMode ?? "auto",
    availability: seed.availability ?? "in_stock",
    variants: seed.variants ?? [],
    media: seed.media ?? [],
    ...(seed.gapId ? { gapId: seed.gapId } : {}),
  });
}

async function inbound(harness: Harness, source: Awaited<ReturnType<typeof setup>>, content: string, existing?: { customerId: Id<"customers">; conversationId: Id<"conversations"> }) {
  const now = Date.now();
  const phone = `2348070000${String(++chatCounter).padStart(3, "0")}@s.whatsapp.net`;
  return await harness.run(async (ctx) => {
    const business = await ctx.db.get(source.businessId);
    const customerId = existing?.customerId ?? await ctx.db.insert("customers", {
      businessId: source.businessId,
      phone,
      identityKey: phone,
      name: "Catalogue Buyer",
      totalValue: 0,
      lastInteraction: now,
      lastInboundAt: now,
      isGroup: false,
      tags: [],
    });
    const conversationId = existing?.conversationId ?? await ctx.db.insert("conversations", {
      businessId: source.businessId,
      customerId,
      identityKey: phone,
      revision: 1,
      lastEventAt: now,
      lastInboundAt: now,
      messageCount: 1,
    });
    const interactionId = await ctx.db.insert("interactions", {
      businessId: source.businessId,
      customerId,
      conversationId,
      sessionId: source.sessionId,
      role: "customer",
      content,
      timestamp: now,
      receivedAt: now,
      aiProcessingEpoch: business?.aiProcessingEpoch,
      messageType: "text",
      manualReviewRequired: false,
      isGroup: false,
      wasMentioned: false,
    });
    return { customerId, conversationId, interactionId };
  });
}

async function dispatches(harness: Harness) {
  return await harness.run((ctx) => ctx.db.query("assistantDispatches").collect());
}

describe("catalogue primitives", () => {
  it("formats kobo as exact naira amounts", () => {
    expect(formatNaira(1_250_000)).toBe("₦12,500");
    expect(formatNaira(125_050)).toBe("₦1,250.50");
    expect(formatNaira(0)).toBe("₦0");
  });

  it("matches the full item name, an alias, or nothing", () => {
    const items = [
      { id: "a", kind: "product" as const, name: "Black Ankara Abaya", aliases: ["abaya", "ankara gown"] },
      { id: "b", kind: "product" as const, name: "Leather Sandals", aliases: ["sandals"] },
    ];
    const exact = matchCatalogItems("How much is the black ankara abaya?", items);
    expect(exact).toMatchObject({ kind: "single", item: { id: "a" }, score: 18 });

    const alias = matchCatalogItems("una get abaya?", items);
    expect(alias).toMatchObject({ kind: "single", item: { id: "a" } });

    const none = matchCatalogItems("Do you have a gold chain?", items);
    expect(none.kind).toBe("none");
    expect(none.kind === "none" ? none.gapKey : null).toBe("gold chain");
  });

  it("asks a clarifying question instead of guessing between close items", () => {
    const items = [
      { id: "a", kind: "product" as const, name: "Lace Gown", aliases: [] },
      { id: "b", kind: "product" as const, name: "Lace Top", aliases: [] },
    ];
    expect(matchCatalogItems("Do you have lace?", items).kind).toBe("ambiguous");
  });

  it("builds replies from saved fields only", () => {
    const auto = composeCatalogReply(item(), { quotePrice: true, asksPrice: true, asksMedia: true, tone: null });
    expect(auto).toContain("₦12,500");
    expect(auto).toContain("per piece");
    expect(auto).toContain("Available in sizes: M, L, XL.");
    expect(auto).toContain("photos or video");
    expect(auto).not.toMatch(/discount|payment/i);

    const ownerOnly = composeCatalogReply(item({ quoteMode: "owner_only" }), { quotePrice: false, asksPrice: true, asksMedia: false, tone: null });
    expect(ownerOnly).not.toContain("₦");
    expect(ownerOnly).toContain("team will confirm");

    const soldOut = composeCatalogReply(item({ availability: "out_of_stock" }), { quotePrice: true, asksPrice: true, asksMedia: false, tone: null });
    expect(soldOut).toContain("out of stock");
    expect(soldOut).not.toContain("₦");
  });

  it("recognizes the turns another flow must own", () => {
    expect(isCatalogInfoIntent("How much is the abaya?")).toBe(true);
    expect(isBargainingTurn("What is your last price on the abaya?")).toBe(true);
    expect(isBookingTurn("Can I book a fitting for the abaya?")).toBe(true);
    expect(containsStatedAmount("I can pay 10k")).toBe(true);
    expect(containsStatedAmount("Is the abaya available?")).toBe(false);
  });

  it("recognizes view and media requests without treating price questions as media", () => {
    expect(asksCatalogMedia("Can I see the product")).toBe(true);
    expect(asksCatalogMedia("Can I see pictures")).toBe(true);
    expect(asksCatalogMedia("Show me the video")).toBe(true);
    expect(asksCatalogMedia("Show me the price")).toBe(false);
    expect(asksCatalogMedia("How much is the abaya?")).toBe(false);
    expect(isGenericCatalogReference("Can I see the product")).toBe(true);
    expect(isGenericCatalogReference("Can I see pictures")).toBe(true);
    expect(isGenericCatalogReference("Can I see the gold chain")).toBe(false);
  });

  it("handles real-world phrasings around seeing a product or example", () => {
    // Phrasings from production chats that previously fell through to the
    // human-review holding reply.
    expect(asksCatalogMedia("I was asking to see the product")).toBe(true);
    expect(asksCatalogMedia("can I see an example, maybe a picture or something")).toBe(true);
    expect(isGenericCatalogReference("I was asking to see the product")).toBe(true);
    expect(isGenericCatalogReference("can I see an example, maybe a picture or something")).toBe(true);

    // Variants around the same intent.
    expect(asksCatalogMedia("Can I see a demo?")).toBe(true);
    expect(asksCatalogMedia("Could you show me a sample?")).toBe(true);
    expect(asksCatalogMedia("What does it look like?")).toBe(true);
    expect(asksCatalogMedia("How does the abaya look?")).toBe(true);
    expect(asksCatalogMedia("Let me see it")).toBe(true);
    expect(asksCatalogMedia("I wanna see am")).toBe(true);
    expect(asksCatalogMedia("Send me the pictures")).toBe(true);
    expect(asksCatalogMedia("Any pictures?")).toBe(true);
    expect(isGenericCatalogReference("Any pictures?")).toBe(true);
    expect(asksCatalogMedia("Have you got pictures?")).toBe(true);
    expect(asksCatalogMedia("you got pics?")).toBe(true);
    expect(isGenericCatalogReference("Have you got pictures?")).toBe(true);

    // Price turns stay price turns.
    expect(asksCatalogMedia("Show me the price")).toBe(false);
    expect(asksCatalogMedia("How much is the video editing service?")).toBe(false);
    expect(asksCatalogMedia("Send me the video price")).toBe(false);
    expect(asksCatalogMedia("Show me the product price")).toBe(false);
    expect(asksCatalogMedia("Can I see the black abaya price?")).toBe(false);
    expect(asksCatalogMedia("Can I see the price of the abaya?")).toBe(false);
    expect(asksCatalogMedia("Show me the cost")).toBe(false);
    expect(asksCatalogMedia("What is the price of the pictures?")).toBe(false);
    expect(asksCatalogMedia("How much are the pictures?")).toBe(false);
    expect(asksCatalogMedia("Can I see if it is available?")).toBe(false);
    expect(asksCatalogMedia("Can you show me how to pay?")).toBe(false);
    expect(asksCatalogMedia("Can I see how much it costs?")).toBe(false);
    expect(asksCatalogMedia("Show me the product details")).toBe(false);
    expect(asksCatalogMedia("Can I see your catalogue?")).toBe(false);
    expect(asksCatalogMedia("Can I see where your shop is?")).toBe(false);
    expect(asksCatalogMedia("Can I see what sizes you have?")).toBe(false);
    expect(asksCatalogMedia("Show me the sizes")).toBe(false);
    expect(asksCatalogMedia("Can I see the available colours?")).toBe(false);
    expect(asksCatalogMedia("Show me your location")).toBe(false);

    // "Can I see what it looks like" is still a media request.
    expect(asksCatalogMedia("Can I see what it looks like?")).toBe(true);
    expect(asksCatalogMedia("Can I see the catalogue pictures?")).toBe(true);

    // Declining a previous or future media send.
    expect(asksCatalogMedia("I'm not asking to see pictures")).toBe(false);
    expect(asksCatalogMedia("I wasn't asking to see pictures")).toBe(false);
    expect(asksCatalogMedia("I didn't ask to see the pictures")).toBe(false);
    expect(asksCatalogMedia("Don't send it")).toBe(false);

    // Referring to media the customer already received is not a new request.
    expect(asksCatalogMedia("I saw your pictures, what's the price of the abaya?")).toBe(false);
    expect(asksCatalogMedia("I watched your videos, is the abaya available?")).toBe(false);
    expect(asksCatalogMedia("I saw the video, can I see pictures?")).toBe(true);
    expect(isGenericCatalogReference("I saw the video, can I see pictures?")).toBe(true);
    expect(asksCatalogMedia("Can I see some of your work?")).toBe(true);
    expect(isGenericCatalogReference("Can I see some of your work?")).toBe(true);
    expect(asksCatalogMedia("Show me a photograph")).toBe(true);
    expect(isGenericCatalogReference("Show me a photograph")).toBe(true);

    // Viewing the product and asking the price in one message sends both.
    expect(asksCatalogMedia("Can I see the abaya and how much?")).toBe(true);
    expect(asksCatalogMedia("Can I see the pictures on WhatsApp?")).toBe(true);

    // Asking for both the price and the pictures sends both.
    expect(asksCatalogMedia("How much is the abaya? Can I see pictures?")).toBe(true);

    // Text-message shorthand and context words should still resolve.
    expect(asksCatalogMedia("pls send pics")).toBe(true);
    expect(asksCatalogMedia("can u send me a vid?")).toBe(true);
    expect(asksCatalogMedia("abeg show me a pic of am")).toBe(true);
    expect(isGenericCatalogReference("abeg show me a pic of am")).toBe(true);
    expect(asksCatalogMedia("can I see it pls??")).toBe(true);
    expect(isGenericCatalogReference("can I see it pls??")).toBe(true);
    expect(isGenericCatalogReference("Can I see it?")).toBe(true);
    expect(isGenericCatalogReference("Can I see a video")).toBe(true);
    expect(isGenericCatalogReference("maybe some photos")).toBe(true);

    // A product name still blocks the generic fallback.
    expect(isGenericCatalogReference("Can I see the gold chain")).toBe(false);
    expect(isGenericCatalogReference("Show me the black ankara abaya")).toBe(false);

    // Explicit media plus a price question is still a media request.
    expect(asksCatalogMedia("Can I see the pictures and how much is it?")).toBe(true);

    // Declining media is not a request for media.
    expect(asksCatalogMedia("I don't want pictures")).toBe(false);
    expect(asksCatalogMedia("Stop sending photos")).toBe(false);
    expect(asksCatalogMedia("No need for videos")).toBe(false);
    expect(isGenericCatalogReference("I don't want pictures")).toBe(false);
  });

  it("keeps a media noun from making an arbitrary named item generic", () => {
    expect(isGenericCatalogReference("Can I see the leather sandals picture?")).toBe(false);
    expect(isGenericCatalogReference("video editing price")).toBe(false);
  });

  it("only accepts media from this business's Cloudinary folder", () => {
    const valid = {
      publicId: "businesses/abc123/catalog/abaya",
      url: "https://res.cloudinary.com/demo/image/upload/v1/businesses/abc123/catalog/abaya.jpg",
      resourceType: "image" as const,
      bytes: 200_000,
    };
    expect(normalizeCatalogMediaInput(valid, "abc123")).toMatchObject({ publicId: valid.publicId, resourceType: "image" });
    expect(() => normalizeCatalogMediaInput(valid, "another")).toThrow();
    expect(() => normalizeCatalogMediaInput({ ...valid, url: "https://example.com/abaya.jpg" }, "abc123")).toThrow();
    expect(() => normalizeCatalogMediaInput({ ...valid, bytes: MAX_CATALOG_IMAGE_BYTES + 1 }, "abc123")).toThrow();
    expect(() => normalizeCatalogMediaInput({ ...valid, publicId: "businesses/abc123/" }, "abc123")).toThrow();
    expect(() => normalizeCatalogMediaInput({ ...valid, format: "gif", url: "https://res.cloudinary.com/demo/image/upload/v1/businesses/abc123/catalog/abaya.gif" }, "abc123")).toThrow();
    const video = {
      publicId: "businesses/abc123/catalog/abaya-video",
      url: "https://res.cloudinary.com/demo/video/upload/v1/businesses/abc123/catalog/abaya-video.mp4",
      resourceType: "video" as const,
      bytes: 1_000_000,
    };
    expect(normalizeCatalogMediaInput(video, "abc123")).toMatchObject({ resourceType: "video" });
    expect(() => normalizeCatalogMediaInput({ ...video, bytes: MAX_CATALOG_VIDEO_BYTES + 1 }, "abc123")).toThrow();
    expect(() => normalizeCatalogMediaInput({ ...video, format: "mov", url: "https://res.cloudinary.com/demo/video/upload/v1/businesses/abc123/catalog/abaya-video.mov" }, "abc123")).toThrow();
  });

  it("signs Cloudinary upload params exactly as Cloudinary expects", async () => {
    const signature = await signCloudinaryParams({ timestamp: 1_700_000_000, folder: "businesses/abc123/catalog" }, "test-secret");
    expect(signature).toBe("2ebf8a84fc046b332e10a8a162a3d3a33ff59d69");
    expect(cloudinaryMediaFolder("abc123")).toBe("businesses/abc123/catalog");
  });
});

describe("catalogue assistant turns", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    process.env.AUTH_JWT_ISSUER = "https://auth.example.test";
    process.env.FOUNDATION_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
  });

  it("quotes the saved amount when the owner allowed it per item", async () => {
    const harness = createHarness();
    const source = await setup(harness, "catalog-auto");
    const itemId = await addItem(source);
    const { interactionId } = await inbound(harness, source, "How much is the black ankara abaya?");

    await harness.action(internal.assistantReply.prepareForInteraction, { interactionId });

    const [dispatch] = await dispatches(harness);
    expect(dispatch.content).toContain("₦12,500");
    expect(dispatch.content).toContain("Black Ankara Abaya");
    expect(dispatch.catalogItemId).toBe(itemId);
    expect(await harness.run((ctx) => ctx.db.query("ownerRescueRequests").collect())).toHaveLength(0);
  });

  it("answers the product question but asks the owner before naming an owner-only amount", async () => {
    const harness = createHarness();
    const source = await setup(harness, "catalog-owner-only");
    await addItem(source, { quoteMode: "owner_only" });
    const { interactionId } = await inbound(harness, source, "How much is the black ankara abaya?");

    await harness.action(internal.assistantReply.prepareForInteraction, { interactionId });

    const [dispatch] = await dispatches(harness);
    expect(dispatch.content).toContain("Black Ankara Abaya");
    expect(dispatch.content).not.toContain("₦");
    expect(dispatch.catalogItemId).toBeUndefined();
    const [rescue] = await harness.run((ctx) => ctx.db.query("ownerRescueRequests").collect());
    expect(rescue).toMatchObject({ reason: "missing_fact", state: "open" });
  });

  it("respects the business-wide never-quote setting", async () => {
    const harness = createHarness();
    const source = await setup(harness, "catalog-never-quote");
    await addItem(source);
    await harness.run((ctx) => ctx.db.patch(source.businessId, { aiNeverQuotePrice: true }));
    const { interactionId } = await inbound(harness, source, "How much is the black ankara abaya?");

    await harness.action(internal.assistantReply.prepareForInteraction, { interactionId });

    const [dispatch] = await dispatches(harness);
    expect(dispatch.content).not.toContain("₦");
    expect(dispatch.catalogItemId).toBeUndefined();
  });

  it("never quotes a sold-out item", async () => {
    const harness = createHarness();
    const source = await setup(harness, "catalog-sold-out");
    await addItem(source, { availability: "out_of_stock" });
    const { interactionId } = await inbound(harness, source, "Do you have the black ankara abaya?");

    await harness.action(internal.assistantReply.prepareForInteraction, { interactionId });

    const [dispatch] = await dispatches(harness);
    expect(dispatch.content).toContain("out of stock");
    expect(dispatch.content).not.toContain("₦");
  });

  it("records an unmet product request only for its own business", async () => {
    const harness = createHarness();
    const source = await setup(harness, "catalog-gap");
    const other = await setup(harness, "catalog-gap-other");
    await addItem(source, { name: "Leather Sandals", aliases: ["sandals"] });
    await addItem(other, { name: "Gold Chain", aliases: ["chain"] });
    const first = await inbound(harness, source, "Do you have a gold chain?");
    const second = await inbound(harness, source, "Do you have a gold chain?");

    await harness.action(internal.assistantReply.prepareForInteraction, { interactionId: first.interactionId });
    await harness.action(internal.assistantReply.prepareForInteraction, { interactionId: second.interactionId });

    expect(await dispatches(harness)).toHaveLength(0);
    const gaps = await harness.run((ctx) => ctx.db.query("catalogGaps").collect());
    expect(gaps).toHaveLength(1);
    expect(gaps[0]).toMatchObject({ businessId: source.businessId, queryKey: "gold chain", count: 2, status: "open" });
  });

  it("marks a gap converted when the owner adds the missing item", async () => {
    const harness = createHarness();
    const source = await setup(harness, "catalog-convert");
    await addItem(source, { name: "Leather Sandals", aliases: ["sandals"] });
    const { interactionId } = await inbound(harness, source, "Do you have a gold chain?");
    await harness.action(internal.assistantReply.prepareForInteraction, { interactionId });
    const [gap] = await harness.run((ctx) => ctx.db.query("catalogGaps").collect());

    await addItem(source, { name: "Gold Chain", aliases: ["chain"], priceKobo: 450_000, gapId: gap._id });

    const convertedGap = await harness.run((ctx) => ctx.db.get(gap._id));
    expect(convertedGap).toMatchObject({ status: "converted" });
  });

  it("refuses an injected price that was not authorized by a saved item", async () => {
    const harness = createHarness();
    const source = await setup(harness, "catalog-injection");
    const ownerOnly = await addItem(source, { quoteMode: "owner_only", name: "Gold Chain", aliases: ["chain"] });
    const { interactionId } = await inbound(harness, source, "How much is the gold chain?");

    expect(await harness.mutation(internal.assistantReply.reserve, {
      interactionId,
      content: "Yes, it's ₦12,500.",
    })).toBeNull();
    expect(await harness.mutation(internal.assistantReply.reserve, {
      interactionId,
      content: "Yes, it's ₦12,500.",
      catalogItemId: ownerOnly as Id<"catalogItems">,
    })).toBeNull();
    expect(await dispatches(harness)).toHaveLength(0);
  });

  it("mints a Cloudinary upload signature scoped to the workspace folder", async () => {
    const harness = createHarness();
    const source = await setup(harness, "catalog-signature");
    process.env.CLOUDINARY_CLOUD_NAME = "demo-cloud";
    process.env.CLOUDINARY_API_KEY = "123456789012345";
    process.env.CLOUDINARY_API_SECRET = "test-secret";
    try {
      const signature = await source.owner.action(api.catalog.mediaSignature, { businessId: source.businessId });
      expect(signature).toMatchObject({ cloudName: "demo-cloud", apiKey: "123456789012345", folder: `businesses/${source.businessId}/catalog` });
      expect(signature.signature).toBe(await signCloudinaryParams({ folder: signature.folder, timestamp: signature.timestamp }, "test-secret"));
      expect(await harness.run((ctx) => ctx.db.query("catalogItems").collect())).toHaveLength(0);
    } finally {
      delete process.env.CLOUDINARY_CLOUD_NAME;
      delete process.env.CLOUDINARY_API_KEY;
      delete process.env.CLOUDINARY_API_SECRET;
    }
  });

  it("stops quoting a removed item and resumes after restore", async () => {
    const harness = createHarness();
    const source = await setup(harness, "catalog-restore");
    const itemId = await addItem(source);
    await source.owner.mutation(api.catalog.archiveItem, { businessId: source.businessId, itemId });

    const archived = await inbound(harness, source, "How much is the black ankara abaya?");
    await harness.action(internal.assistantReply.prepareForInteraction, { interactionId: archived.interactionId });
    const archivedDispatches = await dispatches(harness);
    expect(archivedDispatches.some((dispatch) => dispatch.content.includes("₦12,500"))).toBe(false);

    await source.owner.mutation(api.catalog.restoreItem, { businessId: source.businessId, itemId });
    const restored = await inbound(harness, source, "How much is the black ankara abaya?");
    await harness.action(internal.assistantReply.prepareForInteraction, { interactionId: restored.interactionId });

    const quoted = (await dispatches(harness)).find((dispatch) => dispatch.content.includes("₦12,500"));
    expect(quoted?.catalogItemId).toBe(itemId);
  });

  it("leaves bookings and bargaining to their own flows", async () => {
    const harness = createHarness();
    const source = await setup(harness, "catalog-bail-out");
    await addItem(source);
    const booking = await inbound(harness, source, "I want to book a fitting for the black ankara abaya");
    const bargain = await inbound(harness, source, "Last price for the black ankara abaya?");

    await harness.action(internal.assistantReply.prepareForInteraction, { interactionId: booking.interactionId });
    await harness.action(internal.assistantReply.prepareForInteraction, { interactionId: bargain.interactionId });

    const replyDispatches = await dispatches(harness);
    expect(replyDispatches.some((dispatch) => dispatch.content.includes("₦12,500"))).toBe(false);
  });

  it("sends the product media for the exact follow-ups from the production chat", async () => {
    const harness = createHarness();
    const source = await setup(harness, "catalog-screenshot-followups");
    const media = mediaSeed(source);
    const itemId = await addItem(source, {
      name: "WhatsApp Automation",
      aliases: ["whatsapp ai", "whatsapp automation", "ai agent"],
      kind: "service",
      priceKobo: 20_000_000,
      media,
    });

    const quoteTurn = await inbound(harness, source, "I was looking at building a WhatsApp ai agent for my business\nCan you tell me the cost");
    await harness.action(internal.assistantReply.prepareForInteraction, { interactionId: quoteTurn.interactionId });
    const quoted = (await dispatches(harness)).find((dispatch) => dispatch.interactionId === quoteTurn.interactionId);
    expect(quoted).toMatchObject({ state: "reserved", catalogItemId: itemId, catalogContextItemId: itemId });
    expect(quoted?.content).toContain("₦200,000");

    const exampleTurn = await inbound(harness, source, "can I see an example, maybe a picture or something", { customerId: quoteTurn.customerId, conversationId: quoteTurn.conversationId });
    await harness.action(internal.assistantReply.prepareForInteraction, { interactionId: exampleTurn.interactionId });
    const exampleDispatch = (await dispatches(harness)).find((dispatch) => dispatch.interactionId === exampleTurn.interactionId);
    expect(exampleDispatch).toMatchObject({ state: "reserved", catalogMediaItemId: itemId, catalogContextItemId: itemId });
    expect(exampleDispatch?.content).not.toContain("team");
    expect(await harness.run((ctx) => ctx.db.query("ownerRescueRequests").collect())).toHaveLength(0);
    expect(await harness.run((ctx) => ctx.db.query("catalogGaps").collect())).toHaveLength(0);

    const askingTurn = await inbound(harness, source, "I was asking to see the product", { customerId: quoteTurn.customerId, conversationId: quoteTurn.conversationId });
    await harness.action(internal.assistantReply.prepareForInteraction, { interactionId: askingTurn.interactionId });
    const askingDispatch = (await dispatches(harness)).find((dispatch) => dispatch.interactionId === askingTurn.interactionId);
    expect(askingDispatch).toMatchObject({ state: "reserved", catalogMediaItemId: itemId, catalogContextItemId: itemId });
    expect(askingDispatch?.content).not.toContain("team");
  });

  it("does not let a generic media follow-up hijack itself onto a different item that shares the word product", async () => {
    const harness = createHarness();
    const source = await setup(harness, "catalog-generic-product-name");
    const media = mediaSeed(source);
    const serviceId = await addItem(source, {
      name: "WhatsApp Automation",
      aliases: ["whatsapp automation"],
      kind: "service",
      priceKobo: 20_000_000,
      media,
    });
    await addItem(source, {
      name: "Product Photography",
      aliases: ["product photography"],
      kind: "service",
      priceKobo: 5_000_000,
      media,
    });

    const quoteTurn = await inbound(harness, source, "How much is WhatsApp Automation?");
    await harness.action(internal.assistantReply.prepareForInteraction, { interactionId: quoteTurn.interactionId });
    const quoteDispatch = (await dispatches(harness)).find((entry) => entry.interactionId === quoteTurn.interactionId);
    expect(quoteDispatch).toMatchObject({ state: "reserved", catalogItemId: serviceId });
    // The follow-up resolver only trusts a quote that actually reached the
    // customer, which in this harness means the provider accepted it.
    await harness.run((ctx) => ctx.db.patch(quoteDispatch!._id, { state: "accepted" }));
    const askingTurn = await inbound(harness, source, "I was asking to see the product", { customerId: quoteTurn.customerId, conversationId: quoteTurn.conversationId });
    await harness.action(internal.assistantReply.prepareForInteraction, { interactionId: askingTurn.interactionId });

    const dispatch = (await dispatches(harness)).find((entry) => entry.interactionId === askingTurn.interactionId);
    expect(dispatch).toMatchObject({ state: "reserved", catalogMediaItemId: serviceId, catalogContextItemId: serviceId });
  });

  it("does not send media when the customer explicitly declines it", async () => {
    const harness = createHarness();
    const source = await setup(harness, "catalog-decline-media");
    await addItem(source, { media: mediaSeed(source) });
    const { interactionId } = await inbound(harness, source, "I don't want pictures of the black ankara abaya");

    await harness.action(internal.assistantReply.prepareForInteraction, { interactionId });

    const [dispatch] = await dispatches(harness);
    expect(dispatch.catalogMediaItemId).toBeUndefined();
    expect(dispatch.content).not.toContain("photos or video");
    expect(dispatch.content).toContain("Black Ankara Abaya");
  });

  it("sends the item's photos and video when the customer asks to see it, with no owner rescue", async () => {
    const harness = createHarness();
    const source = await setup(harness, "catalog-media-send");
    const media = mediaSeed(source);
    const itemId = await addItem(source, { media });

    const first = await inbound(harness, source, "How much is the black ankara abaya?");
    await harness.action(internal.assistantReply.prepareForInteraction, { interactionId: first.interactionId });

    const second = await inbound(harness, source, "Can I see the product", { customerId: first.customerId, conversationId: first.conversationId });
    await harness.action(internal.assistantReply.prepareForInteraction, { interactionId: second.interactionId });

    const all = await dispatches(harness);
    const quote = all.find((dispatch) => dispatch.interactionId === first.interactionId);
    const mediaTurn = all.find((dispatch) => dispatch.interactionId === second.interactionId);
    expect(quote).toMatchObject({ state: "reserved", catalogItemId: itemId, catalogContextItemId: itemId });
    expect(quote?.content).toContain("₦12,500");
    expect(mediaTurn).toMatchObject({ state: "reserved", catalogMediaItemId: itemId, catalogContextItemId: itemId });
    expect(mediaTurn?.content).toContain("photos or video");
    expect(mediaTurn?.content).not.toContain("team");
    expect(mediaTurn?.content).not.toMatch(/res\.cloudinary\.com/);
    expect(await harness.run((ctx) => ctx.db.query("ownerRescueRequests").collect())).toHaveLength(0);
    expect(await harness.run((ctx) => ctx.db.query("catalogGaps").collect())).toHaveLength(0);
  });

  it("sends just photos when a follow-up only asks for pictures", async () => {
    const harness = createHarness();
    const source = await setup(harness, "catalog-pictures");
    const itemId = await addItem(source, { media: mediaSeed(source) });
    const { interactionId } = await inbound(harness, source, "Can I see pictures");

    await harness.action(internal.assistantReply.prepareForInteraction, { interactionId });

    const [dispatch] = await dispatches(harness);
    expect(dispatch).toMatchObject({ state: "reserved", catalogMediaItemId: itemId, catalogContextItemId: itemId });
    expect(dispatch.content).toContain("I'll send the photos or video here now.");
  });

  it("says honestly when a saved item has no photos yet and keeps no media dispatch", async () => {
    const harness = createHarness();
    const source = await setup(harness, "catalog-no-media");
    const itemId = await addItem(source);
    const { interactionId } = await inbound(harness, source, "Can I see the black ankara abaya?");

    await harness.action(internal.assistantReply.prepareForInteraction, { interactionId });

    const [dispatch] = await dispatches(harness);
    expect(dispatch).toMatchObject({ state: "reserved", catalogContextItemId: itemId });
    expect(dispatch.catalogMediaItemId).toBeUndefined();
    expect(dispatch.content).toContain("don't have photos or video");
    expect(await harness.run((ctx) => ctx.db.query("ownerRescueRequests").collect())).toHaveLength(0);
  });

  it("does not resolve a generic media request to an unrelated single item when the named item is not saved", async () => {
    const harness = createHarness();
    const source = await setup(harness, "catalog-unknown-media");
    await addItem(source, { name: "Leather Sandals", aliases: ["sandals"], media: mediaSeed(source) });
    const { interactionId } = await inbound(harness, source, "Can I see the gold chain");

    await harness.action(internal.assistantReply.prepareForInteraction, { interactionId });

    expect(await dispatches(harness)).toHaveLength(0);
    const gaps = await harness.run((ctx) => ctx.db.query("catalogGaps").collect());
    expect(gaps).toHaveLength(1);
    expect(gaps[0]).toMatchObject({ queryKey: "gold chain", count: 1 });
  });

  it("cancels a reserved media turn when the owner removes the photos before submission", async () => {
    const harness = createHarness();
    const source = await setup(harness, "catalog-media-removed");
    const itemId = await addItem(source, { media: mediaSeed(source) });
    const { interactionId } = await inbound(harness, source, "Can I see the black ankara abaya?");

    await harness.action(internal.assistantReply.prepareForInteraction, { interactionId });
    const [dispatch] = await dispatches(harness);
    expect(dispatch.catalogMediaItemId).toBe(itemId);

    await source.owner.mutation(api.catalog.saveItem, {
      businessId: source.businessId,
      itemId,
      kind: "product",
      name: "Black Ankara Abaya",
      aliases: ["abaya"],
      priceKobo: 1_250_000,
      quoteMode: "auto",
      availability: "in_stock",
      variants: [],
      media: [],
    });
    vi.stubEnv("FOUNDATION_PROVIDER_ENABLED", "true");
    vi.stubEnv("EVOLUTION_GO_URL", "https://provider.example.test");
    vi.stubEnv("EVOLUTION_GO_API_KEY", "synthetic-provider-key");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await harness.action(internal.assistantReply.submit, { dispatchId: dispatch._id });

    expect(await harness.run((ctx) => ctx.db.get(dispatch._id))).toMatchObject({ state: "cancelled" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects reserving media that does not belong to the business item or is detached", async () => {
    const harness = createHarness();
    const source = await setup(harness, "catalog-media-ownership");
    const other = await setup(harness, "catalog-media-other");
    const itemId = await addItem(source, { media: mediaSeed(source) });
    const otherItemId = await addItem(other, { media: mediaSeed(other) });
    const media = mediaSeed(source);
    const detachedId = await addItem(source, {
      name: "Detached Album",
      aliases: ["detached album"],
      media: [media[0]],
    });
    await harness.run((ctx) => ctx.db.patch(detachedId, {
      media: [{ ...media[0], publicId: "businesses/another-business/catalog/x" }],
    }));
    const { interactionId } = await inbound(harness, source, "Hi");

    const content = "Yes — we have Black Ankara Abaya. I'll send the photos or video here now.";
    expect(await harness.mutation(internal.assistantReply.reserve, { interactionId, content, catalogMediaItemId: otherItemId })).toBeNull();
    expect(await harness.mutation(internal.assistantReply.reserve, { interactionId, content, catalogMediaItemId: detachedId })).toBeNull();
    const reserved = await harness.mutation(internal.assistantReply.reserve, { interactionId, content, catalogMediaItemId: itemId });
    expect(reserved).not.toBeNull();
    expect(await harness.run((ctx) => ctx.db.get(reserved!))).toMatchObject({ catalogMediaItemId: itemId });
  });
});
