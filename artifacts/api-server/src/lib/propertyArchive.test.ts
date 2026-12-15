import { describe, expect, it } from "vitest";
import { propertyReuseDecision } from "./propertyArchive";

const address = { address: "123 Main Street", city: "Boise", state: "ID", zip: "83702" };

function row(
  id: number,
  customerId: number,
  archived: boolean,
  extra: { address?: string; city?: string | null; archivedAt?: Date | null } = {},
) {
  return {
    id,
    customerId,
    isArchived: archived,
    archivedAt: extra.archivedAt === undefined ? (archived ? new Date("2026-03-01T00:00:00Z") : null) : extra.archivedAt,
    address: extra.address ?? "123 Main Street",
    city: extra.city === undefined ? "Boise" : extra.city,
    state: extra.city === "Ephraim" ? "UT" : "ID",
    zip: extra.city === "Ephraim" ? "84627" : "83702",
  };
}

describe("propertyReuseDecision", () => {
  it("restores the same customer's archived property", () => {
    expect(propertyReuseDecision([row(4, 7, true)], { address: "123 Main St", city: "Boise", state: "ID", zip: "83702" }, 7))
      .toEqual({ action: "restore", propertyId: 4, sameCustomer: true });
  });

  it("restores an archived property onto a later customer", () => {
    expect(propertyReuseDecision([row(4, 7, true)], address, 8))
      .toEqual({ action: "restore", propertyId: 4, sameCustomer: false });
  });

  it("prefers the archived property still tied to this customer", () => {
    expect(propertyReuseDecision([
      row(4, 9, true, { archivedAt: new Date("2026-06-01T00:00:00Z") }),
      row(5, 7, true, { archivedAt: new Date("2026-01-01T00:00:00Z") }),
    ], address, 7)).toEqual({ action: "restore", propertyId: 5, sameCustomer: true });
  });

  it("keeps an active property on this customer and does not create another", () => {
    expect(propertyReuseDecision([
      row(3, 7, false),
      row(4, 7, true),
    ], address, 7)).toEqual({ action: "already-active", propertyId: 3 });
  });

  it("offers an active property owned by someone else for transfer", () => {
    expect(propertyReuseDecision([
      row(3, 7, false),
      row(8, 7, false, { address: "9 Other Street" }),
    ], address, 11)).toEqual({ action: "transfer", propertyId: 3 });
  });

  it("treats 68 North 180 West and 68 N 180 W in Ephraim as the same property", () => {
    expect(propertyReuseDecision([
      row(9, 4, false, { address: "68 N 180 W", city: "Ephraim" }),
    ], { address: "68 North 180 West", city: "Ephraim", state: "UT", zip: "84627" }, 12))
      .toEqual({ action: "transfer", propertyId: 9 });
  });

  it("does not treat a different city as the same property", () => {
    expect(propertyReuseDecision([
      row(4, 7, true, { city: "Meridian" }),
    ], address, 8)).toEqual({ action: "create" });
  });

  it("does not archive an unrelated active property when choosing a restore", () => {
    const active = row(8, 7, false, { address: "9 Other Street" });
    const decision = propertyReuseDecision([active, row(4, 7, true)], address, 12);
    expect(decision).toEqual({ action: "restore", propertyId: 4, sameCustomer: false });
    expect(active.isArchived).toBe(false);
  });
});
