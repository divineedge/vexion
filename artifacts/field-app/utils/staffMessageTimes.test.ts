import { describe, expect, it } from "vitest";
import { formatStaffMessageEvent, staffMessageTimeLine } from "./staffMessageTimes";

const now = new Date("2027-01-01T18:00:00");

describe("staff message sent and seen times", () => {
  it("shows only the clock time for events from today", () => {
    const formatted = formatStaffMessageEvent("2027-01-01T15:42:00", now);
    expect(formatted).toMatch(/3:42/);
    expect(formatted).not.toMatch(/Jan|2027|day/);
  });

  it("shows relative days for events within the past week", () => {
    expect(formatStaffMessageEvent("2026-12-28T15:42:00", now)).toBe("4 days ago");
    expect(formatStaffMessageEvent("2026-12-27T09:00:00", now)).toBe("5 days ago");
  });

  it("shows the actual date after a week", () => {
    const formatted = formatStaffMessageEvent("2026-12-20T15:42:00", now);
    expect(formatted).toMatch(/Dec/);
    expect(formatted).toMatch(/20/);
    expect(formatted).toMatch(/2026/);
  });

  it("does not invent a seen time", () => {
    expect(staffMessageTimeLine("2027-01-01T15:42:00", null, now)).toMatch(/^sent /);
    expect(staffMessageTimeLine("2027-01-01T15:42:00", null, now)).not.toMatch(/seen/);
  });
});
