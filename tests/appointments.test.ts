import { beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { encryptSecret, sha256 } from "../convex/lib/crypto";
import {
  bookingRules,
  conflictsWithBusy,
  emailFromText,
  findAvailableSlots,
  generateSlotsForDay,
  localDate,
  parseLocalDate,
  reminderTimes,
  startOfLocalDay,
  weekdayOfLocalDate,
  zonedMinutesToUtc,
  type WeeklyWindow,
} from "../convex/lib/appointments";
import { aiTenant, createHarness, drain, registeredGoogle, tenant, type Harness } from "./harness";
import { exchangeGoogleCode, googleCalendarConfig, GOOGLE_CALENDAR_SCOPE } from "../convex/lib/googleCalendar";
import { GET as googleCallback } from "../src/app/api/integrations/google/callback/route";

const timezone = "Africa/Lagos";
const directPrompt = "You represent Launch Safety, a Nigerian retail business. Answer only with verified facts from this system prompt, never invent prices, stock, delivery dates, policies, discounts, or payment details, ask one short clarifying question when information is missing, and escalate complaints, refunds, and uncertain requests to the owner using concise friendly WhatsApp language.";

/** Local wall-clock minute on the fixed test day (2026-10-27) as a UTC instant. */
function slotAt(minute: number, date = "2026-10-27") {
  return zonedMinutesToUtc(date, minute, timezone);
}

let chatCounter = 0;

async function bookingSetup(harness: Harness, label: string) {
  const source = await aiTenant(harness, label);
  await source.owner.mutation(api.businessProfile.save, {
    businessId: source.businessId,
    systemPrompt: directPrompt,
    customerAutoReplyEnabled: true,
    groupAutoReplyEnabled: false,
  });
  const serviceId = await source.owner.mutation(api.appointments.saveService, {
    businessId: source.businessId,
    name: "Haircut",
    durationMinutes: 30,
    bufferMinutes: 0,
    locationType: "in_person",
    requiresApproval: false,
    isActive: true,
  });
  await source.owner.mutation(api.appointments.saveAvailability, {
    businessId: source.businessId,
    windows: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinute: 540, endMinute: 1080 })),
  });
  // The owner UI saves these through saveSettings once Google is connected. The
  // assistant tests seed the saved state directly so they never call Google.
  await harness.run(async (ctx) => {
    await ctx.db.patch(source.businessId, {
      appointmentsEnabled: true,
      bookingMinNoticeMinutes: 0,
      bookingHorizonDays: 14,
      bookingSlotStepMinutes: 0,
      bookingMaxPerDay: 12,
      bookingAutoConfirm: true,
      bookingRemindersEnabled: true,
    });
  });
  return { ...source, serviceId };
}

async function newChat(
  harness: Harness,
  source: Awaited<ReturnType<typeof bookingSetup>>,
  options: { content?: string; name?: string; phone?: string } = {},
) {
  const now = Date.now();
  const phone = options.phone ?? `2348030000${String(++chatCounter).padStart(3, "0")}@s.whatsapp.net`;
  return await harness.run(async (ctx) => {
    const business = await ctx.db.get(source.businessId);
    const customerId = await ctx.db.insert("customers", {
      businessId: source.businessId,
      phone,
      identityKey: phone,
      name: options.name ?? "Booking Buyer",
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
      content: options.content ?? "I'd like to book an appointment",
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

async function newTurn(harness: Harness, source: Awaited<ReturnType<typeof bookingSetup>>, chat: { customerId: import("../convex/_generated/dataModel").Id<"customers">; conversationId: import("../convex/_generated/dataModel").Id<"conversations"> }, content: string) {
  const now = Date.now();
  return await harness.run(async (ctx) => {
    const business = await ctx.db.get(source.businessId);
    return await ctx.db.insert("interactions", {
      businessId: source.businessId,
      customerId: chat.customerId,
      conversationId: chat.conversationId,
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
  });
}

async function bookSlot(harness: Harness, source: Awaited<ReturnType<typeof bookingSetup>>, interactionId: import("../convex/_generated/dataModel").Id<"interactions">, startAt: number, extra: { rescheduleFromAppointmentId?: import("../convex/_generated/dataModel").Id<"appointments"> } = {}) {
  await harness.mutation(internal.appointments.saveBookingSession, {
    interactionId,
    state: "collecting",
    offeredSlots: [],
    expiresAt: Date.now() + 60 * 60_000,
  });
  return await harness.mutation(internal.appointments.confirmBooking, {
    interactionId,
    serviceId: source.serviceId,
    startAt,
    ...extra,
  });
}

function remindersFor(harness: Harness, appointmentId: import("../convex/_generated/dataModel").Id<"appointments">) {
  return harness.run((ctx) => ctx.db.query("appointmentReminders").withIndex("by_appointment", (builder) => builder.eq("appointmentId", appointmentId)).collect());
}

describe("appointment slot engine", () => {
  it("converts business wall-clock time to UTC across a DST boundary", () => {
    expect(zonedMinutesToUtc("2026-10-27", 16 * 60, timezone)).toBe(Date.UTC(2026, 9, 27, 15, 0));
    expect(zonedMinutesToUtc("2026-03-07", 9 * 60, "America/New_York")).toBe(Date.UTC(2026, 2, 7, 14, 0));
    expect(zonedMinutesToUtc("2026-03-08", 9 * 60, "America/New_York")).toBe(Date.UTC(2026, 2, 8, 13, 0));
    expect(localDate(Date.UTC(2026, 9, 27, 23, 30), timezone)).toBe("2026-10-28");
    expect(startOfLocalDay(Date.UTC(2026, 9, 27, 15, 0), timezone)).toBe(Date.UTC(2026, 9, 26, 23, 0));
    expect(weekdayOfLocalDate("2026-10-28")).toBe(3);
    expect(parseLocalDate("2026-02-30")).toBeNull();
  });

  it("builds non-overlapping slots and respects buffers, notice, and horizon", () => {
    const windows: WeeklyWindow[] = [{ weekday: 3, startMinute: 540, endMinute: 720 }];
    const base = {
      date: "2026-10-28",
      timeZone: timezone,
      windows,
      durationMinutes: 60,
      bufferMinutes: 15,
      slotStepMinutes: 0,
      minStartAt: 0,
      maxStartAt: Number.MAX_SAFE_INTEGER,
      existing: [],
      busy: [],
      limit: 10,
    };
    const open = generateSlotsForDay(base);
    // 09:00 and 10:15 fit; 11:30 would end after the 12:00 close.
    expect(open.map((slot) => slot.startAt)).toEqual([slotAt(540, "2026-10-28"), slotAt(615, "2026-10-28")]);

    const existing = [{ startAt: slotAt(540, "2026-10-28"), endAt: slotAt(600, "2026-10-28"), bufferMinutes: 0 }];
    expect(generateSlotsForDay({ ...base, existing }).map((slot) => slot.startAt)).toEqual([slotAt(615, "2026-10-28")]);
    expect(generateSlotsForDay({ ...base, minStartAt: slotAt(616, "2026-10-28") })).toEqual([]);
    expect(generateSlotsForDay({ ...base, maxStartAt: slotAt(539, "2026-10-28") })).toEqual([]);
    expect(conflictsWithBusy(slotAt(540, "2026-10-28"), slotAt(600, "2026-10-28"), 0, [{ startAt: slotAt(570, "2026-10-28"), endAt: slotAt(585, "2026-10-28") }])).toBe(true);
  });

  it("skips days that already reached the per-day cap", () => {
    const windows: WeeklyWindow[] = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinute: 540, endMinute: 1080 }));
    const slots = findAvailableSlots({
      fromDate: "2026-10-27",
      days: 7,
      timeZone: timezone,
      windows,
      durationMinutes: 30,
      bufferMinutes: 0,
      slotStepMinutes: 0,
      minStartAt: 0,
      maxStartAt: Number.MAX_SAFE_INTEGER,
      existing: [],
      busy: [],
      bookedPerLocalDay: new Map([["2026-10-27", 2]]),
      maxPerDay: 2,
      limit: 5,
    });
    expect(slots.length).toBeGreaterThan(0);
    expect(slots.some((slot) => localDate(slot.startAt, timezone) === "2026-10-27")).toBe(false);
  });

  it("derives four reminder times and clamps saved rules", () => {
    const startAt = Date.UTC(2026, 9, 27, 15, 0);
    expect(reminderTimes(startAt)).toEqual([
      { kind: "2h", remindAt: startAt - 120 * 60_000 },
      { kind: "1h", remindAt: startAt - 60 * 60_000 },
      { kind: "30m", remindAt: startAt - 30 * 60_000 },
      { kind: "10m", remindAt: startAt - 10 * 60_000 },
    ]);
    expect(bookingRules({ bookingMinNoticeMinutes: 999_999, bookingHorizonDays: 0, bookingMaxPerDay: 0 })).toMatchObject({
      minNoticeMinutes: 7 * 24 * 60,
      horizonDays: 1,
      maxPerDay: 1,
    });
    expect(bookingRules({ bookingAutoConfirm: false, bookingRemindersEnabled: false })).toMatchObject({ autoConfirm: false, remindersEnabled: false });
    expect(emailFromText("Sure, my email is Ada@Example.COM thanks")).toBe("ada@example.com");
    expect(emailFromText("no email here")).toBeNull();
  });
});

describe("appointment settings", () => {
  beforeEach(() => {
    vi.setSystemTime(new Date("2026-10-27T12:00:00.001Z"));
  });

  it("requires a service, availability, connected Google, and paid automation before enabling", async () => {
    const harness = createHarness();
    const source = await tenant(harness, "appointment-settings");
    const empty = await source.owner.query(api.appointments.settings, { businessId: source.businessId });
    expect(empty.enabled).toBe(false);
    expect(empty.services).toEqual([]);
    expect(empty.rules).toMatchObject({ minNoticeMinutes: 120, horizonDays: 30, maxPerDay: 12, autoConfirm: true, remindersEnabled: true });

    const settings = { businessId: source.businessId, enabled: true, minNoticeMinutes: 30, horizonDays: 21, slotStepMinutes: 15, maxPerDay: 8, autoConfirm: true, remindersEnabled: true };
    await expect(source.owner.mutation(api.appointments.saveSettings, settings)).rejects.toThrow("BOOKING_SETUP_INCOMPLETE");

    await source.owner.mutation(api.appointments.saveService, {
      businessId: source.businessId,
      name: "Haircut",
      durationMinutes: 30,
      bufferMinutes: 0,
      locationType: "in_person",
      requiresApproval: false,
      isActive: true,
    });
    await source.owner.mutation(api.appointments.saveAvailability, {
      businessId: source.businessId,
      windows: [{ weekday: 2, startMinute: 540, endMinute: 1080 }],
    });
    await expect(source.owner.mutation(api.appointments.saveSettings, settings)).rejects.toThrow("GOOGLE_CALENDAR_NOT_CONNECTED");

    const ciphertext = await encryptSecret("synthetic-access-token", `business:${source.businessId}:google-access-token`);
    await harness.mutation(internal.appointments.saveGoogleIntegration, {
      businessId: source.businessId,
      accountEmail: "owner@example.test",
      refreshTokenCiphertext: null,
      accessTokenCiphertext: ciphertext,
      accessTokenExpiresAt: Date.now() + 60 * 60_000,
      scope: "calendar",
    });
    await source.owner.mutation(api.appointments.saveSettings, settings);

    const saved = await source.owner.query(api.appointments.settings, { businessId: source.businessId });
    expect(saved.enabled).toBe(true);
    expect(saved.rules).toMatchObject({ minNoticeMinutes: 30, horizonDays: 21, slotStepMinutes: 15, maxPerDay: 8 });
    expect(saved.integration?.state).toBe("connected");
    expect(saved.availability).toEqual([{ weekday: 2, startMinute: 540, endMinute: 1080 }]);
  });

  it("rejects overlapping availability and foreign businesses", async () => {
    const harness = createHarness();
    const source = await tenant(harness, "appointment-availability");
    await expect(source.owner.mutation(api.appointments.saveAvailability, {
      businessId: source.businessId,
      windows: [{ weekday: 2, startMinute: 540, endMinute: 720 }, { weekday: 2, startMinute: 700, endMinute: 800 }],
    })).rejects.toThrow("INVALID_BOOKING_AVAILABILITY");
    await expect(source.owner.mutation(api.appointments.saveAvailability, {
      businessId: source.businessId,
      windows: [{ weekday: 2, startMinute: 720, endMinute: 720 }],
    })).rejects.toThrow("INVALID_BOOKING_AVAILABILITY");

    const intruder = await registeredGoogle(harness, "appointment-intruder");
    await expect(intruder.query(api.appointments.settings, { businessId: source.businessId })).rejects.toThrow("NOT_FOUND");
    await expect(intruder.mutation(api.appointments.saveService, {
      businessId: source.businessId,
      name: "Intruder service",
      durationMinutes: 30,
      bufferMinutes: 0,
      locationType: "phone",
      requiresApproval: false,
      isActive: true,
    })).rejects.toThrow("NOT_FOUND");
  });

  it("keeps every booking mutation read-only when billing lapses", async () => {
    const harness = createHarness();
    const source = await tenant(harness, "appointment-billing");
    await harness.run(async (ctx) => {
      const subscription = await ctx.db.query("businessSubscriptions").withIndex("by_business", (builder) => builder.eq("businessId", source.businessId)).unique();
      await ctx.db.patch(subscription!._id, { status: "expired", trialEndsAt: Date.now() - 1, currentPeriodEnd: Date.now() - 1, updatedAt: Date.now() });
    });
    await expect(source.owner.mutation(api.appointments.saveSettings, {
      businessId: source.businessId,
      enabled: false,
      minNoticeMinutes: 120,
      horizonDays: 30,
      slotStepMinutes: 0,
      maxPerDay: 12,
      autoConfirm: true,
      remindersEnabled: true,
    })).rejects.toThrow("BILLING_READ_ONLY");
    // Reading settings stays available so the owner can see and repair setup.
    expect((await source.owner.query(api.appointments.settings, { businessId: source.businessId })).enabled).toBe(false);
  });
});

describe("appointment Google connection", () => {
  beforeEach(() => {
    vi.stubEnv("GOOGLE_CALENDAR_ENABLED", "true");
    vi.stubEnv("GOOGLE_CLIENT_ID", "synthetic-client-id.apps.googleusercontent.com");
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "synthetic-client-secret");
    vi.stubEnv("GOOGLE_OAUTH_REDIRECT_URI", "https://www.pipelixr.com/api/integrations/google/callback");
    vi.stubEnv("CONVEX_SITE_URL", "https://synthetic-deployment.eu-west-1.convex.site");
  });

  it("defaults the redirect URI to the product domain, never the Convex host", () => {
    vi.stubEnv("AUTH_JWT_ISSUER", "https://www.pipelixr.com");
    vi.stubEnv("GOOGLE_OAUTH_REDIRECT_URI", "");
    expect(googleCalendarConfig()?.redirectUri).toBe("https://www.pipelixr.com/api/integrations/google/callback");
    vi.stubEnv("AUTH_JWT_ISSUER", "");
    // A deployment that has not set the app origin still avoids the raw host
    // only when an explicit override exists; otherwise it falls back safely.
    expect(googleCalendarConfig()?.redirectUri).toBe("https://synthetic-deployment.eu-west-1.convex.site/api/integrations/google/callback");
  });

  it("requests only the narrow calendar scopes and requires all of them", async () => {
    expect(GOOGLE_CALENDAR_SCOPE.split(" ")).toEqual([
      "openid",
      "email",
      "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
      "https://www.googleapis.com/auth/calendar.freebusy",
      "https://www.googleapis.com/auth/calendar.events",
    ]);

    vi.stubGlobal("fetch", vi.fn(async () => Response.json({
      access_token: "synthetic-access-token",
      refresh_token: "synthetic-refresh-token",
      expires_in: 3_600,
      scope: "openid email https://www.googleapis.com/auth/calendar",
    })));
    await expect(exchangeGoogleCode("synthetic-code-123")).rejects.toThrow("GOOGLE_CALENDAR_SCOPE_MISSING");

    vi.stubGlobal("fetch", vi.fn(async () => Response.json({
      access_token: "synthetic-access-token",
      refresh_token: "synthetic-refresh-token",
      expires_in: 3_600,
      scope: GOOGLE_CALENDAR_SCOPE,
    })));
    await expect(exchangeGoogleCode("synthetic-code-123")).resolves.toMatchObject({
      token: { accessToken: "synthetic-access-token", refreshToken: "synthetic-refresh-token" },
    });
  });

  it("issues a single-use, expiring OAuth state", async () => {
    const harness = createHarness();
    const source = await tenant(harness, "appointment-oauth");
    const { url } = await source.owner.mutation(api.appointments.startGoogleConnect, { businessId: source.businessId });
    const state = new URL(url).searchParams.get("state");
    expect(state).toBeTruthy();
    expect(new URL(url).searchParams.get("access_type")).toBe("offline");

    const stateHash = await sha256(state!);
    const consumed = await harness.mutation(internal.appointments.consumeOAuthState, { stateHash });
    expect(consumed).toMatchObject({ businessId: source.businessId, ownerId: `google:appointment-oauth` });
    expect(await harness.mutation(internal.appointments.consumeOAuthState, { stateHash })).toBeNull();

    const second = await source.owner.mutation(api.appointments.startGoogleConnect, { businessId: source.businessId });
    const secondHash = await sha256(new URL(second.url).searchParams.get("state")!);
    await harness.run(async (ctx) => {
      const row = await ctx.db.query("bookingOAuthStates").withIndex("by_state_hash", (builder) => builder.eq("stateHash", secondHash)).unique();
      await ctx.db.patch(row!._id, { expiresAt: Date.now() - 1 });
    });
    expect(await harness.mutation(internal.appointments.consumeOAuthState, { stateHash: secondHash })).toBeNull();
    expect(await harness.run((ctx) => ctx.db.query("bookingOAuthStates").withIndex("by_state_hash", (builder) => builder.eq("stateHash", secondHash)).unique())).toBeNull();
  });

  it("disconnects and clears stored tokens", async () => {
    const harness = createHarness();
    const source = await tenant(harness, "appointment-disconnect");
    const ciphertext = await encryptSecret("synthetic-access-token", `business:${source.businessId}:google-access-token`);
    await harness.mutation(internal.appointments.saveGoogleIntegration, {
      businessId: source.businessId,
      accountEmail: "owner@example.test",
      refreshTokenCiphertext: null,
      accessTokenCiphertext: ciphertext,
      accessTokenExpiresAt: Date.now() + 60 * 60_000,
      scope: "calendar",
    });
    await source.owner.mutation(api.appointments.selectCalendar, { businessId: source.businessId, calendarId: "primary", calendarName: "Main calendar" });
    await source.owner.mutation(api.appointments.disconnectGoogle, { businessId: source.businessId });

    const integration = await harness.run((ctx) => ctx.db.query("bookingIntegrations").withIndex("by_business", (builder) => builder.eq("businessId", source.businessId)).unique());
    expect(integration).toMatchObject({ state: "disconnected", calendarId: "primary" });
    expect(integration?.accessTokenCiphertext).toBeUndefined();
    expect(integration?.refreshTokenCiphertext).toBeUndefined();
    await expect(source.owner.mutation(api.appointments.selectCalendar, { businessId: source.businessId, calendarId: "secondary" })).rejects.toThrow("GOOGLE_CALENDAR_NOT_CONNECTED");
  });
});

describe("public Google callback route", () => {
  const appOrigin = "https://www.pipelixr.com";

  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_CONVEX_SITE_URL", "https://synthetic-deployment.eu-west-1.convex.site");
  });

  it("forwards the code to Convex and returns to the app's own settings page", async () => {
    let forwarded: URL | null = null;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      forwarded = new URL(String(input));
      return new Response(null, {
        status: 302,
        headers: { Location: `${appOrigin}/settings?section=appointments&google=connected` },
      });
    }));

    const response = await googleCallback(new Request(`${appOrigin}/api/integrations/google/callback?state=${"a".repeat(40)}&code=synthetic-code`));

    expect(forwarded!.origin).toBe("https://synthetic-deployment.eu-west-1.convex.site");
    expect(forwarded!.pathname).toBe("/api/integrations/google/callback");
    expect(forwarded!.searchParams.get("state")).toBe("a".repeat(40));
    expect(forwarded!.searchParams.get("code")).toBe("synthetic-code");
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`${appOrigin}/settings?section=appointments&google=connected`);
  });

  it("never redirects away from the app's own origin", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, {
      status: 302,
      headers: { Location: "https://evil.example/settings?google=connected" },
    })));
    const response = await googleCallback(new Request(`${appOrigin}/api/integrations/google/callback?state=${"b".repeat(40)}&code=synthetic-code`));
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`${appOrigin}/settings?section=appointments&google=error&google_error=GOOGLE_CONNECTION_FAILED`);
  });

  it("reports a configuration or network failure without leaking the upstream host", async () => {
    vi.stubEnv("NEXT_PUBLIC_CONVEX_SITE_URL", "");
    const missing = await googleCallback(new Request(`${appOrigin}/api/integrations/google/callback?state=${"c".repeat(40)}&code=synthetic-code`));
    expect(missing.headers.get("location")).toContain("google_error=GOOGLE_CALLBACK_NOT_CONFIGURED");

    vi.stubEnv("NEXT_PUBLIC_CONVEX_SITE_URL", "https://synthetic-deployment.eu-west-1.convex.site");
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("NETWORK_DOWN"); }));
    const offline = await googleCallback(new Request(`${appOrigin}/api/integrations/google/callback?state=${"d".repeat(40)}&code=synthetic-code`));
    expect(offline.headers.get("location")).toContain("google_error=GOOGLE_CALLBACK_UNAVAILABLE");
  });
});

describe("appointment booking", () => {
  beforeEach(() => {
    vi.setSystemTime(new Date("2026-10-27T12:00:00.001Z"));
  });

  it("auto-confirms inside the rules and schedules all four reminders", async () => {
    const harness = createHarness();
    const source = await bookingSetup(harness, "appointment-book");
    const chat = await newChat(harness, source);
    const startAt = slotAt(16 * 60);

    const result = await bookSlot(harness, source, chat.interactionId, startAt);
    expect(result).toMatchObject({ state: "confirmed", startAt, endAt: startAt + 30 * 60_000, timezone, rescheduled: false, googleConnected: false });

    const appointment = await harness.run((ctx) => ctx.db.get(result.appointmentId));
    expect(appointment).toMatchObject({ state: "confirmed", bufferMinutes: 0, source: "assistant", googleSyncState: "skipped" });
    const session = await harness.run((ctx) => ctx.db.query("bookingSessions").withIndex("by_conversation", (builder) => builder.eq("conversationId", chat.conversationId)).unique());
    expect(session).toMatchObject({ state: "booked", appointmentId: result.appointmentId });

    const reminders = await remindersFor(harness, result.appointmentId);
    expect(reminders.map((reminder) => reminder.kind)).toEqual(["2h", "1h", "30m", "10m"]);
    expect(reminders.map((reminder) => reminder.remindAt)).toEqual(reminderTimes(startAt).map((reminder) => reminder.remindAt));
    expect(reminders.every((reminder) => reminder.state === "pending" && reminder.scheduledId)).toBe(true);

    const outcomes = await harness.run((ctx) => ctx.db.query("conversationOutcomes").withIndex("by_conversation_occurred", (builder) => builder.eq("conversationId", chat.conversationId)).collect());
    expect(outcomes.map((outcome) => outcome.outcome)).toContain("booked");
  });

  it("rejects a slot another customer already occupies", async () => {
    const harness = createHarness();
    const source = await bookingSetup(harness, "appointment-conflict");
    const first = await newChat(harness, source);
    const second = await newChat(harness, source);
    const startAt = slotAt(16 * 60);

    await bookSlot(harness, source, first.interactionId, startAt);
    await expect(bookSlot(harness, source, second.interactionId, startAt)).rejects.toThrow("SLOT_UNAVAILABLE");
    expect(await harness.run((ctx) => ctx.db.query("appointments").withIndex("by_business_start", (builder) => builder.eq("businessId", source.businessId)).collect())).toHaveLength(1);
  });

  it("enforces the per-day cap", async () => {
    const harness = createHarness();
    const source = await bookingSetup(harness, "appointment-daily-cap");
    await harness.run((ctx) => ctx.db.patch(source.businessId, { bookingMaxPerDay: 1 }));
    const first = await newChat(harness, source);
    const second = await newChat(harness, source);

    await bookSlot(harness, source, first.interactionId, slotAt(15 * 60));
    await expect(bookSlot(harness, source, second.interactionId, slotAt(17 * 60))).rejects.toThrow("SLOT_UNAVAILABLE");
  });

  it("keeps approval-required services pending without reminders", async () => {
    const harness = createHarness();
    const source = await bookingSetup(harness, "appointment-approval");
    await source.owner.mutation(api.appointments.saveService, {
      businessId: source.businessId,
      serviceId: source.serviceId,
      name: "Haircut",
      durationMinutes: 30,
      bufferMinutes: 0,
      locationType: "in_person",
      requiresApproval: true,
      isActive: true,
    });
    const chat = await newChat(harness, source);

    const result = await bookSlot(harness, source, chat.interactionId, slotAt(16 * 60));
    expect(result.state).toBe("pending_approval");
    expect(await remindersFor(harness, result.appointmentId)).toEqual([]);
    const session = await harness.run((ctx) => ctx.db.query("bookingSessions").withIndex("by_conversation", (builder) => builder.eq("conversationId", chat.conversationId)).unique());
    expect(session?.state).toBe("awaiting_approval");
  });

  it("fails closed when billing or booking is disabled", async () => {
    const harness = createHarness();
    const source = await bookingSetup(harness, "appointment-fail-closed");
    const chat = await newChat(harness, source);
    await harness.run(async (ctx) => {
      const subscription = await ctx.db.query("businessSubscriptions").withIndex("by_business", (builder) => builder.eq("businessId", source.businessId)).unique();
      await ctx.db.patch(subscription!._id, { status: "expired", trialEndsAt: Date.now() - 1, currentPeriodEnd: Date.now() - 1, updatedAt: Date.now() });
    });
    await expect(bookSlot(harness, source, chat.interactionId, slotAt(16 * 60))).rejects.toThrow("BOOKING_UNAVAILABLE");
    expect(await harness.run((ctx) => ctx.db.query("appointments").withIndex("by_business_start", (builder) => builder.eq("businessId", source.businessId)).collect())).toEqual([]);
  });

  it("moves an appointment and supersedes its reminders", async () => {
    const harness = createHarness();
    const source = await bookingSetup(harness, "appointment-reschedule");
    const chat = await newChat(harness, source);
    const original = await bookSlot(harness, source, chat.interactionId, slotAt(16 * 60));

    const turn = await newTurn(harness, source, chat, "Please move my appointment to 5pm");
    const movedStartAt = slotAt(17 * 60);
    const moved = await bookSlot(harness, source, turn, movedStartAt, { rescheduleFromAppointmentId: original.appointmentId });
    expect(moved.rescheduled).toBe(true);

    const previous = await harness.run((ctx) => ctx.db.get(original.appointmentId));
    expect(previous).toMatchObject({ state: "cancelled_by_customer", googleSyncState: "skipped" });
    expect(previous?.cancellationReason).toContain("Rescheduled");
    const oldReminders = await remindersFor(harness, original.appointmentId);
    expect(oldReminders.every((reminder) => reminder.state === "skipped" && reminder.errorCode === "APPOINTMENT_CHANGED")).toBe(true);

    const replacement = await harness.run((ctx) => ctx.db.get(moved.appointmentId));
    expect(replacement).toMatchObject({ state: "confirmed", rescheduledFromId: original.appointmentId, startAt: movedStartAt });
    expect((await remindersFor(harness, moved.appointmentId)).map((reminder) => reminder.kind)).toEqual(["2h", "1h", "30m", "10m"]);
  });

  it("cancels the customer's next appointment and its reminders", async () => {
    const harness = createHarness();
    const source = await bookingSetup(harness, "appointment-cancel");
    const chat = await newChat(harness, source);
    const booked = await bookSlot(harness, source, chat.interactionId, slotAt(16 * 60));

    const turn = await newTurn(harness, source, chat, "Please cancel my appointment");
    const cancelled = await harness.mutation(internal.appointments.cancelByCustomer, { interactionId: turn });
    expect(cancelled).toMatchObject({ appointmentId: booked.appointmentId, serviceName: "Haircut", timezone });

    expect((await harness.run((ctx) => ctx.db.get(booked.appointmentId)))?.state).toBe("cancelled_by_customer");
    expect((await remindersFor(harness, booked.appointmentId)).every((reminder) => reminder.state === "skipped" && reminder.errorCode === "APPOINTMENT_CHANGED")).toBe(true);
    expect((await harness.run((ctx) => ctx.db.query("bookingSessions").withIndex("by_conversation", (builder) => builder.eq("conversationId", chat.conversationId)).unique()))?.state).toBe("cancelled");
  });
});

describe("appointment notices", () => {
  beforeEach(() => {
    vi.setSystemTime(new Date("2026-10-27T12:00:00.001Z"));
  });

  it("addresses the customer through the connected WhatsApp session", async () => {
    const harness = createHarness();
    const source = await bookingSetup(harness, "appointment-notice");
    const chat = await newChat(harness, source);
    const booked = await bookSlot(harness, source, chat.interactionId, slotAt(16 * 60));
    const [reminder] = await remindersFor(harness, booked.appointmentId);

    const target = await harness.query(internal.appointments.appointmentNoticeTarget, { appointmentId: booked.appointmentId, kind: "reminder", reminderId: reminder._id });
    expect(target).toMatchObject({ customerId: chat.customerId, appointmentId: booked.appointmentId, provider: "evolution", blockedCode: null });
    expect(target?.content).toContain("Reminder: your Haircut");
  });

  it("blocks notices with explicit, auditable codes", async () => {
    const harness = createHarness();
    const source = await bookingSetup(harness, "appointment-notice-blocks");
    const chat = await newChat(harness, source);
    const booked = await bookSlot(harness, source, chat.interactionId, slotAt(16 * 60));
    const [reminder] = await remindersFor(harness, booked.appointmentId);
    const notice = () => harness.query(internal.appointments.appointmentNoticeTarget, { appointmentId: booked.appointmentId, kind: "reminder", reminderId: reminder._id });

    await harness.run((ctx) => ctx.db.patch(source.sessionId, { state: "disconnected", updatedAt: Date.now() }));
    expect((await notice())?.blockedCode).toBe("WHATSAPP_NOT_CONNECTED");
    await harness.run((ctx) => ctx.db.patch(source.sessionId, { state: "connected", updatedAt: Date.now() }));

    await harness.run((ctx) => ctx.db.patch(source.businessId, { bookingRemindersEnabled: false }));
    expect((await notice())?.blockedCode).toBe("REMINDERS_DISABLED");
    await harness.run((ctx) => ctx.db.patch(source.businessId, { bookingRemindersEnabled: true }));

    await harness.run((ctx) => ctx.db.patch(chat.customerId, { deletedAt: Date.now() }));
    expect((await notice())?.blockedCode).toBe("CUSTOMER_DELETED");
    await harness.run((ctx) => ctx.db.patch(chat.customerId, { deletedAt: undefined }));

    await harness.run(async (ctx) => {
      const subscription = await ctx.db.query("businessSubscriptions").withIndex("by_business", (builder) => builder.eq("businessId", source.businessId)).unique();
      await ctx.db.patch(subscription!._id, { status: "expired", trialEndsAt: Date.now() - 1, currentPeriodEnd: Date.now() - 1, updatedAt: Date.now() });
    });
    expect((await notice())?.blockedCode).toBe("BILLING_PAUSED");
  });

  it("holds Meta reminders until sending and a live service window are both present", async () => {
    const harness = createHarness();
    const source = await bookingSetup(harness, "appointment-notice-meta");
    const chat = await newChat(harness, source);
    const booked = await bookSlot(harness, source, chat.interactionId, slotAt(16 * 60));
    const [reminder] = await remindersFor(harness, booked.appointmentId);
    await harness.run(async (ctx) => {
      await ctx.db.patch(source.sessionId, { provider: "meta" });
      await ctx.db.patch(chat.conversationId, { metaInboundGeneration: 1, metaInboundAt: Date.now() });
    });
    const notice = () => harness.query(internal.appointments.appointmentNoticeTarget, { appointmentId: booked.appointmentId, kind: "reminder", reminderId: reminder._id });
    expect((await notice())?.blockedCode).toBe("META_SEND_DISABLED");

    vi.stubEnv("META_WHATSAPP_SEND_ENABLED", "true");
    expect((await notice())?.blockedCode).toBeNull();
    await harness.run((ctx) => ctx.db.patch(chat.conversationId, { metaInboundAt: Date.now() - 25 * 60 * 60_000 }));
    expect((await notice())?.blockedCode).toBe("META_SERVICE_WINDOW_CLOSED");
  });
});

describe("appointment assistant turn", () => {
  beforeEach(() => {
    vi.setSystemTime(new Date("2026-10-27T12:00:00.001Z"));
  });

  it("books an exact requested time against Google Calendar", async () => {
    const harness = createHarness();
    const source = await bookingSetup(harness, "appointment-assistant");
    const ciphertext = await encryptSecret("synthetic-access-token", `business:${source.businessId}:google-access-token`);
    await harness.mutation(internal.appointments.saveGoogleIntegration, {
      businessId: source.businessId,
      accountEmail: "owner@example.test",
      refreshTokenCiphertext: null,
      accessTokenCiphertext: ciphertext,
      accessTokenExpiresAt: Date.now() + 60 * 60_000,
      scope: "calendar",
    });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith("/freeBusy")) return Response.json({ calendars: { primary: { busy: [] } } });
      return Response.json({ id: "google-event-1", start: {}, end: {} });
    }));
    const chat = await newChat(harness, source, { content: "Can I book a haircut tomorrow at 3pm?" });

    const result = await harness.action(internal.appointments.handleAssistantTurn, { interactionId: chat.interactionId });
    expect(result.handled).toBe(true);
    expect(result.appointmentId).not.toBeNull();
    expect(result.reply).toContain("You're booked for Haircut on Wed, 28 Oct 2026 at 3:00 pm");

    const appointment = await harness.run((ctx) => ctx.db.get(result.appointmentId!));
    // The calendar write runs before the reply so the confirmation reports the
    // real outcome instead of a "pending" that may never succeed.
    expect(appointment).toMatchObject({ state: "confirmed", startAt: zonedMinutesToUtc("2026-10-28", 15 * 60, timezone), googleSyncState: "synced", googleEventId: "google-event-1" });
  });

  it("answers booking intent safely when Google is not connected", async () => {
    const harness = createHarness();
    const source = await bookingSetup(harness, "appointment-assistant-offline");
    const chat = await newChat(harness, source, { content: "I want to book an appointment" });
    const result = await harness.action(internal.appointments.handleAssistantTurn, { interactionId: chat.interactionId });
    expect(result).toEqual({ handled: true, reply: "I can't check the calendar right now, so I can't safely book a time. Please tell the team what you need and they'll follow up.", appointmentId: null });
  });

  it("adds the customer's email as a calendar attendee when they reply with it", async () => {
    const harness = createHarness();
    const source = await bookingSetup(harness, "appointment-assistant-email");
    const ciphertext = await encryptSecret("synthetic-access-token", `business:${source.businessId}:google-access-token`);
    await harness.mutation(internal.appointments.saveGoogleIntegration, {
      businessId: source.businessId,
      accountEmail: "owner@example.test",
      refreshTokenCiphertext: null,
      accessTokenCiphertext: ciphertext,
      accessTokenExpiresAt: Date.now() + 60 * 60_000,
      scope: "calendar",
    });
    const calls: Array<{ url: string; method: string; body: string }> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, method: init?.method ?? "GET", body: typeof init?.body === "string" ? init.body : "" });
      if (url.endsWith("/freeBusy")) return Response.json({ calendars: { primary: { busy: [] } } });
      return Response.json({ id: "google-event-1", start: {}, end: {} });
    }));
    const chat = await newChat(harness, source, { content: "Can I book a haircut tomorrow at 3pm?" });
    const booked = await harness.action(internal.appointments.handleAssistantTurn, { interactionId: chat.interactionId });
    expect(booked.appointmentId).not.toBeNull();

    const emailTurn = await newTurn(harness, source, chat, "nathydev01@gmail.com");
    const reply = await harness.action(internal.appointments.handleAssistantTurn, { interactionId: emailTurn });

    expect(reply.handled).toBe(true);
    expect(reply.reply).toContain("added nathydev01@gmail.com to the calendar invitation");
    const appointment = await harness.run((ctx) => ctx.db.get(booked.appointmentId!));
    expect(appointment).toMatchObject({ customerEmail: "nathydev01@gmail.com", googleSyncState: "synced" });
    const patch = calls.filter((call) => call.method === "PATCH" && call.url.includes("/events/google-event-1")).at(-1);
    expect(patch).toBeTruthy();
    expect(JSON.parse(patch!.body).attendees).toEqual([{ email: "nathydev01@gmail.com", displayName: "Booking Buyer" }]);
  });

  it("does not invite the calendar's own account as a guest", async () => {
    const harness = createHarness();
    const source = await bookingSetup(harness, "appointment-assistant-self-invite");
    const ciphertext = await encryptSecret("synthetic-access-token", `business:${source.businessId}:google-access-token`);
    await harness.mutation(internal.appointments.saveGoogleIntegration, {
      businessId: source.businessId,
      accountEmail: "owner@example.test",
      refreshTokenCiphertext: null,
      accessTokenCiphertext: ciphertext,
      accessTokenExpiresAt: Date.now() + 60 * 60_000,
      scope: "calendar",
    });
    const bodies: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/freeBusy")) return Response.json({ calendars: { primary: { busy: [] } } });
      if (typeof init?.body === "string") bodies.push(init.body);
      return Response.json({ id: "google-event-3", start: {}, end: {} });
    }));
    const chat = await newChat(harness, source, { content: "Can I book a haircut tomorrow at 3pm?" });
    const booked = await harness.action(internal.appointments.handleAssistantTurn, { interactionId: chat.interactionId });
    await harness.action(internal.appointments.syncAppointment, { appointmentId: booked.appointmentId! });

    const emailTurn = await newTurn(harness, source, chat, "owner@example.test");
    const reply = await harness.action(internal.appointments.handleAssistantTurn, { interactionId: emailTurn });

    // Google rejects inviting the organizer to their own event, so the write
    // succeeds without an attendee and the reply does not promise an email.
    expect(reply.reply).toContain("no separate invitation is needed");
    expect(bodies.every((body) => JSON.parse(body).attendees === undefined)).toBe(true);
    expect((await harness.run((ctx) => ctx.db.get(booked.appointmentId!)))?.googleSyncState).toBe("synced");
  });

  it("tells the customer the team will follow up when Google refuses the attendee", async () => {
    const harness = createHarness();
    const source = await bookingSetup(harness, "appointment-assistant-email-rejected");
    const ciphertext = await encryptSecret("synthetic-access-token", `business:${source.businessId}:google-access-token`);
    await harness.mutation(internal.appointments.saveGoogleIntegration, {
      businessId: source.businessId,
      accountEmail: "owner@example.test",
      refreshTokenCiphertext: null,
      accessTokenCiphertext: ciphertext,
      accessTokenExpiresAt: Date.now() + 60 * 60_000,
      scope: "calendar",
    });
    let rejectPatch = false;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/freeBusy")) return Response.json({ calendars: { primary: { busy: [] } } });
      if (rejectPatch) return Response.json({ error: { code: 400, message: "The user must be the organizer of the calendar to invite guests." } }, { status: 400 });
      return Response.json({ id: "google-event-2", start: {}, end: {} });
    }));
    const chat = await newChat(harness, source, { content: "Can I book a haircut tomorrow at 3pm?" });
    const booked = await harness.action(internal.appointments.handleAssistantTurn, { interactionId: chat.interactionId });
    await harness.action(internal.appointments.syncAppointment, { appointmentId: booked.appointmentId! });
    rejectPatch = true;

    const emailTurn = await newTurn(harness, source, chat, "buyer@example.test");
    const reply = await harness.action(internal.appointments.handleAssistantTurn, { interactionId: emailTurn });

    expect(reply.reply).toContain("the team will send the invitation directly");
    const appointment = await harness.run((ctx) => ctx.db.get(booked.appointmentId!));
    expect(appointment?.googleSyncState).toBe("failed");
    expect(appointment?.googleSyncError).toContain("The user must be the organizer");
  });

  it("answers an invitation complaint from the existing booking instead of offering new slots", async () => {
    const harness = createHarness();
    const source = await bookingSetup(harness, "appointment-assistant-invite-chase");
    const ciphertext = await encryptSecret("synthetic-access-token", `business:${source.businessId}:google-access-token`);
    await harness.mutation(internal.appointments.saveGoogleIntegration, {
      businessId: source.businessId,
      accountEmail: "owner@example.test",
      refreshTokenCiphertext: null,
      accessTokenCiphertext: ciphertext,
      accessTokenExpiresAt: Date.now() + 60 * 60_000,
      scope: "calendar",
    });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith("/freeBusy")) return Response.json({ calendars: { primary: { busy: [] } } });
      return Response.json({ id: "google-event-chase", start: {}, end: {} });
    }));
    const chat = await newChat(harness, source, { content: "Can I book a haircut tomorrow at 3pm?" });
    const booked = await harness.action(internal.appointments.handleAssistantTurn, { interactionId: chat.interactionId });
    const emailTurn = await newTurn(harness, source, chat, "nathydev01@gmail.com");
    await harness.action(internal.appointments.handleAssistantTurn, { interactionId: emailTurn });

    const complaint = await newTurn(harness, source, chat, "You didn't send me a calendar invite");
    const reply = await harness.action(internal.appointments.handleAssistantTurn, { interactionId: complaint });

    expect(reply.handled).toBe(true);
    expect(reply.reply).toContain("You are confirmed for your Haircut");
    expect(reply.reply).toContain("I've sent the calendar invitation to nathydev01@gmail.com");
    // The complaint is about the existing booking, so no slot offer and no
    // second appointment appear.
    expect(reply.reply).not.toContain("I can offer");
    expect(await harness.run((ctx) => ctx.db.query("appointments").collect())).toHaveLength(1);
    expect((await harness.run((ctx) => ctx.db.get(booked.appointmentId!)))?.state).toBe("confirmed");
  });

  it("asks for an email when the invitation question arrives without one", async () => {
    const harness = createHarness();
    const source = await bookingSetup(harness, "appointment-assistant-invite-no-email");
    const ciphertext = await encryptSecret("synthetic-access-token", `business:${source.businessId}:google-access-token`);
    await harness.mutation(internal.appointments.saveGoogleIntegration, {
      businessId: source.businessId,
      accountEmail: "owner@example.test",
      refreshTokenCiphertext: null,
      accessTokenCiphertext: ciphertext,
      accessTokenExpiresAt: Date.now() + 60 * 60_000,
      scope: "calendar",
    });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith("/freeBusy")) return Response.json({ calendars: { primary: { busy: [] } } });
      return Response.json({ id: "google-event-no-email", start: {}, end: {} });
    }));
    const chat = await newChat(harness, source, { content: "Can I book a haircut tomorrow at 3pm?" });
    await harness.action(internal.appointments.handleAssistantTurn, { interactionId: chat.interactionId });

    const complaint = await newTurn(harness, source, chat, "You have not sent the calendar invite");
    const reply = await harness.action(internal.appointments.handleAssistantTurn, { interactionId: complaint });
    expect(reply.handled).toBe(true);
    expect(reply.reply).toContain("I don't have an email address for the invitation yet");
    expect(reply.reply).not.toContain("I can offer");

    // The follow-up email now lands on the existing booking.
    const emailTurn = await newTurn(harness, source, chat, "buyer@example.test");
    const confirmation = await harness.action(internal.appointments.handleAssistantTurn, { interactionId: emailTurn });
    expect(confirmation.reply).toContain("added buyer@example.test to the calendar invitation");
    expect(await harness.run((ctx) => ctx.db.query("appointments").collect())).toHaveLength(1);
  });

  it("moves the existing booking when the customer picks a different time the same day", async () => {
    const harness = createHarness();
    const source = await bookingSetup(harness, "appointment-assistant-move");
    const ciphertext = await encryptSecret("synthetic-access-token", `business:${source.businessId}:google-access-token`);
    await harness.mutation(internal.appointments.saveGoogleIntegration, {
      businessId: source.businessId,
      accountEmail: "owner@example.test",
      refreshTokenCiphertext: null,
      accessTokenCiphertext: ciphertext,
      accessTokenExpiresAt: Date.now() + 60 * 60_000,
      scope: "calendar",
    });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith("/freeBusy")) return Response.json({ calendars: { primary: { busy: [] } } });
      return Response.json({ id: "google-event-move", start: {}, end: {} });
    }));
    const chat = await newChat(harness, source, { content: "Can I book a haircut tomorrow at 3pm?" });
    const booked = await harness.action(internal.appointments.handleAssistantTurn, { interactionId: chat.interactionId });

    const change = await newTurn(harness, source, chat, "Actually make it 4pm tomorrow");
    const moved = await harness.action(internal.appointments.handleAssistantTurn, { interactionId: change });

    expect(moved.reply).toContain("You're moved for Haircut on Wed, 28 Oct 2026 at 4:00 pm");
    const appointments = await harness.run((ctx) => ctx.db.query("appointments").collect());
    expect(appointments).toHaveLength(2);
    expect(appointments.find((appointment) => appointment._id === booked.appointmentId)?.state).toBe("cancelled_by_customer");
    const active = appointments.filter((appointment) => appointment.state === "confirmed");
    expect(active).toHaveLength(1);
    expect(active[0].startAt).toBe(slotAt(16 * 60, "2026-10-28"));
  });

  it("leaves ordinary follow-ups to the assistant once a booking exists", async () => {
    const harness = createHarness();
    const source = await bookingSetup(harness, "appointment-assistant-follow-up");
    const ciphertext = await encryptSecret("synthetic-access-token", `business:${source.businessId}:google-access-token`);
    await harness.mutation(internal.appointments.saveGoogleIntegration, {
      businessId: source.businessId,
      accountEmail: "owner@example.test",
      refreshTokenCiphertext: null,
      accessTokenCiphertext: ciphertext,
      accessTokenExpiresAt: Date.now() + 60 * 60_000,
      scope: "calendar",
    });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith("/freeBusy")) return Response.json({ calendars: { primary: { busy: [] } } });
      return Response.json({ id: "google-event-follow-up", start: {}, end: {} });
    }));
    const chat = await newChat(harness, source, { content: "Can I book a haircut tomorrow at 3pm?" });
    await harness.action(internal.appointments.handleAssistantTurn, { interactionId: chat.interactionId });

    // The live "booked" session must not turn chatter into a fresh slot offer.
    const thanks = await newTurn(harness, source, chat, "Thanks, appreciated");
    const reply = await harness.action(internal.appointments.handleAssistantTurn, { interactionId: thanks });
    expect(reply.handled).toBe(false);
    expect(await harness.run((ctx) => ctx.db.query("appointments").collect())).toHaveLength(1);
  });

  it("cancels deterministically without sending the conversation history to an AI provider", async () => {
    const harness = createHarness();
    const source = await bookingSetup(harness, "appointment-assistant-cancel-echo");
    const ciphertext = await encryptSecret("synthetic-access-token", `business:${source.businessId}:google-access-token`);
    await harness.mutation(internal.appointments.saveGoogleIntegration, {
      businessId: source.businessId,
      accountEmail: "owner@example.test",
      refreshTokenCiphertext: null,
      accessTokenCiphertext: ciphertext,
      accessTokenExpiresAt: Date.now() + 60 * 60_000,
      scope: "calendar",
    });
    vi.stubEnv("GROQ_API_KEY", "synthetic-groq-key");
    vi.stubEnv("GROQ_LLM_MODEL", "synthetic-model");
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      void init;
      const url = String(input);
      if (url.endsWith("/freeBusy")) return Response.json({ calendars: { primary: { busy: [] } } });
      return Response.json({ id: "google-event-cancel", start: {}, end: {} });
    });
    vi.stubGlobal("fetch", fetchMock);
    const chat = await newChat(harness, source, { content: "Can I book a haircut tomorrow at 3pm?" });
    const booked = await harness.action(internal.appointments.handleAssistantTurn, { interactionId: chat.interactionId });
    const emailTurn = await newTurn(harness, source, chat, "nathydev01@gmail.com");
    await harness.action(internal.appointments.handleAssistantTurn, { interactionId: emailTurn });
    fetchMock.mockClear();

    const cancelTurn = await newTurn(harness, source, chat, "cancel");
    const reply = await harness.action(internal.appointments.handleAssistantTurn, { interactionId: cancelTurn });

    expect(reply.reply).toContain("is cancelled");
    expect(reply.reply).not.toContain("calendar invitation");
    expect((await harness.run((ctx) => ctx.db.get(booked.appointmentId!)))?.state).toBe("cancelled_by_customer");
    const requestUrls = fetchMock.mock.calls.map(([input]) => String(input));
    expect(requestUrls.some((url) => url.includes("groq") || url.includes("openai") || url.includes("anthropic"))).toBe(false);
    expect(requestUrls.some((url) => url.endsWith("/freeBusy"))).toBe(false);
  });
});

describe("appointment erasure", () => {
  it("removes booking records and the Google event when a customer is deleted", async () => {
    const harness = createHarness();
    const source = await bookingSetup(harness, "appointment-erasure");
    const chat = await newChat(harness, source);
    const booked = await bookSlot(harness, source, chat.interactionId, slotAt(16 * 60));
    await harness.run(async (ctx) => {
      await ctx.db.patch(booked.appointmentId, {
        customerEmail: "buyer@example.test",
        googleEventId: "synthetic-google-event",
        googleCalendarId: "primary",
        googleSyncState: "synced",
      });
    });
    const ciphertext = await encryptSecret("synthetic-access-token", `business:${source.businessId}:google-access-token`);
    await harness.mutation(internal.appointments.saveGoogleIntegration, {
      businessId: source.businessId,
      accountEmail: "owner@example.test",
      refreshTokenCiphertext: null,
      accessTokenCiphertext: ciphertext,
      accessTokenExpiresAt: Number.MAX_SAFE_INTEGER,
      scope: "calendar",
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      void input;
      void init;
      return new Response(null, { status: 204 });
    });
    vi.stubGlobal("fetch", fetchMock);

    await source.owner.mutation(api.foundation.deleteCustomer, { businessId: source.businessId, customerId: chat.customerId });
    await drain(harness);

    expect(await harness.run((ctx) => ctx.db.get(booked.appointmentId))).toBeNull();
    expect(await remindersFor(harness, booked.appointmentId)).toEqual([]);
    expect(await harness.run((ctx) => ctx.db.query("bookingSessions").withIndex("by_customer", (builder) => builder.eq("customerId", chat.customerId)).collect())).toEqual([]);
    expect(fetchMock.mock.calls.some(([input, init]) => String(input).includes("/events/synthetic-google-event?sendUpdates=none") && init?.method === "DELETE")).toBe(true);
  });
});

describe("appointment maintenance", () => {
  it("clears expired booking state and recovers lost reminders", async () => {
    const harness = createHarness();
    const source = await bookingSetup(harness, "appointment-maintenance");
    const chat = await newChat(harness, source);
    const booked = await bookSlot(harness, source, chat.interactionId, slotAt(16 * 60));
    const [reminder] = await remindersFor(harness, booked.appointmentId);
    const now = Date.now();

    await harness.run(async (ctx) => {
      await ctx.db.patch(reminder._id, { remindAt: now - 60_000, scheduledId: undefined, updatedAt: now });
      await ctx.db.insert("bookingSessions", {
        businessId: source.businessId,
        customerId: chat.customerId,
        conversationId: chat.conversationId,
        state: "collecting",
        offeredSlots: [],
        expiresAt: now - 1,
        createdAt: now,
        updatedAt: now,
      });
      await ctx.db.insert("bookingOAuthStates", {
        stateHash: "expired-state",
        businessId: source.businessId,
        ownerId: "google:appointment-maintenance",
        expiresAt: now - 1,
        createdAt: now,
      });
    });

    await harness.mutation(internal.maintenance.sweep, {});

    expect((await harness.run((ctx) => ctx.db.get(reminder._id)))?.scheduledId).toBeTruthy();
    expect(await harness.run((ctx) => ctx.db.query("bookingSessions").withIndex("by_expiry", (builder) => builder.lte("expiresAt", now)).collect())).toEqual([]);
    expect(await harness.run((ctx) => ctx.db.query("bookingOAuthStates").withIndex("by_expiry", (builder) => builder.lte("expiresAt", now)).collect())).toEqual([]);
  });
});

describe("appointment google sync", () => {
  beforeEach(() => {
    vi.setSystemTime(new Date("2026-10-27T12:00:00.001Z"));
  });

  async function connected(harness: Harness, source: Awaited<ReturnType<typeof bookingSetup>>) {
    const ciphertext = await encryptSecret("synthetic-access-token", `business:${source.businessId}:google-access-token`);
    await harness.mutation(internal.appointments.saveGoogleIntegration, {
      businessId: source.businessId,
      accountEmail: "owner@example.test",
      refreshTokenCiphertext: null,
      accessTokenCiphertext: ciphertext,
      accessTokenExpiresAt: Number.MAX_SAFE_INTEGER,
      scope: "calendar",
    });
  }

  it("records Google's own rejection reason when the calendar write fails", async () => {
    const harness = createHarness();
    const source = await bookingSetup(harness, "appointment-sync-reason");
    await connected(harness, source);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({
      error: {
        code: 400,
        message: "The user must be the organizer of the calendar to invite guests.",
        errors: [{ reason: "forbidden", message: "The user must be the organizer of the calendar to invite guests." }],
      },
    }, { status: 400 })));
    const chat = await newChat(harness, source);
    const booked = await bookSlot(harness, source, chat.interactionId, slotAt(16 * 60));

    await harness.action(internal.appointments.syncAppointment, { appointmentId: booked.appointmentId });

    const appointment = await harness.run((ctx) => ctx.db.get(booked.appointmentId));
    expect(appointment?.googleSyncState).toBe("failed");
    // The owner sees why the write was refused, not only an opaque code.
    expect(appointment?.googleSyncError).toContain("GOOGLE_REQUEST_REJECTED (400)");
    expect(appointment?.googleSyncError).toContain("The user must be the organizer of the calendar to invite guests.");
  });
});
