import { describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import {
  COMMERCIAL_SAFE_REWRITE_RULES,
  isAcknowledgementTurn,
  looksLikeHandoffReply,
  safeAcknowledgementReply,
} from "../convex/lib/conversation";
import { aiTenant, createHarness, drain, type Harness } from "./harness";

const directPrompt = "You represent Launch Safety, a Nigerian retail business. Answer only with verified facts from this system prompt, never invent prices, stock, delivery dates, policies, discounts, or payment details, ask one short clarifying question when information is missing, and escalate complaints, refunds, and uncertain requests to the owner using concise friendly WhatsApp language.";

const PHONE = "2348000000077@s.whatsapp.net";
const reviewReply = "Thanks for your message. I’ll pass this to the team to review.";

type Tenant = Awaited<ReturnType<typeof aiTenant>>;
type ChatBody = { model?: string; messages?: Array<{ role?: string; content?: string }> };

async function configure(source: Tenant) {
  await source.owner.mutation(api.businessProfile.save, {
    businessId: source.businessId,
    systemPrompt: directPrompt,
    customerAutoReplyEnabled: true,
    groupAutoReplyEnabled: false,
  });
}

async function addAutomationItem(source: Tenant) {
  return await source.owner.mutation(api.catalog.saveItem, {
    businessId: source.businessId,
    kind: "service",
    name: "WhatsApp Automation",
    aliases: ["whatsapp ai", "whatsapp automation", "ai agent"],
    priceKobo: 20_000_000,
    quoteMode: "auto",
    availability: "in_stock",
    variants: [],
    media: [
      { publicId: `businesses/${source.businessId}/catalog/automation-image`, url: `https://res.cloudinary.com/demo/image/upload/v1/businesses/${source.businessId}/catalog/automation.jpg`, resourceType: "image", format: "jpg" },
      { publicId: `businesses/${source.businessId}/catalog/automation-video`, url: `https://res.cloudinary.com/demo/video/upload/v1/businesses/${source.businessId}/catalog/automation.mp4`, resourceType: "video", format: "mp4" },
    ],
  });
}

async function inbound(
  harness: Harness,
  source: Tenant,
  content: string,
  existing?: { customerId: Id<"customers">; conversationId: Id<"conversations"> },
) {
  vi.setSystemTime(Date.now() + 1_000);
  const now = Date.now();
  return await harness.run(async (ctx) => {
    const business = await ctx.db.get(source.businessId);
    const customerId = existing?.customerId ?? await ctx.db.insert("customers", {
      businessId: source.businessId,
      phone: PHONE,
      identityKey: PHONE,
      name: "Conversation Buyer",
      totalValue: 0,
      lastInteraction: now,
      lastInboundAt: now,
      isGroup: false,
      tags: ["captured"],
    });
    const conversationId = existing?.conversationId ?? await ctx.db.insert("conversations", {
      businessId: source.businessId,
      customerId,
      identityKey: PHONE,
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

async function deliverTurn(
  harness: Harness,
  source: Tenant,
  content: string,
  existing?: { customerId: Id<"customers">; conversationId: Id<"conversations"> },
) {
  const turn = await inbound(harness, source, content, existing);
  await harness.action(internal.assistantReply.prepareForInteraction, { interactionId: turn.interactionId });
  await drain(harness);
  return turn;
}

async function dispatchesFor(harness: Harness) {
  return await harness.run((ctx) => ctx.db.query("assistantDispatches").collect());
}

function isQualificationRequest(body: ChatBody) {
  return (body.messages?.[0]?.content ?? "").startsWith("You extract and assess sales lead qualification facts");
}

function qualificationRequests(requests: ChatBody[]) {
  return requests.filter(isQualificationRequest);
}

function replyRequests(requests: ChatBody[]) {
  return requests.filter((body) => !isQualificationRequest(body));
}

function systemOf(body: ChatBody) {
  return body.messages?.find((message) => message.role === "system")?.content ?? "";
}

function messagesOf(body: ChatBody) {
  return (body.messages ?? []).map((message) => ({ role: message.role ?? "", content: message.content ?? "" }));
}

function installFetch(options: {
  qualification?: string;
  reply: (body: ChatBody, replyIndex: number) => string | Response;
}) {
  vi.stubEnv("FOUNDATION_PROVIDER_ENABLED", "true");
  vi.stubEnv("EVOLUTION_GO_URL", "https://provider.example.test");
  vi.stubEnv("EVOLUTION_GO_API_KEY", "synthetic-provider-key");
  vi.stubEnv("GROQ_API_KEY", "synthetic-groq-key");
  vi.stubEnv("GROQ_LLM_MODEL", "openai/gpt-oss-120b");
  vi.stubEnv("CONVEX_AI_GATEWAY_MODEL", "");
  const groqRequests: ChatBody[] = [];
  const providerPaths: string[] = [];
  let providerSequence = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "https://api.groq.com/openai/v1/chat/completions") {
      const body = JSON.parse(String(init?.body ?? "{}")) as ChatBody;
      groqRequests.push(body);
      if (isQualificationRequest(body)) {
        return Response.json({
          choices: [{
            message: {
              content: options.qualification ?? JSON.stringify({
                salesIntent: false,
                optOut: false,
                answers: [],
                fit: "uncertain",
                fitConfidence: 0.3,
                fitReason: "No qualification details yet.",
              }),
            },
          }],
        });
      }
      const index = groqRequests.filter((entry) => !isQualificationRequest(entry)).length - 1;
      const result = options.reply(body, index);
      if (result instanceof Response) return result;
      return Response.json({ choices: [{ message: { content: result } }] });
    }
    const path = new URL(url).pathname;
    providerPaths.push(path);
    if (path === "/message/presence") return Response.json({ message: "success" });
    if (path === "/send/text") return Response.json({ data: { Info: { ID: `provider-text-${++providerSequence}` } } });
    if (path === "/send/media") return Response.json({ data: { Info: { ID: `provider-media-${++providerSequence}` } } });
    throw new Error(`Unexpected fetch: ${url}`);
  }));
  return { groqRequests, providerPaths };
}

describe("conversation helpers", () => {
  it.each([
    "Okay", "ok", "alright, thanks", "Got it", "Thank you", "No problem",
    "well noted", "Ok o", "Thanks a lot", "k", "Noted sir", "Good",
  ])("recognises %s as an acknowledgement", (text) => {
    expect(isAcknowledgementTurn(text)).toBe(true);
  });

  it.each([
    "Yes", "No", "Done", "Sure", "Okay send me the pictures", "Okay how much?",
    "Yes I want to pay", "Book me for tomorrow", "Do you have it?",
    "Okay but I need it tomorrow", "Thanks for the price list you sent me yesterday morning",
  ])("does not treat %s as an acknowledgement", (text) => {
    expect(isAcknowledgementTurn(text)).toBe(false);
  });

  it("builds neutral acknowledgement fallbacks", () => {
    expect(safeAcknowledgementReply("Okay")).toBe("Got it. Let me know if you need anything else.");
    expect(safeAcknowledgementReply("Thanks!")).toBe("You're welcome. Let me know if you need anything else.");
    expect(safeAcknowledgementReply("Thank you so much")).toBe("You're welcome. Let me know if you need anything else.");
  });

  it("detects replies that promise an internal handoff", () => {
    for (const reply of [
      "Thanks for your message. I’ll pass this to the team to review.",
      "I'll check and get back to you.",
      "Our team will confirm shortly.",
      "Let me check that for you.",
      "I've forwarded this to the owner.",
      "I will escalate this to the manager.",
    ]) {
      expect(looksLikeHandoffReply(reply), reply).toBe(true);
    }
    for (const reply of [
      "Got it. Let me know if you need anything else.",
      "You're welcome. Let me know if you need anything else.",
      "Anytime. Would you like me to share the next steps?",
    ]) {
      expect(looksLikeHandoffReply(reply), reply).toBe(false);
    }
  });
});

describe("conversation continuity", () => {
  it("handles a greeting, quote, media and okay in one conversation without owner rescue", async () => {
    const harness = createHarness();
    const source = await aiTenant(harness, "conversation-production-flow");
    await configure(source);
    const itemId = await addAutomationItem(source);
    const { groqRequests } = installFetch({
      reply: (_body, index) => [
        "Good morning! How can I help you today?",
        "Anytime. Let me know if you'd like to get started.",
      ][index] ?? "Thanks for reaching out.",
    });

    const greeting = await deliverTurn(harness, source, "Good morning");
    let all = await dispatchesFor(harness);
    expect(all.find((dispatch) => dispatch.interactionId === greeting.interactionId)).toMatchObject({
      state: "accepted",
      content: "Good morning! How can I help you today?",
    });

    const quote = await deliverTurn(harness, source, "I was looking at building a WhatsApp ai agent for my business\nCan you tell me the cost", greeting);
    all = await dispatchesFor(harness);
    expect(all.find((dispatch) => dispatch.interactionId === quote.interactionId)).toMatchObject({
      state: "accepted",
      catalogItemId: itemId,
      content: expect.stringContaining("₦200,000"),
    });

    const media = await deliverTurn(harness, source, "Can I see an example, maybe a picture or something", greeting);
    all = await dispatchesFor(harness);
    expect(all.find((dispatch) => dispatch.interactionId === media.interactionId)).toMatchObject({
      state: "accepted",
      catalogMediaItemId: itemId,
      content: expect.stringContaining("photos or video"),
    });

    const okay = await deliverTurn(harness, source, "Okay", greeting);
    all = await dispatchesFor(harness);
    const okayDispatch = all.find((dispatch) => dispatch.interactionId === okay.interactionId);
    expect(okayDispatch).toMatchObject({
      state: "accepted",
      content: "Anytime. Let me know if you'd like to get started.",
    });
    expect(okayDispatch?.content).not.toMatch(/team|review/i);

    expect(await harness.run((ctx) => ctx.db.query("ownerRescueRequests").collect())).toEqual([]);
    expect(await harness.run((ctx) => ctx.db.query("leadQualifications").collect())).toEqual([]);
    expect(await harness.run((ctx) => ctx.db.query("catalogGaps").collect())).toEqual([]);

    const replies = replyRequests(groqRequests);
    expect(replies).toHaveLength(2);
    expect(qualificationRequests(groqRequests)).toHaveLength(1);

    const okayRequest = replies[1];
    const okaySystem = systemOf(okayRequest);
    expect(okaySystem).toContain("Conversation continuity and steering rules:");
    expect(okaySystem.toLowerCase()).toContain("do not escalate to a team or owner");
    expect(okaySystem).not.toContain("Automatic lead qualification");

    const okayMessages = messagesOf(okayRequest);
    const assistantTexts = okayMessages.filter((message) => message.role === "assistant").map((message) => message.content);
    const customerTexts = okayMessages.filter((message) => message.role === "user").map((message) => message.content);
    expect(assistantTexts.some((text) => text.includes("[amount already shared]"))).toBe(true);
    expect(assistantTexts).toContain("[Sent a photo of WhatsApp Automation]");
    expect(assistantTexts).toContain("[Sent a video of WhatsApp Automation]");
    expect(customerTexts.some((text) => text.includes("Good morning"))).toBe(true);
    expect(customerTexts.some((text) => text.includes("Can I see an example, maybe a picture or something"))).toBe(true);
    const combined = okayMessages.map((message) => message.content).join("\n");
    expect(combined).not.toContain("₦");
    expect(combined).not.toContain("200,000");
  });

  it("rewrites a blocked commercial draft and sends the clean retry", async () => {
    const harness = createHarness();
    const source = await aiTenant(harness, "conversation-commercial-retry");
    await configure(source);
    const { groqRequests } = installFetch({
      reply: (_body, index) => index === 0
        ? "Yes, it costs ₦200,000. Would you like to pay now?"
        : "Got it. Let me know if you need anything else.",
    });

    const turn = await deliverTurn(harness, source, "Okay");
    const [dispatch] = await dispatchesFor(harness);
    expect(dispatch).toMatchObject({
      interactionId: turn.interactionId,
      state: "accepted",
      content: "Got it. Let me know if you need anything else.",
    });
    expect(await harness.run((ctx) => ctx.db.query("ownerRescueRequests").collect())).toEqual([]);
    expect(qualificationRequests(groqRequests)).toHaveLength(0);

    const replies = replyRequests(groqRequests);
    expect(replies).toHaveLength(2);
    expect(systemOf(replies[0])).not.toContain("Rewrite rules for this attempt only");
    expect(systemOf(replies[1])).toContain("Rewrite rules for this attempt only");
    expect(systemOf(replies[1])).toContain(COMMERCIAL_SAFE_REWRITE_RULES);
  });

  it("rewrites a handoff-style reply to an acknowledgement", async () => {
    const harness = createHarness();
    const source = await aiTenant(harness, "conversation-handoff-rewrite");
    await configure(source);
    const { groqRequests } = installFetch({
      reply: (_body, index) => index === 0
        ? reviewReply
        : "Got it. Let me know if you'd like to continue.",
    });

    await deliverTurn(harness, source, "Okay");

    const [dispatch] = await dispatchesFor(harness);
    expect(dispatch).toMatchObject({
      state: "accepted",
      content: "Got it. Let me know if you'd like to continue.",
    });
    expect(await harness.run((ctx) => ctx.db.query("ownerRescueRequests").collect())).toEqual([]);
    const replies = replyRequests(groqRequests);
    expect(replies).toHaveLength(2);
    expect(systemOf(replies[1])).toContain("Rewrite rules for this attempt only");
  });

  it.each([
    { inbound: "Okay", fallback: "Got it. Let me know if you need anything else." },
    { inbound: "Thanks", fallback: "You're welcome. Let me know if you need anything else." },
  ] as const)("falls back to a neutral acknowledgement when every draft is unsafe for $inbound", async ({ inbound: content, fallback }) => {
    const harness = createHarness();
    const source = await aiTenant(harness, `conversation-ack-fallback-${content}`);
    await configure(source);
    const { groqRequests } = installFetch({
      reply: (_body, index) => index === 0
        ? reviewReply
        : "It's ₦200,000, payment tonight.",
    });

    await deliverTurn(harness, source, content);

    const [dispatch] = await dispatchesFor(harness);
    expect(dispatch).toMatchObject({ state: "accepted", content: fallback });
    expect(dispatch.content).not.toMatch(/team|review|₦|200,000/i);
    expect(await harness.run((ctx) => ctx.db.query("ownerRescueRequests").collect())).toEqual([]);
    expect(qualificationRequests(groqRequests)).toHaveLength(0);
    expect(replyRequests(groqRequests)).toHaveLength(2);
  });

  it("uses the neutral acknowledgement fallback when the rewrite request fails", async () => {
    const harness = createHarness();
    const source = await aiTenant(harness, "conversation-rewrite-failure");
    await configure(source);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { groqRequests } = installFetch({
      reply: (_body, index) => index === 0
        ? "I'll pass this to the team to review."
        : new Response(JSON.stringify({ error: { code: "server_error" } }), { status: 500 }),
    });

    await deliverTurn(harness, source, "Got it");

    const [dispatch] = await dispatchesFor(harness);
    expect(dispatch).toMatchObject({
      state: "accepted",
      content: "Got it. Let me know if you need anything else.",
    });
    expect(await harness.run((ctx) => ctx.db.query("ownerRescueRequests").collect())).toEqual([]);
    expect(logged.mock.calls.some(([tag, message]) => tag === "assistant_reply_rewrite_failed" && message === "GROQ_HTTP_500_server_error")).toBe(true);
    expect(replyRequests(groqRequests)).toHaveLength(2);
    logged.mockRestore();
  });

  it("still escalates an unsupported commercial draft on a normal customer question", async () => {
    const harness = createHarness();
    const source = await aiTenant(harness, "conversation-non-ack-escalation");
    await configure(source);
    const { groqRequests } = installFetch({
      reply: (_body, index) => index === 0
        ? "It's ₦250,000 and you can pay today."
        : "Payment is ₦250,000 today.",
    });

    const turn = await deliverTurn(harness, source, "Can you build a website for my business?");

    const rescues = await harness.run((ctx) => ctx.db.query("ownerRescueRequests").collect());
    expect(rescues).toHaveLength(1);
    expect(rescues[0]).toMatchObject({
      interactionId: turn.interactionId,
      reason: "high_risk",
      customerHoldingReply: reviewReply,
      state: "open",
    });
    const [dispatch] = await dispatchesFor(harness);
    expect(dispatch).toMatchObject({ interactionId: turn.interactionId, state: "accepted", content: reviewReply });
    const replies = replyRequests(groqRequests);
    expect(replies).toHaveLength(2);
    expect(systemOf(replies[1])).toContain("Rewrite rules for this attempt only");
  });

  it("scopes model history to the conversation and excludes unapproved or derived rows", async () => {
    const harness = createHarness();
    const source = await aiTenant(harness, "conversation-history-scope");
    await configure(source);
    const itemId = await source.owner.mutation(api.catalog.saveItem, {
      businessId: source.businessId,
      kind: "product",
      name: "Widget",
      aliases: ["widget"],
      priceKobo: 500_000,
      quoteMode: "auto",
      availability: "in_stock",
      variants: [],
      media: [],
    });
    vi.setSystemTime(Date.now() + 60_000);
    const now = Date.now();

    const currentId = await harness.run(async (ctx) => {
      const business = await ctx.db.get(source.businessId);
      const epoch = business?.aiProcessingEpoch;
      const customerId = await ctx.db.insert("customers", {
        businessId: source.businessId,
        phone: "2348000000088@s.whatsapp.net",
        identityKey: "history-scope-customer",
        name: "Scope Buyer",
        totalValue: 0,
        lastInteraction: now,
        lastInboundAt: now,
        isGroup: false,
        tags: ["captured"],
      });
      const conversationA = await ctx.db.insert("conversations", {
        businessId: source.businessId,
        customerId,
        identityKey: "history-scope-a",
        revision: 1,
        lastEventAt: now,
        lastInboundAt: now,
        messageCount: 1,
      });
      const conversationB = await ctx.db.insert("conversations", {
        businessId: source.businessId,
        customerId,
        identityKey: "history-scope-b",
        revision: 1,
        lastEventAt: now,
        lastInboundAt: now,
        messageCount: 1,
      });
      const base = {
        businessId: source.businessId,
        customerId,
        sessionId: source.sessionId,
        receivedAt: now,
        aiProcessingEpoch: epoch,
        messageType: "text" as const,
        manualReviewRequired: false,
        isGroup: false,
        wasMentioned: false,
      };
      const earlier = await ctx.db.insert("interactions", {
        ...base,
        conversationId: conversationA,
        role: "customer",
        content: "Hello, do you sell Widget?",
        timestamp: now - 25_000,
      });
      const dispatch = (overrides: Record<string, unknown>) => ctx.db.insert("assistantDispatches", {
        businessId: source.businessId,
        interactionId: earlier,
        customerId,
        sessionId: source.sessionId,
        target: "2348000000088@s.whatsapp.net",
        isGroup: false,
        content: "Yes, we have Widget. It's ₦5,000.",
        state: "accepted",
        attempts: 1,
        createdAt: now - 23_000,
        updatedAt: now - 23_000,
        ...overrides,
      });

      await ctx.db.insert("interactions", {
        ...base,
        conversationId: conversationA,
        role: "owner",
        content: "We are open on weekdays.",
        timestamp: now - 30_000,
      });
      await ctx.db.insert("interactions", {
        ...base,
        conversationId: conversationA,
        role: "customer",
        content: "My budget is ₦50,000",
        timestamp: now - 24_000,
      });

      const quoteDispatch = await dispatch({ catalogItemId: itemId, createdAt: now - 23_000, updatedAt: now - 23_000 });
      await ctx.db.insert("interactions", {
        ...base,
        conversationId: conversationA,
        role: "owner",
        content: "Yes, we have Widget. It's ₦5,000.",
        timestamp: now - 22_900,
        assistantDispatchId: quoteDispatch,
      });

      const mediaDispatch = await dispatch({
        catalogItemId: itemId,
        catalogMediaItemId: itemId,
        content: "Yes, we have Widget. It's ₦5,000. I'll send the photos or video here now.",
        createdAt: now - 22_000,
        updatedAt: now - 22_000,
      });
      await ctx.db.insert("interactions", {
        ...base,
        conversationId: conversationA,
        role: "owner",
        content: "",
        messageType: "image",
        mediaUrl: "https://res.cloudinary.com/demo/image/upload/v1/businesses/widget.jpg",
        timestamp: now - 21_900,
        assistantDispatchId: mediaDispatch,
      });

      const unapprovedDispatch = await dispatch({ content: "It's ₦9,000.", createdAt: now - 20_000, updatedAt: now - 20_000 });
      await ctx.db.insert("interactions", {
        ...base,
        conversationId: conversationA,
        role: "owner",
        content: "It's ₦9,000.",
        timestamp: now - 19_900,
        assistantDispatchId: unapprovedDispatch,
      });

      await ctx.db.insert("interactions", {
        ...base,
        conversationId: conversationA,
        role: "owner",
        content: "Old price was ₦7,000.",
        timestamp: now - 18_000,
      });

      const appointmentDispatch = await dispatch({
        appointmentDerived: true,
        content: "Your appointment is confirmed for 3pm.",
        createdAt: now - 17_000,
        updatedAt: now - 17_000,
      });
      await ctx.db.insert("interactions", {
        ...base,
        conversationId: conversationA,
        role: "owner",
        content: "Your appointment is confirmed for 3pm.",
        timestamp: now - 16_900,
        assistantDispatchId: appointmentDispatch,
        appointmentDerived: true,
      });
      await ctx.db.insert("interactions", {
        ...base,
        conversationId: conversationA,
        role: "customer",
        content: "Reminder: appointment at 3pm",
        timestamp: now - 12_000,
        appointmentDerived: true,
      });

      const pendingDispatch = await dispatch({ state: "reserved", content: "Not yet sent.", createdAt: now - 16_000, updatedAt: now - 16_000 });
      await ctx.db.insert("interactions", {
        ...base,
        conversationId: conversationA,
        role: "owner",
        content: "Not yet sent.",
        timestamp: now - 15_900,
        assistantDispatchId: pendingDispatch,
      });

      const sellerDispatch = await dispatch({ kind: "seller_reply", content: "Seller manual note", createdAt: now - 15_000, updatedAt: now - 15_000 });
      await ctx.db.insert("interactions", {
        ...base,
        conversationId: conversationA,
        role: "owner",
        content: "Seller manual note",
        timestamp: now - 14_900,
        assistantDispatchId: sellerDispatch,
      });

      const holdingDispatch = await dispatch({ content: reviewReply, createdAt: now - 14_000, updatedAt: now - 14_000 });
      await ctx.db.insert("interactions", {
        ...base,
        conversationId: conversationA,
        role: "owner",
        content: reviewReply,
        timestamp: now - 13_900,
        assistantDispatchId: holdingDispatch,
      });

      await ctx.db.insert("interactions", {
        ...base,
        conversationId: conversationA,
        role: "customer",
        content: "Flagged for manual review",
        timestamp: now - 13_000,
        manualReviewRequired: true,
      });
      await ctx.db.insert("interactions", {
        ...base,
        conversationId: conversationA,
        role: "customer",
        content: "Old imported message",
        timestamp: now - 12_500,
        metaHistorical: true,
      });
      await ctx.db.insert("interactions", {
        ...base,
        conversationId: conversationB,
        role: "customer",
        content: "Secret from another conversation",
        timestamp: now - 11_000,
      });

      return await ctx.db.insert("interactions", {
        ...base,
        conversationId: conversationA,
        role: "customer",
        content: "Okay",
        timestamp: now,
      });
    });

    const history = await harness.query(internal.assistantReply.recentConversation, { interactionId: currentId });
    expect(history).toEqual([
      { role: "owner", content: "We are open on weekdays." },
      { role: "customer", content: "Hello, do you sell Widget?" },
      { role: "customer", content: "My budget is [amount]" },
      { role: "owner", content: "Yes, we have Widget. It's [amount already shared]." },
      { role: "owner", content: "[Sent a photo of Widget]" },
    ]);
    const serialized = JSON.stringify(history);
    for (const secret of ["Secret from another conversation", "Reminder", "₦", "9,000", "7,000", "Flagged", "Old imported", "Not yet sent", "Seller manual", "50,000", "pass this to the team"]) {
      expect(serialized).not.toContain(secret);
    }
  });
});
