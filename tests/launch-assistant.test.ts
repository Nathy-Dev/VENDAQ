import { beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { assistantReplyDelayMs } from "../convex/lib/launch";
import { normalizeAssistantReply } from "../convex/lib/assistantStyle";
import { providerSendResult } from "../convex/lib/evolution";
import { aiTenant, createHarness, drain, message, tenant, webhook } from "./harness";

const directPrompt = "You represent Launch Safety, a Nigerian retail business. Answer only with verified facts from this system prompt, never invent prices, stock, delivery dates, policies, discounts, or payment details, ask one short clarifying question when information is missing, and escalate complaints, refunds, and uncertain requests to the owner using concise friendly WhatsApp language.";

async function inboundInteraction(
  harness: ReturnType<typeof createHarness>,
  source: Awaited<ReturnType<typeof tenant>>,
  options: { content?: string; isGroup?: boolean; wasMentioned?: boolean; target?: string; messageType?: "text" | "audio"; classifierLabel?: "buying_signal" | "inquiry" | "payment_related" | "casual_noise" | "manual_review"; withConversation?: boolean } = {},
) {
  const now = Date.now();
  return await harness.run(async (ctx) => {
    const target = options.target ?? (options.isGroup ? "120000000099@g.us" : "2348000000099@s.whatsapp.net");
    const customerId = await ctx.db.insert("customers", {
      businessId: source.businessId,
      phone: target,
      identityKey: `assistant-${target}`,
      name: options.isGroup ? "Launch group" : "Launch buyer",
      totalValue: 0,
      lastInteraction: now,
      lastInboundAt: now,
      isGroup: options.isGroup ?? false,
      tags: options.isGroup ? ["group"] : ["captured"],
    });
    const conversationId = options.withConversation
      ? await ctx.db.insert("conversations", {
          businessId: source.businessId,
          customerId,
          identityKey: `assistant-${target}`,
          revision: 1,
          lastEventAt: now,
          lastInboundAt: now,
          messageCount: 1,
        })
      : undefined;
    return await ctx.db.insert("interactions", {
      businessId: source.businessId,
      customerId,
      ...(conversationId ? { conversationId } : {}),
      sessionId: source.sessionId,
      role: "customer",
      content: options.content ?? "Is this available?",
      timestamp: now,
      receivedAt: now,
      aiProcessingEpoch: (await ctx.db.get(source.businessId))?.aiProcessingEpoch,
      messageType: options.messageType ?? "text",
      manualReviewRequired: false,
      isGroup: options.isGroup ?? false,
      wasMentioned: options.wasMentioned ?? false,
      ...(options.classifierLabel ? { classifierLabel: options.classifierLabel } : {}),
    });
  });
}

describe("Launch 1 assistant authorization", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    process.env.AUTH_JWT_ISSUER = "https://auth.example.test";
    process.env.FOUNDATION_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
  });

  it("uses a bounded natural reply delay that grows with message length", () => {
    const short = assistantReplyDelayMs(20, "short-interaction");
    const long = assistantReplyDelayMs(500, "long-interaction");
    expect(short).toBeGreaterThanOrEqual(3_000);
    expect(long).toBeLessThanOrEqual(15_000);
    expect(long).toBeGreaterThan(short);
  });

  it("removes em and en dashes from assistant replies", () => {
    expect(normalizeAssistantReply("Yes o \u2014 e dey available \u2013 send your size."))
      .toBe("Yes o, e dey available, send your size.");
    expect(normalizeAssistantReply("Delivery takes 2–3 days."))
      .toBe("Delivery takes 2 to 3 days.");
  });

  it("strips markdown and list formatting that reads like a brochure", () => {
    expect(normalizeAssistantReply("**Bold** and *emphasis* only.")).toBe("Bold and emphasis only.");
    expect(normalizeAssistantReply("### Services\n- Shoes\n- Bags")).toBe("Services\nShoes\nBags");
    expect(normalizeAssistantReply("1. First option\n2. Second option")).toBe("First option\nSecond option");
    expect(normalizeAssistantReply("*Website design*, landing pages.\n*Automation*, chatbots."))
      .toBe("Website design, landing pages.\nAutomation, chatbots.");
    expect(normalizeAssistantReply("Delivery takes 2 * 3 days")).toBe("Delivery takes 2 * 3 days");
  });

  it("uses the customer's speech pattern and stores a dash-free reply", async () => {
    const harness = createHarness();
    const source = await aiTenant(harness, "speech-pattern");
    await source.owner.mutation(api.businessProfile.save, {
      businessId: source.businessId,
      systemPrompt: directPrompt,
      customerAutoReplyEnabled: true,
      groupAutoReplyEnabled: false,
    });
    const interactionId = await inboundInteraction(harness, source, { content: "Abeg, una get this shoe for size 42?" });
    vi.stubEnv("GROQ_API_KEY", "synthetic-groq-key");
    vi.stubEnv("GROQ_LLM_MODEL", "openai/gpt-oss-120b");
    let requestBody: { messages?: Array<{ role?: string; content?: string }>; max_completion_tokens?: number; reasoning_effort?: string } | undefined;
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async (input, init?: RequestInit) => {
      if (String(input) === "https://api.groq.com/openai/v1/chat/completions") {
        requestBody = JSON.parse(String(init?.body));
        return Response.json({ choices: [{ message: { content: "Yes o \u2014 e dey available. Abeg confirm the colour." } }] });
      }
      return new Response(null, { status: 404 });
    }));

    await harness.action(internal.assistantReply.prepareForInteraction, { interactionId });

    const systemMessage = requestBody?.messages?.find((message) => message.role === "system")?.content ?? "";
    expect(systemMessage).toContain("business system prompt has priority");
    expect(systemMessage).toContain("Within the style allowed by the business system prompt");
    expect(systemMessage).toContain("English, Nigerian Pidgin, or a natural mix");
    expect(systemMessage).toContain("Never use an em dash or en dash");
    expect(systemMessage).toContain("No markdown, asterisks, bold, italics, headings");
    expect(systemMessage).toContain("Never repeat an answer you already sent in this conversation");
    expect(requestBody?.max_completion_tokens).toBe(1_024);
    expect(requestBody?.reasoning_effort).toBe("low");
    expect(requestBody?.messages?.at(-1)?.content).toContain("Abeg, una get this shoe for size 42?");
    const [dispatch] = await harness.run((ctx) => ctx.db.query("assistantDispatches").collect());
    expect(dispatch.content).toBe("Yes o, e dey available. Abeg confirm the colour.");
    expect(dispatch.content).not.toMatch(/[\u2014\u2013]/);
  });

  it("flags a voice-note transcript so the reply answers the likely intent", async () => {
    const harness = createHarness();
    const source = await aiTenant(harness, "voice-note-intent");
    await source.owner.mutation(api.businessProfile.save, {
      businessId: source.businessId,
      systemPrompt: directPrompt,
      customerAutoReplyEnabled: true,
      groupAutoReplyEnabled: false,
    });
    const interactionId = await inboundInteraction(harness, source, {
      content: "Get one business website I'd run, e.g., I like need website for am.",
      messageType: "audio",
    });
    vi.stubEnv("GROQ_API_KEY", "synthetic-groq-key");
    vi.stubEnv("GROQ_LLM_MODEL", "synthetic-model");
    let requestBody: { messages?: Array<{ role?: string; content?: string }>; max_completion_tokens?: number; reasoning_effort?: string } | undefined;
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async (input, init?: RequestInit) => {
      if (String(input) !== "https://api.groq.com/openai/v1/chat/completions") return new Response(null, { status: 404 });
      requestBody = JSON.parse(String(init?.body));
      return Response.json({ choices: [{ message: { content: "Sorry, I didn't quite get that. Are you asking for a website for your business?" } }] });
    }));

    await harness.action(internal.assistantReply.prepareForInteraction, { interactionId });

    const latest = requestBody?.messages?.at(-1)?.content ?? "";
    expect(latest).toContain("voice-note transcript");
    expect(latest).toContain("ask one short clarifying question");
  });

  it("logs a provider status code instead of failing silently", async () => {
    const harness = createHarness();
    const source = await aiTenant(harness, "provider-failure");
    await source.owner.mutation(api.businessProfile.save, {
      businessId: source.businessId,
      systemPrompt: directPrompt,
      customerAutoReplyEnabled: true,
      groupAutoReplyEnabled: false,
    });
    const interactionId = await inboundInteraction(harness, source);
    vi.stubEnv("GROQ_API_KEY", "synthetic-groq-key");
    vi.stubEnv("GROQ_LLM_MODEL", "openai/gpt-oss-120b");
    vi.stubEnv("CONVEX_AI_GATEWAY_MODEL", "");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ error: { code: "rate_limit_exceeded" } }, { status: 429 })));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    await harness.action(internal.assistantReply.prepareForInteraction, { interactionId });

    expect(logged.mock.calls.some(([tag, message]) => tag === "assistant_reply_prepare_failed" && message === "GROQ_HTTP_429_rate_limit_exceeded")).toBe(true);
    expect(await harness.run((ctx) => ctx.db.query("assistantDispatches").collect())).toHaveLength(0);
    logged.mockRestore();
  });

  it("keeps the business response pattern above customer style matching", async () => {
    const harness = createHarness();
    const source = await aiTenant(harness, "business-style-priority");
    const formalPrompt = "You represent Business Style Priority, a Nigerian professional-services business. Always reply in formal English, address the customer politely, use complete sentences, and never use slang or Pidgin. Answer only with verified business facts, never invent prices, availability, timing, payment details, or policies, and ask one concise clarifying question when required information is missing.";
    await source.owner.mutation(api.businessProfile.save, {
      businessId: source.businessId,
      systemPrompt: formalPrompt,
      customerAutoReplyEnabled: true,
      groupAutoReplyEnabled: false,
    });
    const interactionId = await inboundInteraction(harness, source, { content: "Abeg una fit help me sharp sharp?" });
    vi.stubEnv("GROQ_API_KEY", "synthetic-groq-key");
    vi.stubEnv("GROQ_LLM_MODEL", "synthetic-model");
    let systemMessage = "";
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async (input, init?: RequestInit) => {
      if (String(input) === "https://api.groq.com/openai/v1/chat/completions") {
        const body = JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content: string }> };
        systemMessage = body.messages.find((message) => message.role === "system")?.content ?? "";
        return Response.json({ choices: [{ message: { content: "Certainly. Please tell us which service you require." } }] });
      }
      return new Response(null, { status: 404 });
    }));

    await harness.action(internal.assistantReply.prepareForInteraction, { interactionId });

    expect(systemMessage.startsWith(formalPrompt)).toBe(true);
    expect(systemMessage).toContain("business system prompt has priority for facts, tone, language, and wording");
    const [dispatch] = await harness.run((ctx) => ctx.db.query("assistantDispatches").collect());
    expect(dispatch.content).toBe("Certainly. Please tell us which service you require.");
  });

  it("requires a comprehensive system prompt before replies can be authorized", async () => {
    const harness = createHarness();
    const source = await tenant(harness, "prompt-required");
    await expect(source.owner.mutation(api.businessProfile.save, {
      businessId: source.businessId,
      systemPrompt: "We sell shoes.",
      customerAutoReplyEnabled: true,
      groupAutoReplyEnabled: false,
    })).rejects.toThrow();

    const workspace = await source.owner.query(api.foundation.workspace, {});
    expect(workspace?.customerAutoReplyEnabled).toBe(false);
    expect(workspace?.hasBusinessSystemPrompt).toBe(false);
  });

  it("stores separate customer and group authorization", async () => {
    const harness = createHarness();
    const source = await tenant(harness, "consent-scopes");
    const systemPrompt = "You represent Consent Scopes, a Lagos footwear business. Answer only from these facts, never invent prices or stock, ask one short question when details are missing, explain delivery accurately, escalate refunds and complaints to the owner, and use concise friendly WhatsApp replies without markdown.";
    await source.owner.mutation(api.businessProfile.save, {
      businessId: source.businessId,
      systemPrompt,
      customerAutoReplyEnabled: true,
      groupAutoReplyEnabled: false,
    });

    const profile = await source.owner.query(api.businessProfile.get, { businessId: source.businessId });
    expect(profile.systemPrompt).toBe(systemPrompt);
    expect(profile.customerAutoReplyEnabled).toBe(true);
    expect(profile.groupAutoReplyEnabled).toBe(false);
  });

  it("keeps business knowledge editable when billing is read-only", async () => {
    const harness = createHarness();
    const source = await tenant(harness, "read-only-business-knowledge");
    await harness.run(async (ctx) => {
      const subscription = await ctx.db.query("businessSubscriptions").withIndex("by_business", (builder) => builder.eq("businessId", source.businessId)).unique();
      await ctx.db.patch(subscription!._id, { status: "expired", trialEndsAt: Date.now() - 1, currentPeriodEnd: Date.now() - 1, updatedAt: Date.now() });
    });

    await source.owner.mutation(api.businessProfile.save, {
      businessId: source.businessId,
      systemPrompt: directPrompt,
      customerAutoReplyEnabled: false,
      groupAutoReplyEnabled: false,
    });

    const profile = await source.owner.query(api.businessProfile.get, { businessId: source.businessId });
    expect(profile.systemPrompt).toBe(directPrompt);
    expect(profile.customerAutoReplyEnabled).toBe(false);
    expect(profile.groupAutoReplyEnabled).toBe(false);
  });

  it("still blocks paid reply authorization when billing is read-only", async () => {
    const harness = createHarness();
    const source = await tenant(harness, "read-only-reply-authorization");
    await harness.run(async (ctx) => {
      const subscription = await ctx.db.query("businessSubscriptions").withIndex("by_business", (builder) => builder.eq("businessId", source.businessId)).unique();
      await ctx.db.patch(subscription!._id, { status: "expired", trialEndsAt: Date.now() - 1, currentPeriodEnd: Date.now() - 1, updatedAt: Date.now() });
    });

    await expect(source.owner.mutation(api.businessProfile.save, {
      businessId: source.businessId,
      systemPrompt: directPrompt,
      customerAutoReplyEnabled: true,
      groupAutoReplyEnabled: false,
    })).rejects.toThrow("BILLING_UPGRADE_REQUIRED");
  });

  it("keeps each group disabled until it is individually enabled", async () => {
    const harness = createHarness();
    const source = await tenant(harness, "group-opt-in");
    const systemPrompt = "You represent Group Opt In, a business selling clothing in Nigeria. Only answer using known business facts, never invent prices, payment details, delivery dates, or stock, ask for clarification when necessary, and escalate complaints, refunds, and uncertain requests to the owner in concise WhatsApp language.";
    await source.owner.mutation(api.businessProfile.save, {
      businessId: source.businessId,
      systemPrompt,
      customerAutoReplyEnabled: false,
      groupAutoReplyEnabled: true,
    });
    await harness.mutation(internal.groups.upsertFromProvider, {
      businessId: source.businessId,
      groups: [
        { jid: "120000000001@g.us", name: "Seller community", memberCount: 20, role: "admin" },
        { jid: "120000000002@g.us", name: "Industry news", memberCount: 200, role: "member" },
      ],
    });

    let groups = await source.owner.query(api.groups.list, { businessId: source.businessId });
    expect(groups.every((group) => !group.isEnabled)).toBe(true);
    await source.owner.mutation(api.groups.setEnabled, { businessId: source.businessId, groupJid: "120000000001@g.us", isEnabled: true });
    groups = await source.owner.query(api.groups.list, { businessId: source.businessId });
    expect(groups.find((group) => group.groupJid === "120000000001@g.us")?.isEnabled).toBe(true);
    expect(groups.find((group) => group.groupJid === "120000000002@g.us")?.isEnabled).toBe(false);
  });

  it("does not expose Status-to-Cash observations during Launch 1", async () => {
    const harness = createHarness();
    const source = await tenant(harness, "status-blocked");
    await source.owner.mutation(api.extensions.updateSettings, { businessId: source.businessId, statusViewerListEnabled: true, automatedSendingRequested: false });
    const settings = await source.owner.query(api.extensions.settings, { businessId: source.businessId });
    expect(settings.statusViewerListEnabled).toBe(false);
    expect(await source.owner.query(api.extensions.statusViewers, { businessId: source.businessId })).toEqual([]);
  });

  it("does not reserve a reply without a prompt or the matching consent scope", async () => {
    const harness = createHarness();
    const source = await aiTenant(harness, "reservation-gates");
    const interactionId = await inboundInteraction(harness, source);
    expect(await harness.mutation(internal.assistantReply.reserve, { interactionId, content: "Available." })).toBeNull();

    await source.owner.mutation(api.businessProfile.save, {
      businessId: source.businessId,
      systemPrompt: directPrompt,
      customerAutoReplyEnabled: false,
      groupAutoReplyEnabled: true,
    });
    expect(await harness.mutation(internal.assistantReply.reserve, { interactionId, content: "Available." })).toBeNull();
    expect(await harness.run((ctx) => ctx.db.query("assistantDispatches").collect())).toEqual([]);
  });

  it("requires an enabled group and honors mention-only before reserving", async () => {
    const harness = createHarness();
    const source = await aiTenant(harness, "group-reservation-gates");
    await source.owner.mutation(api.businessProfile.save, {
      businessId: source.businessId,
      systemPrompt: directPrompt,
      customerAutoReplyEnabled: false,
      groupAutoReplyEnabled: true,
    });
    await harness.mutation(internal.groups.upsertFromProvider, {
      businessId: source.businessId,
      groups: [{ jid: "120000000099@g.us", name: "Launch group", memberCount: 20, role: "admin" }],
    });
    const unmentioned = await inboundInteraction(harness, source, { isGroup: true, wasMentioned: false });
    expect(await harness.mutation(internal.assistantReply.reserve, { interactionId: unmentioned, content: "Hello group." })).toBeNull();

    await source.owner.mutation(api.groups.setEnabled, { businessId: source.businessId, groupJid: "120000000099@g.us", isEnabled: true });
    expect(await harness.mutation(internal.assistantReply.reserve, { interactionId: unmentioned, content: "Hello group." })).toBeNull();

    const mentioned = await inboundInteraction(harness, source, { isGroup: true, wasMentioned: true });
    expect(await harness.mutation(internal.assistantReply.reserve, { interactionId: mentioned, content: "Hello group." })).not.toBeNull();
  });

  it("enforces each simple group governance mode before AI generation", async () => {
    const harness = createHarness();
    const source = await aiTenant(harness, "group-governance");
    const groupJid = "120000000088@g.us";
    await source.owner.mutation(api.businessProfile.save, { businessId: source.businessId, systemPrompt: directPrompt, customerAutoReplyEnabled: false, groupAutoReplyEnabled: true });
    await harness.mutation(internal.groups.upsertFromProvider, { businessId: source.businessId, groups: [{ jid: groupJid, name: "Governed group", memberCount: 25, role: "admin" }] });
    await source.owner.mutation(api.groups.setEnabled, { businessId: source.businessId, groupJid, isEnabled: true });

    const mentioned = await inboundInteraction(harness, source, { isGroup: true, wasMentioned: true, target: groupJid, classifierLabel: "buying_signal" });
    const question = await inboundInteraction(harness, source, { isGroup: true, target: groupJid, classifierLabel: "inquiry" });
    const unmentioned = await inboundInteraction(harness, source, { isGroup: true, target: groupJid, classifierLabel: "buying_signal" });

    await source.owner.mutation(api.groups.setGovernance, { businessId: source.businessId, groupJid, mode: "watch", allowPrivateHandoff: false });
    expect(await harness.query(internal.assistantReply.candidateForInteraction, { interactionId: mentioned })).toBeNull();
    await source.owner.mutation(api.groups.setGovernance, { businessId: source.businessId, groupJid, mode: "suggest", allowPrivateHandoff: false });
    expect(await harness.query(internal.assistantReply.candidateForInteraction, { interactionId: mentioned })).toBeNull();
    await source.owner.mutation(api.groups.setGovernance, { businessId: source.businessId, groupJid, mode: "mentions", allowPrivateHandoff: false });
    expect(await harness.query(internal.assistantReply.candidateForInteraction, { interactionId: mentioned })).not.toBeNull();
    expect(await harness.query(internal.assistantReply.candidateForInteraction, { interactionId: unmentioned })).toBeNull();
    await source.owner.mutation(api.groups.setGovernance, { businessId: source.businessId, groupJid, mode: "common_questions", allowPrivateHandoff: true });
    expect(await harness.query(internal.assistantReply.candidateForInteraction, { interactionId: question })).not.toBeNull();
    expect(await harness.query(internal.assistantReply.candidateForInteraction, { interactionId: unmentioned })).toBeNull();
    await source.owner.mutation(api.groups.setGovernance, { businessId: source.businessId, groupJid, mode: "custom", allowPrivateHandoff: false, customInstructions: "Only answer questions about delivery and opening hours." });
    const custom = await harness.query(internal.assistantReply.candidateForInteraction, { interactionId: unmentioned });
    expect(custom?.systemPrompt).toContain("Only answer questions about delivery and opening hours.");
  });

  it("creates at most one dispatch for a duplicate interaction", async () => {
    const harness = createHarness();
    const source = await aiTenant(harness, "dispatch-deduplication");
    await source.owner.mutation(api.businessProfile.save, {
      businessId: source.businessId,
      systemPrompt: directPrompt,
      customerAutoReplyEnabled: true,
      groupAutoReplyEnabled: false,
    });
    const interactionId = await inboundInteraction(harness, source);
    const first = await harness.mutation(internal.assistantReply.reserve, { interactionId, content: "Available." });
    const duplicate = await harness.mutation(internal.assistantReply.reserve, { interactionId, content: "A duplicate reply." });
    expect(first).not.toBeNull();
    expect(duplicate).toBeNull();
    expect(await harness.run((ctx) => ctx.db.query("assistantDispatches").collect())).toHaveLength(1);
  });

  it("answers a follow-up message sent seconds after the previous reply", async () => {
    const harness = createHarness();
    const source = await aiTenant(harness, "dispatch-follow-up");
    await source.owner.mutation(api.businessProfile.save, {
      businessId: source.businessId,
      systemPrompt: directPrompt,
      customerAutoReplyEnabled: true,
      groupAutoReplyEnabled: false,
    });
    const confirmation = await inboundInteraction(harness, source, { content: "2:30" });
    const followUp = await inboundInteraction(harness, source, { content: "nathydev01@gmail.com" });
    expect(await harness.mutation(internal.assistantReply.reserve, { interactionId: confirmation, content: "You're booked for Tuesday at 2:30 pm. Reply with your email address for the invitation." })).not.toBeNull();
    // A booking follow-up lands seconds later on the same phone number; it must
    // still be answered instead of being dropped by a per-target cooldown.
    expect(await harness.mutation(internal.assistantReply.reserve, { interactionId: followUp, content: "Thanks — I've added nathydev01@gmail.com to the calendar invitation." })).not.toBeNull();
  });

  it("cancels a reserved reply when consent is revoked before submission", async () => {
    const harness = createHarness();
    const source = await aiTenant(harness, "consent-revocation");
    await source.owner.mutation(api.businessProfile.save, {
      businessId: source.businessId,
      systemPrompt: directPrompt,
      customerAutoReplyEnabled: true,
      groupAutoReplyEnabled: false,
    });
    const interactionId = await inboundInteraction(harness, source);
    const dispatchId = await harness.mutation(internal.assistantReply.reserve, { interactionId, content: "Available." });
    expect(dispatchId).not.toBeNull();
    await source.owner.mutation(api.businessProfile.save, {
      businessId: source.businessId,
      systemPrompt: directPrompt,
      customerAutoReplyEnabled: false,
      groupAutoReplyEnabled: false,
    });
    await harness.action(internal.assistantReply.submit, { dispatchId: dispatchId! });
    expect(await harness.run((ctx) => ctx.db.get(dispatchId!))).toMatchObject({ state: "cancelled", attempts: 1, errorCode: "AUTHORIZATION_REVOKED_BEFORE_SUBMIT" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("sends a catalogue quote whose customer question also mentioned price", async () => {
    const harness = createHarness();
    const source = await aiTenant(harness, "catalog-quote-submit");
    await source.owner.mutation(api.businessProfile.save, {
      businessId: source.businessId,
      systemPrompt: directPrompt,
      customerAutoReplyEnabled: true,
      groupAutoReplyEnabled: false,
    });
    const itemId = await source.owner.mutation(api.catalog.saveItem, {
      businessId: source.businessId,
      kind: "service",
      name: "WhatsApp Automation",
      aliases: ["whatsapp automation"],
      priceKobo: 20_000_000,
      quoteMode: "auto",
      availability: "in_stock",
      variants: [],
      media: [],
    });
    const interactionId = await inboundInteraction(harness, source, { content: "Can you tell me the cost of whatsapp automation?" });
    const content = "Yes, we have whatsapp Automation. It's ₦200,000.";
    const dispatchId = await harness.mutation(internal.assistantReply.reserve, { interactionId, content, catalogItemId: itemId });
    expect(dispatchId).not.toBeNull();
    vi.stubEnv("FOUNDATION_PROVIDER_ENABLED", "true");
    vi.stubEnv("EVOLUTION_GO_URL", "https://provider.example.test");
    vi.stubEnv("EVOLUTION_GO_API_KEY", "synthetic-provider-key");
    const sent: string[] = [];
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async (input) => {
      if (String(input).endsWith("/message/presence")) return Response.json({ message: "success" });
      return Response.json({ data: { Info: { ID: `synthetic-${sent.push("sent")}` } } });
    }));

    await harness.action(internal.assistantReply.submit, { dispatchId: dispatchId! });

    expect(await harness.run((ctx) => ctx.db.get(dispatchId!))).toMatchObject({ state: "accepted", catalogItemId: itemId });
  });

  it("still cancels an unpriced reply when the customer asked about cost", async () => {
    const harness = createHarness();
    const source = await aiTenant(harness, "catalog-quote-unapproved");
    await source.owner.mutation(api.businessProfile.save, {
      businessId: source.businessId,
      systemPrompt: directPrompt,
      customerAutoReplyEnabled: true,
      groupAutoReplyEnabled: false,
    });
    const interactionId = await inboundInteraction(harness, source, { content: "Can you tell me the cost of whatsapp automation?" });
    // No catalogue item is attached, so the amount was never authorized.
    const dispatchId = await harness.mutation(internal.assistantReply.reserve, { interactionId, content: "Yes, we have whatsapp Automation. It's ₦200,000." });
    expect(dispatchId).toBeNull();
  });

  it("sends catalogue photos and video after the reply and mirrors them in the inbox", async () => {
    const harness = createHarness();
    const source = await aiTenant(harness, "catalog-media-evolution");
    await source.owner.mutation(api.businessProfile.save, {
      businessId: source.businessId,
      systemPrompt: directPrompt,
      customerAutoReplyEnabled: true,
      groupAutoReplyEnabled: false,
    });
    const imageUrl = `https://res.cloudinary.com/demo/image/upload/v1/businesses/${source.businessId}/catalog/abaya.jpg`;
    const videoUrl = `https://res.cloudinary.com/demo/video/upload/v1/businesses/${source.businessId}/catalog/abaya.mp4`;
    await source.owner.mutation(api.catalog.saveItem, {
      businessId: source.businessId,
      kind: "product",
      name: "Black Ankara Abaya",
      aliases: ["abaya"],
      priceKobo: 1_250_000,
      quoteMode: "auto",
      availability: "in_stock",
      variants: [],
      media: [
        { publicId: `businesses/${source.businessId}/catalog/abaya`, url: imageUrl, resourceType: "image", format: "jpg" },
        { publicId: `businesses/${source.businessId}/catalog/abaya-video`, url: videoUrl, resourceType: "video", format: "mp4" },
      ],
    });
    const interactionId = await inboundInteraction(harness, source, { content: "Can I see the black ankara abaya?", withConversation: true });
    vi.stubEnv("FOUNDATION_PROVIDER_ENABLED", "true");
    vi.stubEnv("EVOLUTION_GO_URL", "https://provider.example.test");
    vi.stubEnv("EVOLUTION_GO_API_KEY", "synthetic-provider-key");
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async (input, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : {} });
      if (url.endsWith("/message/presence")) return Response.json({ message: "success" });
      if (url.endsWith("/send/text")) return Response.json({ data: { Info: { ID: "provider-text-id" } } });
      if (url.endsWith("/send/media")) return Response.json({ data: { Info: { ID: `provider-media-${calls.length}` } } });
      throw new Error(`Unexpected provider request: ${url}`);
    }));

    await harness.action(internal.assistantReply.prepareForInteraction, { interactionId });
    await drain(harness);

    const [dispatch] = await harness.run((ctx) => ctx.db.query("assistantDispatches").collect());
    expect(dispatch).toMatchObject({ state: "accepted", catalogMediaItemId: expect.anything() });
    expect(dispatch.errorCode).toBeUndefined();
    expect(dispatch.content).toContain("photos or video");
    expect(dispatch.content).not.toContain(imageUrl);
    expect(await harness.run((ctx) => ctx.db.query("ownerRescueRequests").collect())).toHaveLength(0);

    expect(calls.map((call) => new URL(call.url).pathname)).toEqual(["/message/presence", "/send/text", "/send/media", "/send/media"]);
    expect(calls[1].body).toMatchObject({ number: "2348000000099@s.whatsapp.net", text: dispatch.content });
    expect(calls[2].body).toEqual({ number: "2348000000099@s.whatsapp.net", url: imageUrl, type: "image", caption: "" });
    expect(calls[3].body).toEqual({ number: "2348000000099@s.whatsapp.net", url: videoUrl, type: "video", caption: "" });

    const customer = (await source.owner.query(api.foundation.customers, { businessId: source.businessId }))[0];
    const messages = await source.owner.query(api.foundation.messages, { businessId: source.businessId, customerId: customer.customerId });
    const ownerMessages = messages.filter((message) => message.role === "owner").sort((left, right) => left.timestamp - right.timestamp);
    expect(ownerMessages).toMatchObject([
      { text: dispatch.content, type: "text", mediaUrl: null },
      { type: "image", mediaUrl: imageUrl },
      { type: "video", mediaUrl: videoUrl },
    ]);
  });

  it("still sends the text and records partial media failure without retrying", async () => {
    const harness = createHarness();
    const source = await aiTenant(harness, "catalog-media-partial");
    await source.owner.mutation(api.businessProfile.save, {
      businessId: source.businessId,
      systemPrompt: directPrompt,
      customerAutoReplyEnabled: true,
      groupAutoReplyEnabled: false,
    });
    const imageUrl = `https://res.cloudinary.com/demo/image/upload/v1/businesses/${source.businessId}/catalog/abaya.jpg`;
    const videoUrl = `https://res.cloudinary.com/demo/video/upload/v1/businesses/${source.businessId}/catalog/abaya.mp4`;
    await source.owner.mutation(api.catalog.saveItem, {
      businessId: source.businessId,
      kind: "product",
      name: "Black Ankara Abaya",
      aliases: ["abaya"],
      priceKobo: 1_250_000,
      quoteMode: "auto",
      availability: "in_stock",
      variants: [],
      media: [
        { publicId: `businesses/${source.businessId}/catalog/abaya`, url: imageUrl, resourceType: "image", format: "jpg" },
        { publicId: `businesses/${source.businessId}/catalog/abaya-video`, url: videoUrl, resourceType: "video", format: "mp4" },
      ],
    });
    const interactionId = await inboundInteraction(harness, source, { content: "Can I see the black ankara abaya?", withConversation: true });
    vi.stubEnv("FOUNDATION_PROVIDER_ENABLED", "true");
    vi.stubEnv("EVOLUTION_GO_URL", "https://provider.example.test");
    vi.stubEnv("EVOLUTION_GO_API_KEY", "synthetic-provider-key");
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/message/presence")) return Response.json({ message: "success" });
      if (url.endsWith("/send/text")) return Response.json({ data: { Info: { ID: "provider-text-id" } } });
      if (url.endsWith("/send/media")) return new Response(null, { status: 500 });
      throw new Error(`Unexpected provider request: ${url}`);
    }));

    await harness.action(internal.assistantReply.prepareForInteraction, { interactionId });
    await drain(harness);

    const [dispatch] = await harness.run((ctx) => ctx.db.query("assistantDispatches").collect());
    expect(dispatch.state).toBe("accepted");
    expect(dispatch.errorCode).toContain("CATALOG_MEDIA_SEND_FAILED");
    const customer = (await source.owner.query(api.foundation.customers, { businessId: source.businessId }))[0];
    const messages = await source.owner.query(api.foundation.messages, { businessId: source.businessId, customerId: customer.customerId });
    expect(messages.filter((message) => message.role === "owner")).toHaveLength(1);
  });

  it("collapses Evolution Go SendMessage echoes of the assistant text and media", async () => {
    const harness = createHarness();
    const source = await aiTenant(harness, "catalog-media-echo");
    await source.owner.mutation(api.businessProfile.save, {
      businessId: source.businessId,
      systemPrompt: directPrompt,
      customerAutoReplyEnabled: true,
      groupAutoReplyEnabled: false,
    });
    const imageUrl = `https://res.cloudinary.com/demo/image/upload/v1/businesses/${source.businessId}/catalog/abaya.jpg`;
    await source.owner.mutation(api.catalog.saveItem, {
      businessId: source.businessId,
      kind: "product",
      name: "Black Ankara Abaya",
      aliases: ["abaya"],
      priceKobo: 1_250_000,
      quoteMode: "auto",
      availability: "in_stock",
      variants: [],
      media: [
        { publicId: `businesses/${source.businessId}/catalog/abaya`, url: imageUrl, resourceType: "image", format: "jpg" },
      ],
    });
    const interactionId = await inboundInteraction(harness, source, { content: "Can I see the black ankara abaya?", withConversation: true });
    vi.stubEnv("FOUNDATION_PROVIDER_ENABLED", "true");
    vi.stubEnv("EVOLUTION_GO_URL", "https://provider.example.test");
    vi.stubEnv("EVOLUTION_GO_API_KEY", "synthetic-provider-key");
    const sentIds: string[] = [];
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/message/presence")) return Response.json({ message: "success" });
      if (url.endsWith("/send/text")) {
        // Real Evolution Go uses the caller-supplied `id` as the outbound
        // message ID and reports it back at data.Info.ID; we send the inbound
        // interaction ID there.
        const body = JSON.parse(String(init?.body ?? "{}")) as { id?: string };
        const textId = body.id ?? "provider-text-id";
        sentIds.push(textId);
        return Response.json({ data: { Info: { ID: textId } } });
      }
      if (url.endsWith("/send/media")) {
        sentIds.push("provider-media-id");
        return Response.json({ data: { Info: { ID: "provider-media-id" } } });
      }
      throw new Error(`Unexpected provider request: ${url}`);
    }));

    await harness.action(internal.assistantReply.prepareForInteraction, { interactionId });
    await drain(harness);

    const messages = await source.owner.query(api.foundation.messages, { businessId: source.businessId, customerId: (await source.owner.query(api.foundation.customers, { businessId: source.businessId }))[0].customerId });
    const dispatch = (await harness.run((ctx) => ctx.db.query("assistantDispatches").collect()))[0];
    expect(sentIds[0]).toBe(dispatch.interactionId);
    expect(messages.filter((entry) => entry.role === "owner")).toHaveLength(2);

    // Evolution Go echoes each outbound message as a SendMessage webhook with
    // the same provider message ID, carrying the media caption or text body.
    const echoes = [
      message(source, { fromMe: true, id: sentIds[0], chat: "2348000000099@s.whatsapp.net", content: { conversation: dispatch.content } }),
      message(source, { fromMe: true, id: sentIds[1], chat: "2348000000099@s.whatsapp.net", content: { imageMessage: { caption: "" } } }),
    ];
    for (const echo of echoes) expect((await webhook(harness, echo)).status).toBe(202);
    await drain(harness);

    const afterEchoes = await source.owner.query(api.foundation.messages, { businessId: source.businessId, customerId: (await source.owner.query(api.foundation.customers, { businessId: source.businessId }))[0].customerId });
    const ownerMessages = afterEchoes.filter((entry) => entry.role === "owner").sort((left, right) => left.timestamp - right.timestamp);
    expect(ownerMessages).toMatchObject([
      { text: dispatch.content, type: "text", mediaUrl: null },
      { type: "image", mediaUrl: imageUrl },
    ]);
    // A duplicate echo delivery is still deduplicated after the first echo
    // attached its provider event key to the mirrored owner row.
    expect((await webhook(harness, echoes[1])).status).toBe(202);
    await drain(harness);
    const afterDuplicate = await source.owner.query(api.foundation.messages, { businessId: source.businessId, customerId: (await source.owner.query(api.foundation.customers, { businessId: source.businessId }))[0].customerId });
    expect(afterDuplicate.filter((entry) => entry.role === "owner")).toHaveLength(2);
  });

  it("parses the real provider message ID from Evolution Go send responses", () => {
    expect(providerSendResult({ message: "success", data: { Info: { ID: "3EB0ABC" } } })).toEqual({ messageId: "3EB0ABC" });
    expect(providerSendResult({ messageId: "swagger-message-id" })).toEqual({ messageId: "swagger-message-id" });
    expect(providerSendResult({})).toEqual({ messageId: null });
  });

  it("marks an ambiguous provider outcome unknown and never retries it", async () => {
    const harness = createHarness();
    const source = await aiTenant(harness, "ambiguous-provider");
    await source.owner.mutation(api.businessProfile.save, {
      businessId: source.businessId,
      systemPrompt: directPrompt,
      customerAutoReplyEnabled: true,
      groupAutoReplyEnabled: false,
    });
    const interactionId = await inboundInteraction(harness, source);
    const dispatchId = await harness.mutation(internal.assistantReply.reserve, { interactionId, content: "Available." });
    expect(dispatchId).not.toBeNull();
    vi.stubEnv("FOUNDATION_PROVIDER_ENABLED", "true");
    vi.stubEnv("EVOLUTION_GO_URL", "https://provider.example.test");
    vi.stubEnv("EVOLUTION_GO_API_KEY", "synthetic-provider-key");
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async (input) => {
      if (String(input).endsWith("/message/presence")) return Response.json({ message: "success" });
      throw new Error("provider timeout after submission");
    }));

    await harness.action(internal.assistantReply.submit, { dispatchId: dispatchId! });
    expect(await harness.run((ctx) => ctx.db.get(dispatchId!))).toMatchObject({ state: "unknown", attempts: 1, errorCode: "provider timeout after submission" });
    expect(fetch).toHaveBeenCalledTimes(2);

    await harness.action(internal.assistantReply.submit, { dispatchId: dispatchId! });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(await harness.run((ctx) => ctx.db.get(dispatchId!))).toMatchObject({ state: "unknown", attempts: 1 });
  });
});
