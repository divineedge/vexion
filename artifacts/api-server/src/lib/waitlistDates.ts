/** Calendar-day helpers for waitlist deadlines. Dates stay YYYY-MM-DD strings. */

const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string" || !CALENDAR_DATE.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const probe = new Date(Date.UTC(year, month - 1, day));
  return probe.getUTCFullYear() === year && probe.getUTCMonth() === month - 1 && probe.getUTCDate() === day;
}

export function parseOptionalCalendarDate(value: unknown, field: string): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  if (!isCalendarDate(value)) throw new Error(`${field} must be a YYYY-MM-DD date`);
  return value;
}

export function parseOptionalRemindDays(value: unknown): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  const days = typeof value === "number" ? value : parseInt(String(value), 10);
  if (!Number.isInteger(days) || days < 0 || days > 365) {
    throw new Error("waitlistRemindDaysBefore must be a whole number from 0 to 365");
  }
  return days;
}

export function addCalendarDays(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  const next = new Date(Date.UTC(year, month - 1, day + days));
  return next.toISOString().slice(0, 10);
}

export function calendarDateInZone(now: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

export function waitlistReminderDue(deadline: string, remindDaysBefore: number, today: string): boolean {
  return today >= addCalendarDays(deadline, -remindDaysBefore);
}

export function completeAfterBlocks(completeAfter: string | null | undefined, today: string): boolean {
  return !!completeAfter && today < completeAfter;
}
