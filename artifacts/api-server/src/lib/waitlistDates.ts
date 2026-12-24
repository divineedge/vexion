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

const MONTH_DAY = /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

export function isMonthDay(value: unknown): value is string {
  if (typeof value !== "string" || !MONTH_DAY.test(value)) return false;
  const [month, day] = value.split("-").map(Number);
  const probe = new Date(Date.UTC(2024, month - 1, day));
  return probe.getUTCMonth() === month - 1 && probe.getUTCDate() === day;
}

export function parseOptionalMonthDay(value: unknown, field: string): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  if (!isMonthDay(value)) throw new Error(`${field} must be an MM-DD date`);
  return value;
}

function dateInYear(year: number, monthDay: string): string {
  const [month, day] = monthDay.split("-").map(Number);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${monthDay.slice(0, 2)}-${String(Math.min(day, lastDay)).padStart(2, "0")}`;
}

/** Current or next yearly window for today. Window end may fall in the next calendar year. */
export function yearlyWindowForDate(startMd: string, endMd: string, today: string): { completeAfter: string; deadline: string } {
  const year = Number(today.slice(0, 4));
  if (startMd <= endMd) {
    const end = dateInYear(year, endMd);
    if (today > end) return { completeAfter: dateInYear(year + 1, startMd), deadline: dateInYear(year + 1, endMd) };
    return { completeAfter: dateInYear(year, startMd), deadline: end };
  }
  const endThisYear = dateInYear(year, endMd);
  if (today <= endThisYear) return { completeAfter: dateInYear(year - 1, startMd), deadline: endThisYear };
  return { completeAfter: dateInYear(year, startMd), deadline: dateInYear(year + 1, endMd) };
}

/** Next yearly window after a finished occurrence. */
export function nextYearlyWindowAfter(startMd: string, endMd: string, afterDate: string): { completeAfter: string; deadline: string } {
  const current = yearlyWindowForDate(startMd, endMd, afterDate);
  const nextDay = addCalendarDays(current.deadline, 1);
  return yearlyWindowForDate(startMd, endMd, nextDay);
}
