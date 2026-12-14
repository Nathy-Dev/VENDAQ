/**
 * Deterministic booking rules shared by the assistant, the owner UI, and tests.
 *
 * Nothing in this module calls a provider. It only turns saved business rules
 * into concrete UTC slots so every booking decision is reproducible.
 */

export const DEFAULT_TIMEZONE = "Africa/Lagos";
export const REMINDER_OFFSETS_MINUTES = [120, 60, 30, 10] as const;
export type ReminderKind = "2h" | "1h" | "30m" | "10m";
export const REMINDER_KIND_BY_MINUTES: Record<(typeof REMINDER_OFFSETS_MINUTES)[number], ReminderKind> = {
  120: "2h",
  60: "1h",
  30: "30m",
  10: "10m",
};

export type WeeklyWindow = { weekday: number; startMinute: number; endMinute: number };
export type Slot = { startAt: number; endAt: number };
export type BusyInterval = { startAt: number; endAt: number };
export type ExistingAppointment = { startAt: number; endAt: number; bufferMinutes: number };

export type BookingRules = {
  minNoticeMinutes: number;
  horizonDays: number;
  slotStepMinutes: number;
  maxPerDay: number;
  autoConfirm: boolean;
  remindersEnabled: boolean;
};

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAY_MS = 86_400_000;

export function boundedInteger(value: unknown, fallback: number, minimum: number, maximum: number): number {
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.max(minimum, Math.min(maximum, Math.round(numeric)));
}

export function validTimeZone(value: string | undefined | null): string {
  const candidate = value?.trim() || DEFAULT_TIMEZONE;
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: candidate }).format(0);
    return candidate;
  } catch {
    return DEFAULT_TIMEZONE;
  }
}

export function bookingRules(business: {
  bookingMinNoticeMinutes?: number;
  bookingHorizonDays?: number;
  bookingSlotStepMinutes?: number;
  bookingMaxPerDay?: number;
  bookingAutoConfirm?: boolean;
  bookingRemindersEnabled?: boolean;
}): BookingRules {
  return {
    minNoticeMinutes: boundedInteger(business.bookingMinNoticeMinutes, 120, 0, 7 * 24 * 60),
    horizonDays: boundedInteger(business.bookingHorizonDays, 30, 1, 180),
    slotStepMinutes: boundedInteger(business.bookingSlotStepMinutes, 0, 0, 240),
    maxPerDay: boundedInteger(business.bookingMaxPerDay, 12, 1, 100),
    autoConfirm: business.bookingAutoConfirm !== false,
    remindersEnabled: business.bookingRemindersEnabled !== false,
  };
}

export type LocalDateParts = { year: number; month: number; day: number; hour: number; minute: number; weekday: number };

function formatter(timeZone: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function localParts(at: number, timeZone: string): LocalDateParts {
  const values: Record<string, number> = {};
  for (const part of formatter(timeZone).formatToParts(new Date(at))) {
    if (part.type === "year" || part.type === "month" || part.type === "day" || part.type === "hour" || part.type === "minute") {
      values[part.type] = Number(part.value);
    }
  }
  const hour = values.hour === 24 ? 0 : values.hour;
  const year = values.year;
  const month = values.month;
  const day = values.day;
  return { year, month, day, hour, minute: values.minute, weekday: new Date(Date.UTC(year, month - 1, day)).getUTCDay() };
}

export function localDate(at: number, timeZone: string): string {
  const { year, month, day } = localParts(at, timeZone);
  return `${year.toString().padStart(4, "0")}-${month.toString().padStart(2, "0")}-${day.toString().padStart(2, "0")}`;
}

export function parseLocalDate(value: string): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return null;
  return { year, month, day };
}

function addDaysToParts(parts: { year: number; month: number; day: number }, days: number) {
  const next = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days));
  return { year: next.getUTCFullYear(), month: next.getUTCMonth() + 1, day: next.getUTCDate() };
}

export function addLocalDays(date: string, days: number): string {
  const parts = parseLocalDate(date);
  if (!parts) return date;
  const next = addDaysToParts(parts, days);
  return `${next.year.toString().padStart(4, "0")}-${next.month.toString().padStart(2, "0")}-${next.day.toString().padStart(2, "0")}`;
}

export function weekdayOfLocalDate(date: string): number {
  const parts = parseLocalDate(date);
  return parts ? new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay() : -1;
}

/**
 * Convert a wall-clock date + minutes-since-midnight in a named timezone into
 * a UTC instant. The adjustment loop handles DST changes without a timezone
 * library: Intl tells us what wall time our current guess actually represents.
 */
export function zonedMinutesToUtc(date: string, minutes: number, timeZone: string): number {
  const parts = parseLocalDate(date);
  if (!parts) throw new Error("INVALID_LOCAL_DATE");
  const minuteOfDay = ((minutes % 1_440) + 1_440) % 1_440;
  const dayParts = addDaysToParts(parts, Math.floor(minutes / 1_440));
  const hour = Math.floor(minuteOfDay / 60);
  const minute = minuteOfDay % 60;
  let guess = Date.UTC(dayParts.year, dayParts.month - 1, dayParts.day, hour, minute);
  for (let attempt = 0; attempt < 4; attempt++) {
    const actual = localParts(guess, timeZone);
    const difference = Date.UTC(actual.year, actual.month - 1, actual.day, actual.hour, actual.minute)
      - Date.UTC(dayParts.year, dayParts.month - 1, dayParts.day, hour, minute);
    if (difference === 0) break;
    // The guess is an instant; when it lands after the requested wall time we
    // move it earlier by the same amount (and vice versa).
    guess -= difference;
  }
  return guess;
}

/** Start of the requested local day, in UTC milliseconds. */
export function startOfLocalDay(at: number, timeZone: string): number {
  return zonedMinutesToUtc(localDate(at, timeZone), 0, timeZone);
}

export function endOfLocalDay(at: number, timeZone: string): number {
  return zonedMinutesToUtc(localDate(at, timeZone), 1_440, timeZone);
}

function clock(hour: number, minute: number): string {
  const suffix = hour >= 12 ? "pm" : "am";
  const displayHour = hour % 12 === 0 ? 12 : hour % 12;
  return `${displayHour}:${minute.toString().padStart(2, "0")} ${suffix}`;
}

export function formatTime(at: number, timeZone: string): string {
  const parts = localParts(at, timeZone);
  return clock(parts.hour, parts.minute);
}

export function formatDay(at: number, timeZone: string): string {
  const parts = localParts(at, timeZone);
  return `${WEEKDAYS[parts.weekday]}, ${parts.day} ${MONTHS[parts.month - 1]}`;
}

export function formatSlot(at: number, timeZone: string): string {
  return `${formatDay(at, timeZone)} at ${formatTime(at, timeZone)}`;
}

export function formatAppointment(at: number, timeZone: string): string {
  const parts = localParts(at, timeZone);
  return `${WEEKDAYS[parts.weekday]}, ${parts.day} ${MONTHS[parts.month - 1]} ${parts.year} at ${clock(parts.hour, parts.minute)}`;
}

export function formatDayWithYear(at: number, timeZone: string): string {
  const parts = localParts(at, timeZone);
  return `${WEEKDAYS[parts.weekday]}, ${parts.day} ${MONTHS[parts.month - 1]} ${parts.year}`;
}

export function occupiesSlot(state: string): boolean {
  return state === "pending_approval" || state === "confirmed";
}

export function conflictsWithExisting(startAt: number, endAt: number, bufferMinutes: number, existing: ExistingAppointment[]): boolean {
  return existing.some((appointment) =>
    startAt < appointment.endAt + appointment.bufferMinutes * 60_000
    && endAt + bufferMinutes * 60_000 > appointment.startAt);
}

export function conflictsWithBusy(startAt: number, endAt: number, bufferMinutes: number, busy: BusyInterval[]): boolean {
  return busy.some((interval) =>
    startAt < interval.endAt + bufferMinutes * 60_000
    && endAt + bufferMinutes * 60_000 > interval.startAt);
}

export function generateSlotsForDay(args: {
  date: string;
  timeZone: string;
  windows: WeeklyWindow[];
  durationMinutes: number;
  bufferMinutes: number;
  slotStepMinutes: number;
  minStartAt: number;
  maxStartAt: number;
  existing: ExistingAppointment[];
  busy: BusyInterval[];
  limit: number;
}): Slot[] {
  const weekday = weekdayOfLocalDate(args.date);
  if (weekday < 0) return [];
  const durationMs = Math.max(5, args.durationMinutes) * 60_000;
  // A slot step can never be shorter than the appointment itself plus its
  // clean-up buffer; offering overlapping choices would be misleading.
  const stepMinutes = Math.max(5, args.slotStepMinutes || 0, args.durationMinutes + args.bufferMinutes);
  const slots: Slot[] = [];
  for (const window of args.windows.filter((entry) => entry.weekday === weekday && entry.endMinute > entry.startMinute).sort((a, b) => a.startMinute - b.startMinute)) {
    for (let minute = Math.max(0, window.startMinute); minute + args.durationMinutes <= Math.min(1_440, window.endMinute); minute += stepMinutes) {
      const startAt = zonedMinutesToUtc(args.date, minute, args.timeZone);
      const endAt = startAt + durationMs;
      if (startAt < args.minStartAt || startAt > args.maxStartAt) continue;
      if (conflictsWithExisting(startAt, endAt, args.bufferMinutes, args.existing)) continue;
      if (conflictsWithBusy(startAt, endAt, args.bufferMinutes, args.busy)) continue;
      slots.push({ startAt, endAt });
      if (slots.length >= args.limit) return slots;
    }
  }
  return slots;
}

export function findAvailableSlots(args: {
  fromDate: string;
  days: number;
  timeZone: string;
  windows: WeeklyWindow[];
  durationMinutes: number;
  bufferMinutes: number;
  slotStepMinutes: number;
  minStartAt: number;
  maxStartAt: number;
  existing: ExistingAppointment[];
  busy: BusyInterval[];
  bookedPerLocalDay: Map<string, number>;
  maxPerDay: number;
  limit: number;
  preferredDate?: string | null;
}): Slot[] {
  const slots: Slot[] = [];
  const days = Math.max(1, Math.min(180, args.days));
  const first = args.preferredDate ?? args.fromDate;
  for (let offset = 0; offset < days && slots.length < args.limit; offset++) {
    const date = addLocalDays(first, offset);
    if ((args.bookedPerLocalDay.get(date) ?? 0) >= args.maxPerDay) continue;
    const daySlots = generateSlotsForDay({
      date,
      timeZone: args.timeZone,
      windows: args.windows,
      durationMinutes: args.durationMinutes,
      bufferMinutes: args.bufferMinutes,
      slotStepMinutes: args.slotStepMinutes,
      minStartAt: args.minStartAt,
      maxStartAt: args.maxStartAt,
      existing: args.existing,
      busy: args.busy,
      limit: args.limit - slots.length,
    });
    for (const slot of daySlots) if (!slots.some((entry) => entry.startAt === slot.startAt)) slots.push(slot);
  }
  return slots;
}

export function slotLabel(index: number): string {
  return `${index + 1})`;
}

export function isEmailAddress(value: string): boolean {
  const email = value.trim();
  return email.length >= 3 && email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}

export function cleanEmail(value: string | undefined | null): string | null {
  const email = value?.replaceAll("\u0000", "").trim().toLowerCase() ?? "";
  return isEmailAddress(email) ? email : null;
}

/** Extract the first complete email address from a free-form WhatsApp reply. */
export function emailFromText(value: string): string | null {
  const match = /[^\s<>()[\]",;:]+@[^\s<>()[\]",;:]+\.[A-Za-z]{2,}/.exec(value);
  return match ? cleanEmail(match[0]) : null;
}

export function sameSlot(left: Slot, right: Slot): boolean {
  return left.startAt === right.startAt && left.endAt === right.endAt;
}

export function reminderTimes(startAt: number): Array<{ kind: ReminderKind; remindAt: number }> {
  return REMINDER_OFFSETS_MINUTES.map((minutes) => ({ kind: REMINDER_KIND_BY_MINUTES[minutes], remindAt: startAt - minutes * 60_000 }));
}

export function rangesOverlap(startA: number, endA: number, startB: number, endB: number): boolean {
  return startA < endB && endA > startB;
}

export { DAY_MS };
