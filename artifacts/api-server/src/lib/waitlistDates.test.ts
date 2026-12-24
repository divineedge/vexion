import { describe, expect, it } from "vitest";
import {
  addCalendarDays,
  completeAfterBlocks,
  isCalendarDate,
  parseOptionalCalendarDate,
  parseOptionalRemindDays,
  waitlistReminderDue,
  isMonthDay,
  yearlyWindowForDate,
  nextYearlyWindowAfter,
} from "./waitlistDates";

describe("waitlist calendar dates", () => {
  it("accepts real calendar days and rejects impossible ones", () => {
    expect(isCalendarDate("2026-12-24")).toBe(true);
    expect(isCalendarDate("2026-02-29")).toBe(false);
    expect(isCalendarDate("12/24/2026")).toBe(false);
  });

  it("parses optional deadline fields without rewriting omitted values", () => {
    expect(parseOptionalCalendarDate(undefined, "waitlistDeadline")).toBeUndefined();
    expect(parseOptionalCalendarDate("", "waitlistDeadline")).toBeNull();
    expect(parseOptionalCalendarDate("2026-12-31", "waitlistDeadline")).toBe("2026-12-31");
    expect(() => parseOptionalCalendarDate("tomorrow", "waitlistDeadline")).toThrow(/YYYY-MM-DD/);
  });

  it("keeps reminder lead time as a whole number of days", () => {
    expect(parseOptionalRemindDays(undefined)).toBeUndefined();
    expect(parseOptionalRemindDays(1)).toBe(1);
    expect(parseOptionalRemindDays("3")).toBe(3);
    expect(() => parseOptionalRemindDays(-1)).toThrow(/0 to 365/);
  });

  it("fires a reminder on the lead day and stays due after that", () => {
    expect(addCalendarDays("2026-12-24", -2)).toBe("2026-12-22");
    expect(waitlistReminderDue("2026-12-24", 2, "2026-12-21")).toBe(false);
    expect(waitlistReminderDue("2026-12-24", 2, "2026-12-22")).toBe(true);
    expect(waitlistReminderDue("2026-12-24", 2, "2026-12-24")).toBe(true);
  });

  it("holds scheduling until the complete-after day", () => {
    expect(completeAfterBlocks("2026-12-26", "2026-12-24")).toBe(true);
    expect(completeAfterBlocks("2026-12-24", "2026-12-24")).toBe(false);
    expect(completeAfterBlocks(null, "2026-12-24")).toBe(false);
  });

  it("accepts month-day windows and rejects impossible days", () => {
    expect(isMonthDay("10-01")).toBe(true);
    expect(isMonthDay("02-29")).toBe(true);
    expect(isMonthDay("02-30")).toBe(false);
    expect(isMonthDay("2026-10-01")).toBe(false);
  });

  it("keeps a yearly window on the waitlist for the current or next season", () => {
    expect(yearlyWindowForDate("10-01", "11-30", "2026-10-15")).toEqual({ completeAfter: "2026-10-01", deadline: "2026-11-30" });
    expect(yearlyWindowForDate("10-01", "11-30", "2026-12-24")).toEqual({ completeAfter: "2027-10-01", deadline: "2027-11-30" });
    expect(yearlyWindowForDate("11-15", "02-28", "2027-01-10")).toEqual({ completeAfter: "2026-11-15", deadline: "2027-02-28" });
  });

  it("opens the next yearly window after this season is finished", () => {
    expect(nextYearlyWindowAfter("10-01", "11-30", "2026-11-10")).toEqual({ completeAfter: "2027-10-01", deadline: "2027-11-30" });
  });
});
