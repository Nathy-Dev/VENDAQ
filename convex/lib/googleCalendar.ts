/**
 * Minimal Google Calendar client. The app deliberately uses fetch rather than
 * a vendor SDK so every request, timeout, and failure code is visible here.
 *
 * Tokens never leave this module in plaintext logs. Callers persist encrypted
 * refresh/access tokens and pass a short-lived access token for API calls.
 */

const AUTHORIZATION_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const USERINFO_ENDPOINT = "https://openidconnect.googleapis.com/v1/userinfo";
const CALENDAR_API = "https://www.googleapis.com/calendar/v3";
// Least privilege: the integration lists writable calendars, asks for busy
// intervals only, and creates or updates its own appointment events. It never
// requests the broad Calendar scope, so event titles, guests, and descriptions
// on the owner's existing events are not exposed by the grant itself.
const CALENDAR_SCOPES = [
  "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
  "https://www.googleapis.com/auth/calendar.freebusy",
  "https://www.googleapis.com/auth/calendar.events",
] as const;
const SCOPES = ["openid", "email", ...CALENDAR_SCOPES] as const;

export const GOOGLE_CALENDAR_SCOPE = SCOPES.join(" ");

export class GoogleCalendarError extends Error {
  constructor(readonly code: string, readonly rejected = true, readonly status?: number, readonly detail = "") {
    super(code);
  }
}

export type GoogleConfig = { clientId: string; clientSecret: string; redirectUri: string };

export type GoogleTokenResult = {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number;
  scope: string;
};

export type GoogleEventInput = {
  summary: string;
  description: string;
  startAt: number;
  endAt: number;
  timeZone: string;
  calendarId: string;
  location?: string | null;
  customerEmail?: string | null;
  customerName?: string | null;
  appointmentId: string;
  businessName: string;
};

export type GoogleCalendarEvent = {
  id: string;
  htmlLink: string | null;
  startAt: number | null;
  endAt: number | null;
};

export type BusyInterval = { startAt: number; endAt: number };

export function googleCalendarConfig(): GoogleConfig | null {
  if (process.env.GOOGLE_CALENDAR_ENABLED !== "true") return null;
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim() ?? "";
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim() ?? "";
  const configuredRedirect = process.env.GOOGLE_OAUTH_REDIRECT_URI?.trim();
  // Google shows the redirect host on the consent screen, so default to the
  // app's own canonical origin. The Next.js route at this path proxies the
  // code to the Convex HTTP route. The raw Convex host is only a last resort.
  const appOrigin = process.env.AUTH_JWT_ISSUER?.trim();
  const siteUrl = process.env.CONVEX_SITE_URL?.trim();
  const redirectUri = configuredRedirect
    || (appOrigin ? `${appOrigin.replace(/\/$/, "")}/api/integrations/google/callback` : "")
    || (siteUrl ? `${siteUrl.replace(/\/$/, "")}/api/integrations/google/callback` : "");
  if (!clientId || clientId.length > 256 || !clientSecret || clientSecret.length > 256 || !redirectUri) return null;
  let redirect: URL;
  try { redirect = new URL(redirectUri); }
  catch { return null; }
  if (redirect.protocol !== "https:" && !(redirect.protocol === "http:" && ["localhost", "127.0.0.1"].includes(redirect.hostname))) return null;
  if (redirect.username || redirect.password || redirect.search || redirect.hash) return null;
  return { clientId, clientSecret, redirectUri: redirect.toString() };
}

export function googleCalendarAvailable(): boolean {
  return googleCalendarConfig() !== null;
}

export function googleAuthorizationUrl(state: string): string {
  const config = googleCalendarConfig();
  if (!config) throw new GoogleCalendarError("GOOGLE_CALENDAR_NOT_CONFIGURED");
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(state)) throw new GoogleCalendarError("INVALID_OAUTH_STATE");
  const url = new URL(AUTHORIZATION_ENDPOINT);
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", config.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", GOOGLE_CALENDAR_SCOPE);
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("include_granted_scopes", "true");
  url.searchParams.set("state", state);
  return url.toString();
}

function validateToken(token: unknown, label: string): string {
  if (typeof token !== "string" || token.length < 8 || token.length > 4_096) throw new GoogleCalendarError(`GOOGLE_INVALID_${label}`);
  return token;
}

function expiryFromSeconds(value: unknown): number {
  const seconds = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) return Date.now() + 3_600_000;
  return Date.now() + Math.min(86_400, Math.max(60, Math.floor(seconds))) * 1_000;
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  const type = response.headers.get("content-type")?.toLowerCase() ?? "";
  if (!type.includes("application/json")) return {};
  try {
    const parsed = await response.json() as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

/**
 * Google's error bodies carry the actionable sentence in `error.message` (and
 * a coarse `errors[].reason`). Keeping it lets the owner see why a write was
 * rejected instead of an opaque code. Values are control-character stripped
 * and bounded before they reach logs or the database.
 */
function providerDetail(body: Record<string, unknown>): string {
  const error = body.error;
  let detail = "";
  if (typeof error === "string") detail = error;
  else if (error && typeof error === "object") {
    const record = error as Record<string, unknown>;
    const message = typeof record.message === "string" ? record.message : "";
    const errors = Array.isArray(record.errors) ? record.errors : [];
    const reason = errors.flatMap((value) => value && typeof value === "object" && typeof (value as Record<string, unknown>).reason === "string"
      ? [String((value as Record<string, unknown>).reason)]
      : [])[0] ?? "";
    detail = reason && !message.toLowerCase().includes(reason.toLowerCase()) ? `${reason}: ${message}` : message;
  }
  return detail.replace(/[\u0000-\u001F\u007F]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 160);
}

function providerError(status: number, body: Record<string, unknown>): GoogleCalendarError {
  const detail = providerDetail(body);
  const error = body.error;
  const reason = typeof error === "string"
    ? error
    : error && typeof error === "object" && typeof (error as Record<string, unknown>).message === "string"
      ? String((error as Record<string, unknown>).message).slice(0, 80)
      : "";
  if (status === 401 || /invalid_grant|invalid_token|unauthorized/i.test(reason)) return new GoogleCalendarError("GOOGLE_AUTH_EXPIRED", true, status, detail);
  if (status === 403) return new GoogleCalendarError(/quota|rate/i.test(reason) ? "GOOGLE_RATE_LIMITED" : "GOOGLE_FORBIDDEN", true, status, detail);
  if (status === 404 || status === 410) return new GoogleCalendarError("GOOGLE_EVENT_GONE", true, status, detail);
  if (status === 429) return new GoogleCalendarError("GOOGLE_RATE_LIMITED", false, status, detail);
  if (status >= 500 || status === 408) return new GoogleCalendarError("GOOGLE_UNAVAILABLE", false, status, detail);
  return new GoogleCalendarError("GOOGLE_REQUEST_REJECTED", true, status, detail);
}

async function tokenRequest(params: Record<string, string>): Promise<Record<string, unknown>> {
  const config = googleCalendarConfig();
  if (!config) throw new GoogleCalendarError("GOOGLE_CALENDAR_NOT_CONFIGURED");
  let response: Response;
  try {
    response = await fetch(TOKEN_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ ...params, client_id: config.clientId, client_secret: config.clientSecret }).toString(),
      redirect: "error",
      signal: AbortSignal.timeout(12_000),
    });
  } catch {
    throw new GoogleCalendarError("GOOGLE_UNAVAILABLE", false);
  }
  const body = await readJson(response);
  if (!response.ok) throw providerError(response.status, body);
  return body;
}

export async function exchangeGoogleCode(code: string): Promise<{ token: GoogleTokenResult; accountEmail: string | null }> {
  const config = googleCalendarConfig();
  if (!config) throw new GoogleCalendarError("GOOGLE_CALENDAR_NOT_CONFIGURED");
  if (!/^[A-Za-z0-9/_.~-]{8,2048}$/.test(code)) throw new GoogleCalendarError("GOOGLE_INVALID_CODE");
  const body = await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: config.redirectUri });
  const accessToken = validateToken(body.access_token, "ACCESS_TOKEN");
  const refreshToken = typeof body.refresh_token === "string" && body.refresh_token ? validateToken(body.refresh_token, "REFRESH_TOKEN") : null;
  const scope = typeof body.scope === "string" ? body.scope.slice(0, 1_024) : "";
  // Google may return the full Calendar scope for an account that granted it
  // before this integration narrowed its request. The narrower scopes are what
  // every API call below is allowed to rely on, so require all three.
  const granted = new Set(scope.split(/\s+/).filter(Boolean));
  if (CALENDAR_SCOPES.some((required) => !granted.has(required))) throw new GoogleCalendarError("GOOGLE_CALENDAR_SCOPE_MISSING");
  const accountEmail = await googleAccountEmail(accessToken).catch(() => null);
  return { token: { accessToken, refreshToken, expiresAt: expiryFromSeconds(body.expires_in), scope }, accountEmail };
}

export async function refreshGoogleAccessToken(refreshToken: string): Promise<GoogleTokenResult> {
  const body = await tokenRequest({ grant_type: "refresh_token", refresh_token: validateToken(refreshToken, "REFRESH_TOKEN") });
  return {
    accessToken: validateToken(body.access_token, "ACCESS_TOKEN"),
    refreshToken: null,
    expiresAt: expiryFromSeconds(body.expires_in),
    scope: typeof body.scope === "string" ? body.scope.slice(0, 1_024) : "",
  };
}

export async function googleAccountEmail(accessToken: string): Promise<string | null> {
  const response = await googleApi(accessToken, USERINFO_ENDPOINT, { method: "GET" }, false);
  const email = typeof response.email === "string" ? response.email.trim().toLowerCase().slice(0, 254) : "";
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) ? email : null;
}

async function googleApi(accessToken: string, url: string, init: RequestInit, calendarError = true): Promise<Record<string, unknown>> {
  validateToken(accessToken, "ACCESS_TOKEN");
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers: { Accept: "application/json", Authorization: `Bearer ${accessToken}`, ...(init.body ? { "Content-Type": "application/json" } : {}), ...init.headers },
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new GoogleCalendarError(calendarError ? "GOOGLE_UNAVAILABLE" : "GOOGLE_USERINFO_UNAVAILABLE", false);
  }
  const body = await readJson(response);
  if (!response.ok) throw providerError(response.status, body);
  return body;
}

export function cleanCalendarId(value: string | undefined | null): string {
  const id = value?.replaceAll("\u0000", "").trim() ?? "";
  return id && id.length <= 1_024 ? id : "primary";
}

export type GoogleCalendarListEntry = { id: string; summary: string; primary: boolean; accessRole: string };

export async function listGoogleCalendars(accessToken: string): Promise<GoogleCalendarListEntry[]> {
  const response = await googleApi(accessToken, `${CALENDAR_API}/users/me/calendarList?minAccessRole=writer&maxResults=250`, { method: "GET" });
  const items = Array.isArray(response.items) ? response.items : [];
  return items.flatMap((value) => {
    if (!value || typeof value !== "object") return [];
    const item = value as Record<string, unknown>;
    const id = typeof item.id === "string" ? item.id.slice(0, 1_024) : "";
    const summary = typeof item.summary === "string" ? item.summary.slice(0, 200) : id;
    if (!id) return [];
    return [{
      id,
      summary,
      primary: item.primary === true,
      accessRole: typeof item.accessRole === "string" ? item.accessRole.slice(0, 40) : "writer",
    }];
  });
}

function parseEventTime(value: unknown): number | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (typeof record.dateTime === "string") {
    const at = Date.parse(record.dateTime);
    return Number.isFinite(at) ? at : null;
  }
  if (typeof record.date === "string") {
    const at = Date.parse(`${record.date}T00:00:00Z`);
    return Number.isFinite(at) ? at : null;
  }
  return null;
}

function eventFromBody(body: Record<string, unknown>): GoogleCalendarEvent {
  const id = typeof body.id === "string" ? body.id : "";
  if (!id) throw new GoogleCalendarError("GOOGLE_EVENT_UNCONFIRMED", false);
  return {
    id,
    htmlLink: typeof body.htmlLink === "string" ? body.htmlLink.slice(0, 2_048) : null,
    startAt: parseEventTime(body.start),
    endAt: parseEventTime(body.end),
  };
}

export function googleEventBody(input: GoogleEventInput) {
  return {
    summary: input.summary.slice(0, 240),
    description: input.description.slice(0, 4_000),
    location: input.location?.slice(0, 500) || undefined,
    start: { dateTime: new Date(input.startAt).toISOString(), timeZone: input.timeZone },
    end: { dateTime: new Date(input.endAt).toISOString(), timeZone: input.timeZone },
    ...(input.customerEmail ? {
      attendees: [{ email: input.customerEmail, displayName: input.customerName?.slice(0, 120) || undefined }],
      guestsCanInviteOthers: false,
      guestsCanModify: false,
      guestsCanSeeOtherGuests: false,
    } : {}),
    // Google allows at most five overrides. Four email reminders plus a popup
    // gives the organiser the requested 2h / 1h / 30m / 10m cadence. Invited
    // attendees also receive the event; their device notifications use their
    // own Google Calendar settings, while Pipelixr sends the customer the same
    // four intervals on WhatsApp for a channel we can guarantee.
    reminders: {
      useDefault: false,
      overrides: [
        { method: "email", minutes: 120 },
        { method: "email", minutes: 60 },
        { method: "email", minutes: 30 },
        { method: "email", minutes: 10 },
        { method: "popup", minutes: 10 },
      ],
    },
    extendedProperties: { private: { pipelixrAppointmentId: input.appointmentId } },
    // No `source` field: Google only accepts it from the event's creator, and
    // the creator is not known until the event exists. The private extended
    // property above already marks Pipelixr as the origin.
  };
}

function calendarUrl(calendarId: string, suffix = ""): string {
  return `${CALENDAR_API}/calendars/${encodeURIComponent(cleanCalendarId(calendarId))}/events${suffix}`;
}

export async function createGoogleEvent(accessToken: string, input: GoogleEventInput): Promise<GoogleCalendarEvent> {
  const body = await googleApi(accessToken, calendarUrl(input.calendarId, "?sendUpdates=all"), {
    method: "POST",
    body: JSON.stringify(googleEventBody(input)),
  });
  return eventFromBody(body);
}

export async function patchGoogleEvent(accessToken: string, calendarId: string, eventId: string, patch: Record<string, unknown>): Promise<GoogleCalendarEvent | null> {
  if (!/^[A-Za-z0-9_-]{1,2048}$/.test(eventId)) throw new GoogleCalendarError("GOOGLE_INVALID_EVENT_ID");
  try {
    const body = await googleApi(accessToken, calendarUrl(calendarId, `/` + encodeURIComponent(eventId) + "?sendUpdates=all"), {
      method: "PATCH",
      body: JSON.stringify(patch),
    });
    return eventFromBody(body);
  } catch (error) {
    if (error instanceof GoogleCalendarError && error.code === "GOOGLE_EVENT_GONE") return null;
    throw error;
  }
}

export async function deleteGoogleEvent(accessToken: string, calendarId: string, eventId: string, sendUpdates: "all" | "none" = "all"): Promise<boolean> {
  if (!/^[A-Za-z0-9_-]{1,2048}$/.test(eventId)) throw new GoogleCalendarError("GOOGLE_INVALID_EVENT_ID");
  try {
    validateToken(accessToken, "ACCESS_TOKEN");
    const response = await fetch(calendarUrl(calendarId, `/` + encodeURIComponent(eventId) + `?sendUpdates=${sendUpdates}`), {
      method: "DELETE",
      headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    if (response.ok || response.status === 404 || response.status === 410) return response.ok;
    const body = await readJson(response);
    throw providerError(response.status, body);
  } catch (error) {
    if (error instanceof GoogleCalendarError && error.code === "GOOGLE_EVENT_GONE") return false;
    if (error instanceof GoogleCalendarError) throw error;
    throw new GoogleCalendarError("GOOGLE_UNAVAILABLE", false);
  }
}

export async function googleFreeBusy(args: {
  accessToken: string;
  calendarId: string;
  timeMin: number;
  timeMax: number;
  timeZone: string;
}): Promise<BusyInterval[]> {
  if (!Number.isFinite(args.timeMin) || !Number.isFinite(args.timeMax) || args.timeMax <= args.timeMin) throw new GoogleCalendarError("INVALID_BUSY_RANGE");
  const body = await googleApi(args.accessToken, `${CALENDAR_API}/freeBusy`, {
    method: "POST",
    body: JSON.stringify({
      timeMin: new Date(args.timeMin).toISOString(),
      timeMax: new Date(args.timeMax).toISOString(),
      timeZone: args.timeZone,
      items: [{ id: cleanCalendarId(args.calendarId) }],
    }),
  });
  const calendars = body.calendars && typeof body.calendars === "object" ? body.calendars as Record<string, unknown> : {};
  const entry = Object.values(calendars)[0];
  const busy = entry && typeof entry === "object" ? (entry as Record<string, unknown>).busy : null;
  if (!Array.isArray(busy)) return [];
  return busy.flatMap((value) => {
    if (!value || typeof value !== "object") return [];
    const record = value as Record<string, unknown>;
    const startAt = typeof record.start === "string" ? Date.parse(record.start) : NaN;
    const endAt = typeof record.end === "string" ? Date.parse(record.end) : NaN;
    return Number.isFinite(startAt) && Number.isFinite(endAt) && endAt > startAt ? [{ startAt, endAt }] : [];
  });
}

export function googleErrorCode(error: unknown): string {
  if (error instanceof GoogleCalendarError) return error.code;
  return "GOOGLE_UNAVAILABLE";
}

/** Code, status, and Google's own message, bounded for logs and the UI. */
export function googleErrorDetail(error: unknown): string {
  if (!(error instanceof GoogleCalendarError)) return "GOOGLE_UNAVAILABLE";
  const status = error.status ? ` (${error.status})` : "";
  return (error.detail ? `${error.code}${status}: ${error.detail}` : `${error.code}${status}`).slice(0, 120);
}
