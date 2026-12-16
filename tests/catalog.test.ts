import { beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import {
  MAX_CATALOG_IMAGE_BYTES,
  composeCatalogReply,
  containsStatedAmount,
  formatNaira,
  isBargainingTurn,
  isBookingTurn,
  isCatalogInfoIntent,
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
  media?: Array<{ publicId: string; url: string; resourceType: "image" | "video" }>;
  gapId?: Id<"catalogGaps">;
};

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

async function inbound(harness: Harness, source: Awaited<ReturnType<typeof setup>>, content: string) {
  const now = Date.now();
  const phone = `2348070000${String(++chatCounter).padStart(3, "0")}@s.whatsapp.net`;
  return await harness.run(async (ctx) => {
    const business = await ctx.db.get(source.businessId);
    const customerId = await ctx.db.insert("customers", {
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
    const conversationId = await ctx.db.insert("conversations", {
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
});
