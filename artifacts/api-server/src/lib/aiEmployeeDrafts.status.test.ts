import { describe, expect, it } from "vitest";
import { EMPLOYEE_DRAFT_STATUSES, isEmployeeDraftStatus } from "./aiEmployeeDrafts";

describe("AI employee draft statuses", () => {
  it("accepts pending, approved, rejected, and withdrawn", () => {
    expect(EMPLOYEE_DRAFT_STATUSES).toEqual(["pending", "approved", "rejected", "withdrawn"]);
    expect(isEmployeeDraftStatus("pending")).toBe(true);
    expect(isEmployeeDraftStatus("approved")).toBe(true);
    expect(isEmployeeDraftStatus("rejected")).toBe(true);
    expect(isEmployeeDraftStatus("withdrawn")).toBe(true);
    expect(isEmployeeDraftStatus("approving")).toBe(false);
  });
});
