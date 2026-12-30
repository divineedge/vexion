import { describe, expect, it } from "vitest";
import { companyToday, readVendorBillAlertDays, vendorBillAlertKey, vendorBillNeedsAlert } from "./vendorBillAlerts";

describe("vendor bill due alerts", () => {
  it("alerts unpaid bills inside the company window and keeps overdue bills", () => {
    expect(readVendorBillAlertDays(3)).toBe(3);
    expect(readVendorBillAlertDays(91)).toBeNull();
    expect(vendorBillNeedsAlert({ paymentStatus: "unpaid", dueDate: "2026-12-31", today: "2026-12-30", alertDays: 3 })).toBe(true);
    expect(vendorBillNeedsAlert({ paymentStatus: "partially_paid", dueDate: "2026-12-20", today: "2026-12-30", alertDays: 3 })).toBe(true);
    expect(vendorBillNeedsAlert({ paymentStatus: "unpaid", dueDate: "2027-01-10", today: "2026-12-30", alertDays: 3 })).toBe(false);
    expect(vendorBillNeedsAlert({ paymentStatus: "paid", dueDate: "2026-12-20", today: "2026-12-30", alertDays: 3 })).toBe(false);
    expect(vendorBillNeedsAlert({ paymentStatus: "unpaid", archivedAt: "2026-12-01", dueDate: "2026-12-20", today: "2026-12-30", alertDays: 3 })).toBe(false);
    expect(vendorBillAlertKey("inv", "2026-12-20", true)).toBe("inv:2026-12-20:overdue");
    expect(companyToday("America/Denver", new Date("2026-12-30T18:00:00Z"))).toBe("2026-12-30");
  });
});
