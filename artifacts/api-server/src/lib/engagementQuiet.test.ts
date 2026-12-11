import { describe, expect, it } from "vitest";
import { applyQuietMoves, parseQuietSetting, quietCutoff, readQuietSettingUpdate, type QuietPerson } from "./engagementQuiet";

const now = new Date("2026-12-11T15:00:00.000Z");

function person(overrides: Partial<QuietPerson> & Pick<QuietPerson, "id" | "engagement" | "updatedAt">): QuietPerson {
  return { recordKind: "customer", archivedAt: null, mergedIntoCustomerId: null, ...overrides };
}

function daysAgo(days: number): Date {
  const date = new Date(now.getTime());
  date.setUTCDate(date.getUTCDate() - days);
  return date;
}

describe("stage quiet setting", () => {
  it("accepts a whole number of days or years and stores an empty period as off", () => {
    expect(readQuietSettingUpdate({ engagementQuietAmount: 30, engagementQuietUnit: "days" })).toEqual({ amount: 30, unit: "days" });
    expect(readQuietSettingUpdate({ engagementQuietAmount: 2, engagementQuietUnit: "years" })).toEqual({ amount: 2, unit: "years" });
    expect(readQuietSettingUpdate({ engagementQuietAmount: null })).toEqual({ amount: null });
    expect(readQuietSettingUpdate({})).toEqual({});
  });

  it("rejects a blank, fractional, or unknown period", () => {
    expect(readQuietSettingUpdate({ engagementQuietAmount: 0 })).toEqual({ invalid: "Choose a whole number of days or years from 1 to 10000" });
    expect(readQuietSettingUpdate({ engagementQuietAmount: 1.5 })).toEqual({ invalid: "Choose a whole number of days or years from 1 to 10000" });
    expect(readQuietSettingUpdate({ engagementQuietUnit: "months" })).toEqual({ invalid: "Choose days or years" });
    expect(parseQuietSetting(null, "days")).toBeNull();
    expect(parseQuietSetting(30, "weeks")).toBeNull();
  });
});

describe("moving a person down one stage", () => {
  it("moves a person updated at the end of the window, and keeps a person updated a moment later", () => {
    const cutoff = quietCutoff(now, { amount: 30, unit: "days" });
    const [due] = applyQuietMoves([person({ id: 1, engagement: "active", updatedAt: cutoff })], now, 30, "days");
    const [inside] = applyQuietMoves([
      person({ id: 2, recordKind: "lead", engagement: "warm", updatedAt: new Date(cutoff.getTime() + 1) }),
    ], now, 30, "days");
    expect(due.engagement).toBe("warm");
    expect(inside.engagement).toBe("warm");
  });

  it("moves an active person past the window to warm, and a warm person to cold", () => {
    const people = [
      person({ id: 1, recordKind: "customer", engagement: "active", updatedAt: daysAgo(31) }),
      person({ id: 2, recordKind: "lead", engagement: "warm", updatedAt: daysAgo(31) }),
    ];
    const moved = applyQuietMoves(people, now, 30, "days");
    expect(moved.map(row => [row.id, row.engagement])).toEqual([[1, "warm"], [2, "cold"]]);
  });

  it("leaves someone updated inside the window, and leaves cold where it is", () => {
    const people = [
      person({ id: 1, engagement: "active", updatedAt: daysAgo(29) }),
      person({ id: 2, recordKind: "lead", engagement: "warm", updatedAt: new Date(now.getTime() - 1000) }),
      person({ id: 3, engagement: "cold", updatedAt: daysAgo(400) }),
    ];
    const moved = applyQuietMoves(people, now, 30, "days");
    expect(moved.map(row => row.engagement)).toEqual(["active", "warm", "cold"]);
  });

  it("moves only one stage, then waits for another full window", () => {
    const [first] = applyQuietMoves([
      person({ id: 1, engagement: "active", updatedAt: daysAgo(400) }),
    ], now, 30, "days");
    expect(first.engagement).toBe("warm");
    expect(first.updatedAt).toEqual(now);
    const [second] = applyQuietMoves([first], now, 30, "days");
    expect(second.engagement).toBe("warm");
  });

  it("uses the same rule for a year, and does nothing until the company sets a period", () => {
    const old = person({ id: 1, recordKind: "lead", engagement: "active", updatedAt: new Date("2025-12-11T15:00:00.000Z") });
    const recent = person({ id: 2, recordKind: "customer", engagement: "active", updatedAt: daysAgo(10) });
    expect(applyQuietMoves([old, recent], now, 1, "years").map(row => row.engagement)).toEqual(["warm", "active"]);
    expect(quietCutoff(now, { amount: 1, unit: "years" }).toISOString()).toBe("2025-12-11T15:00:00.000Z");
    expect(applyQuietMoves([old], now, null, "days")[0].engagement).toBe("active");
  });

  it("does not move an archived or merged person", () => {
    const people = [
      person({ id: 1, engagement: "active", updatedAt: daysAgo(90), archivedAt: now }),
      person({ id: 2, engagement: "warm", updatedAt: daysAgo(90), mergedIntoCustomerId: 9 }),
    ];
    expect(applyQuietMoves(people, now, 30, "days").map(row => row.engagement)).toEqual(["active", "warm"]);
  });
});
