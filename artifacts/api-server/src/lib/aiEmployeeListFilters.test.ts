import { describe, expect, it } from "vitest";
import { JOB_LIST_STATUSES, parseListFilters, VISIT_LIST_STATUSES } from "./aiEmployeeListFilters";

describe("jobs and visits list filters", () => {
  it("accepts the job statuses the office already uses", () => {
    for (const status of JOB_LIST_STATUSES) {
      expect(parseListFilters({ status }, JOB_LIST_STATUSES)).toEqual({
        ok: true,
        filters: { status, start: undefined, end: undefined },
      });
    }
  });

  it("accepts upcoming and completed visits and rejects a cancelled visit status", () => {
    expect(parseListFilters({ status: "upcoming" }, VISIT_LIST_STATUSES).ok).toBe(true);
    expect(parseListFilters({ status: "completed" }, VISIT_LIST_STATUSES).ok).toBe(true);
    expect(parseListFilters({ status: "cancelled" }, VISIT_LIST_STATUSES)).toEqual({
      ok: false,
      error: "Choose a status: upcoming, completed",
    });
  });

  it("reads a YYYY-MM-DD range and rejects a backwards range", () => {
    const parsed = parseListFilters({ startDate: "2026-12-01", endDate: "2026-12-31" }, JOB_LIST_STATUSES);
    expect(parsed).toEqual({
      ok: true,
      filters: {
        status: undefined,
        start: { kind: "day", day: "2026-12-01" },
        end: { kind: "day", day: "2026-12-31" },
      },
    });
    expect(parseListFilters({ startDate: "2026-12-31", endDate: "2026-12-01" }, JOB_LIST_STATUSES).ok).toBe(false);
  });
});
