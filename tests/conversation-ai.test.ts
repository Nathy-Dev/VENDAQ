import { describe, expect, it, vi } from "vitest";
import { api } from "../convex/_generated/api";
import {
  detectDeterministicPersonalChat,
  evaluateConversationRelevanceHeuristics,
  hasBusinessSignal,
  isSimpleGreetingOrAck,
  parseRelevanceClassification,
} from "../convex/lib/conversationRelevance";
import { aiTenant, createHarness, drain, message, tenant, webhook } from "./harness";

const systemPrompt = "You represent Nathy Dev AI Agency. We build machine-learning solutions, custom models, AI chatbots, and automation workflows. Answer only from verified business facts, never invent prices or policies, and use concise WhatsApp replies.";

function enableMockProviders() {
  vi.stubEnv("FOUNDATION_PROVIDER_ENABLED", "true");
  vi.stubEnv("EVOLUTION_GO_URL", "https://provider.example.test");
  vi.stubEnv("EVOLUTION_GO_API_KEY", "synthetic-provider-key");
  vi.stubEnv("GROQ_API_KEY", "synthetic-groq-key");
  vi.stubEnv("GROQ_LLM_MODEL", "synthetic-chat-model");
  vi.stubEnv("CONVEX_AI_GATEWAY_MODEL", "");
}

describe("conversation relevance helpers", () => {
  it("protects business messages including family gift orders", () => {
    for (const text of [
      "Do you teach AI automation",
      "So you do machine learning",
      "How much is the black shoe?",
      "I want to order a cake for my mum's birthday",
      "Hello, are you open today?",
      "Can I book a consultation for my brother's business?",
    ]) {
      expect(hasBusinessSignal(text), text).toBe(true);
      expect(detectDeterministicPersonalChat(text), text).toBeNull();
    }
  });

  it("treats bare greetings and acknowledgements as uncertain instead of personal", () => {
    for (const text of ["Hi", "Happy New Year!", "Good morning", "Okay thanks", "How are you?"]) {
      expect(isSimpleGreetingOrAck(text), text).toBe(true);
      expect(evaluateConversationRelevanceHeuristics(text)?.kind, text).toBe("uncertain");
    }
  });

  it("detects unmistakable personal family and friend messages", () => {
    for (const text of [
      "Hey bro, mummy said you should come home for dinner tonight",
      "Abeg borrow me 5k till Friday",
      "Love you babe, call me when you're free",
      "Did you watch the match tonight?",
      "Are you at home?",
    ]) {
      expect(detectDeterministicPersonalChat(text)?.kind, text).toBe("personal");
    }
  });

  it("parses LLM relevance JSON conservatively", () => {
    expect(parseRelevanceClassification(`{"classification":"personal","confidence":0.92,"reason":"Catching up with a friend"}`)).toMatchObject({
      shouldPause: true,
      decision: { kind: "personal", confidence: 0.92, reason: "Catching up with a friend" },
    });
    expect(parseRelevanceClassification(`\`\`\`json\n{"classification":"personal","confidence":0.7,"reason":"Maybe casual"}\n\`\`\``)).toMatchObject({
      shouldPause: false,
      decision: { kind: "personal", confidence: 0.7 },
    });
    expect(parseRelevanceClassification(`{"classification":"business","confidence":0.95,"reason":"Asking about service"}`)).toMatchObject({
      shouldPause: false,
      decision: { kind: "business" },
    });
    expect(parseRelevanceClassification("Not JSON reply text")).toMatchObject({
      shouldPause: false,
      decision: { kind: "uncertain", confidence: 0 },
    });
  });
});

describe("per-conversation AI controls and auto-pause", () => {
  it("lets the owner pause AI for one conversation without pausing others", async () => {
    enableMockProviders();
    const harness = createHarness();
    const source = await aiTenant(harness);
    const otherOwner = await tenant(harness, "other-owner");
    await source.owner.mutation(api.businessProfile.save, {
      businessId: source.businessId,
      systemPrompt,
      customerAutoReplyEnabled: true,
      groupAutoReplyEnabled: false,
      leadQualificationEnabled: false,
    });

    const pausedChat = "2348000000101@s.whatsapp.net";
    const activeChat = "2348000000102@s.whatsapp.net";
    const replyText = "Yes, we build AI automation workflows.";

    vi.stubGlobal("fetch", vi.fn(async (input) => {
      const path = new URL(String(input)).pathname;
      if (path === "/openai/v1/chat/completions") return Response.json({ choices: [{ message: { content: replyText } }] });
      if (path === "/message/presence") return Response.json({ message: "success" });
      if (path === "/send/text") return Response.json({ messageId: "reply-active-chat" });
      throw new Error(`UNEXPECTED_PROVIDER_CALL:${path}`);
    }));

    // Create both conversations first.
    await webhook(harness, message(source, { id: "p-1", chat: pausedChat, content: { conversation: "Hi" } }));
    await webhook(harness, message(source, { id: "a-1", chat: activeChat, content: { conversation: "Hi" } }));
    await drain(harness);

    const contacts = await source.owner.query(api.foundation.customers, { businessId: source.businessId });
    const pausedContact = contacts.find((c) => c.identity === pausedChat)!;
    const activeContact = contacts.find((c) => c.identity === activeChat)!;
    expect(pausedContact.conversationId).toBeTruthy();
    expect(activeContact.conversationId).toBeTruthy();

    // Cross-tenant and unauthenticated access rejected.
    await expect(otherOwner.owner.mutation(api.foundation.setConversationAi, {
      businessId: source.businessId,
      conversationId: pausedContact.conversationId!,
      enabled: false,
    })).rejects.toThrow("NOT_FOUND");
    await expect(harness.mutation(api.foundation.setConversationAi, {
      businessId: source.businessId,
      conversationId: pausedContact.conversationId!,
      enabled: false,
    })).rejects.toThrow("UNAUTHENTICATED");

    // Seed a pending follow-up on pausedChat and verify turning AI off cancels it.
    const followUpId = await harness.run((ctx) => ctx.db.insert("followUpTasks", {
      businessId: source.businessId,
      customerId: pausedContact.customerId,
      conversationId: pausedContact.conversationId!,
      reason: "buying_signal",
      dueAt: Date.now() + 60_000,
      status: "pending",
      createdAt: Date.now(),
      autoState: "scheduled",
      autoScheduledAt: Date.now() + 60_000,
    }));

    await source.owner.mutation(api.foundation.setConversationAi, {
      businessId: source.businessId,
      conversationId: pausedContact.conversationId!,
      enabled: false,
    });

    const updatedContacts = await source.owner.query(api.foundation.customers, { businessId: source.businessId });
    expect(updatedContacts.find((c) => c.customerId === pausedContact.customerId)).toMatchObject({
      aiPaused: true,
      aiPausedSource: "manual",
      aiManualOverride: true,
    });
    expect(await harness.run((ctx) => ctx.db.get(followUpId))).toMatchObject({
      status: "cancelled",
      cancellationReason: "CONVERSATION_AI_PAUSED",
      autoState: "suppressed",
    });

    // Clear previous dispatches before sending fresh turns to both chats.
    const beforeCount = (await harness.run((ctx) => ctx.db.query("assistantDispatches").collect())).length;
    vi.setSystemTime(Date.now() + 2_000);
    await webhook(harness, message(source, { id: "p-2", chat: pausedChat, content: { conversation: "How much for automation?" } }));
    await webhook(harness, message(source, { id: "a-2", chat: activeChat, content: { conversation: "Do you build AI automation?" } }));
    await drain(harness);

    // Paused message still synced into the inbox, without classifier or AI reply.
    const pausedMessages = await source.owner.query(api.foundation.messages, {
      businessId: source.businessId,
      customerId: pausedContact.customerId,
    });
    expect(pausedMessages).toContainEqual(expect.objectContaining({ text: "How much for automation?" }));

    const dispatches = await harness.run((ctx) => ctx.db.query("assistantDispatches").collect());
    expect(dispatches).toHaveLength(beforeCount + 1);
    expect(dispatches.at(-1)).toMatchObject({ customerId: activeContact.customerId, state: "accepted" });

    const pausedInbound = await harness.run(async (ctx) =>
      (await ctx.db.query("interactions").withIndex("by_whatsapp_id", (b) => b.eq("whatsappMessageId", "p-2")).first()),
    );
    expect(pausedInbound?.classifierLabel).toBeUndefined();
    expect(pausedInbound?.aiProcessingEpoch).toBeNull();
  });

  it("auto-pauses personal chats via heuristic and respects owner manual override", async () => {
    enableMockProviders();
    const harness = createHarness();
    const source = await aiTenant(harness);
    await source.owner.mutation(api.businessProfile.save, {
      businessId: source.businessId,
      systemPrompt,
      customerAutoReplyEnabled: true,
      groupAutoReplyEnabled: false,
      leadQualificationEnabled: false,
    });

    const familyChat = "2348000000201@s.whatsapp.net";
    vi.stubGlobal("fetch", vi.fn(async (input) => {
      const path = new URL(String(input)).pathname;
      if (path === "/openai/v1/chat/completions") return Response.json({ choices: [{ message: { content: "Happy to help with AI automation!" } }] });
      if (path === "/message/presence") return Response.json({ message: "success" });
      if (path === "/send/text") return Response.json({ messageId: "override-reply" });
      throw new Error(`UNEXPECTED_PROVIDER_CALL:${path}`);
    }));

    await webhook(harness, message(source, {
      id: "family-1",
      chat: familyChat,
      content: { conversation: "Hey bro, mummy said you should come home for dinner tonight" },
    }));
    await drain(harness);

    const [contact] = await source.owner.query(api.foundation.customers, { businessId: source.businessId });
    expect(contact).toMatchObject({
      aiPaused: true,
      aiPausedSource: "auto_non_business",
    });
    expect(contact.aiPausedReason).toBeTruthy();
    expect(await harness.run((ctx) => ctx.db.query("assistantDispatches").collect())).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();

    // Owner explicitly turns AI back on -> manual override prevents auto-re-pause.
    await source.owner.mutation(api.foundation.setConversationAi, {
      businessId: source.businessId,
      conversationId: contact.conversationId!,
      enabled: true,
    });
    vi.setSystemTime(Date.now() + 2_000);
    await webhook(harness, message(source, {
      id: "family-2",
      chat: familyChat,
      content: { conversation: "Did you watch the match tonight?" },
    }));
    await drain(harness);

    const [afterOverride] = await source.owner.query(api.foundation.customers, { businessId: source.businessId });
    expect(afterOverride).toMatchObject({ aiPaused: false, aiManualOverride: true });
    expect(await harness.run((ctx) => ctx.db.query("assistantDispatches").collect())).toHaveLength(1);
  });

  it("auto-pauses nuanced personal chats via the LLM watcher without replying", async () => {
    enableMockProviders();
    const harness = createHarness();
    const source = await aiTenant(harness);
    await source.owner.mutation(api.businessProfile.save, {
      businessId: source.businessId,
      systemPrompt,
      customerAutoReplyEnabled: true,
      groupAutoReplyEnabled: false,
      leadQualificationEnabled: false,
    });

    const friendChat = "2348000000301@s.whatsapp.net";
    const sendCalls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input) => {
      const path = new URL(String(input)).pathname;
      if (path === "/openai/v1/chat/completions") {
        return Response.json({
          choices: [{
            message: {
              content: JSON.stringify({
                classification: "personal",
                confidence: 0.94,
                reason: "Friend coordinating Saturday drinks",
              }),
            },
          }],
        });
      }
      sendCalls.push(path);
      throw new Error(`UNEXPECTED_SEND:${path}`);
    }));

    await webhook(harness, message(source, {
      id: "friend-1",
      chat: friendChat,
      content: { conversation: "Tunde said we should meet at his place on Saturday, I am bringing the drinks" },
    }));
    await drain(harness);

    const [contact] = await source.owner.query(api.foundation.customers, { businessId: source.businessId });
    expect(contact).toMatchObject({
      aiPaused: true,
      aiPausedSource: "auto_non_business",
      aiPausedReason: "Friend coordinating Saturday drinks",
    });
    expect(sendCalls).toEqual([]);
    expect(await harness.run((ctx) => ctx.db.query("assistantDispatches").collect())).toEqual([]);
  });

  it("never auto-pauses an existing buyer with an order", async () => {
    enableMockProviders();
    const harness = createHarness();
    const source = await aiTenant(harness);
    await source.owner.mutation(api.businessProfile.save, {
      businessId: source.businessId,
      systemPrompt,
      customerAutoReplyEnabled: true,
      groupAutoReplyEnabled: false,
      leadQualificationEnabled: false,
    });

    const buyerChat = "2348000000401@s.whatsapp.net";
    vi.stubGlobal("fetch", vi.fn(async (input) => {
      const path = new URL(String(input)).pathname;
      if (path === "/openai/v1/chat/completions") return Response.json({ choices: [{ message: { content: "Haha thanks! Let me know if you need anything for your project." } }] });
      if (path === "/message/presence") return Response.json({ message: "success" });
      if (path === "/send/text") return Response.json({ messageId: "buyer-reply" });
      throw new Error(`UNEXPECTED_PROVIDER_CALL:${path}`);
    }));

    await webhook(harness, message(source, { id: "buyer-0", chat: buyerChat, content: { conversation: "Hi" } }));
    await drain(harness);
    const [contact] = await source.owner.query(api.foundation.customers, { businessId: source.businessId });

    await harness.run((ctx) => ctx.db.insert("orders", {
      businessId: source.businessId,
      customerId: contact.customerId,
      items: [{ name: "AI Audit", quantity: 1, price: 50000 }],
      totalAmount: 50000,
      status: "paid",
      createdAt: Date.now(),
    }));

    vi.setSystemTime(Date.now() + 2_000);
    await webhook(harness, message(source, {
      id: "buyer-1",
      chat: buyerChat,
      content: { conversation: "Did you watch the match tonight?" },
    }));
    await drain(harness);

    const [updated] = await source.owner.query(api.foundation.customers, { businessId: source.businessId });
    expect(updated.aiPaused).toBe(false);
  });

  it("allows turning AI off in read-only mode but blocks turning it back on", async () => {
    const harness = createHarness();
    const source = await aiTenant(harness);
    await webhook(harness, message(source, { id: "ro-1", content: { conversation: "Hi" } }));
    await drain(harness);
    const [contact] = await source.owner.query(api.foundation.customers, { businessId: source.businessId });

    await harness.run(async (ctx) => {
      const subscription = await ctx.db.query("businessSubscriptions").withIndex("by_business", (builder) => builder.eq("businessId", source.businessId)).unique();
      await ctx.db.patch(subscription!._id, { status: "expired", trialEndsAt: Date.now() - 1, currentPeriodEnd: Date.now() - 1 });
    });

    await source.owner.mutation(api.foundation.setConversationAi, {
      businessId: source.businessId,
      conversationId: contact.conversationId!,
      enabled: false,
    });
    await expect(source.owner.mutation(api.foundation.setConversationAi, {
      businessId: source.businessId,
      conversationId: contact.conversationId!,
      enabled: true,
    })).rejects.toThrow("BILLING_UPGRADE_REQUIRED");
  });
});
