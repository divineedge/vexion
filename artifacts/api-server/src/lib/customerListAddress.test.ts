import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { customerListAddress } from "./customerListAddress";
import type { CountableProperty } from "./listedProperties";

const property = (
  id: number,
  address: string,
  extra: Partial<CountableProperty> = {},
): CountableProperty => ({
  id,
  customerId: 7,
  isArchived: false,
  archivedAt: null,
  address,
  city: "Boise",
  state: "ID",
  zip: "83702",
  ...extra,
});

const defaults = {
  physicalAddress: "100 Default Ave",
  physicalCity: "Boise",
  physicalState: "ID",
  physicalZip: "83702",
};

describe("customerListAddress", () => {
  it("shows the only active property", () => {
    expect(customerListAddress([
      property(1, "42 Transfer Lane"),
    ], defaults)).toBe("42 Transfer Lane, Boise, ID 83702");
  });

  it("shows that one property when an archived or sold property is also on file", () => {
    expect(customerListAddress([
      property(1, "42 Transfer Lane"),
      property(2, "9 Sold Street", { isArchived: true, archivedAt: new Date("2026-03-01T00:00:00Z") }),
      property(3, "4 Moved Away", { isArchived: false, archivedAt: new Date("2026-04-01T00:00:00Z") }),
    ], defaults)).toBe("42 Transfer Lane, Boise, ID 83702");
  });

  it("shows the default address only when the customer has more than one active property", () => {
    expect(customerListAddress([
      property(1, "42 Transfer Lane"),
      property(2, "9 Other Street", { city: "Meridian", zip: "83642" }),
    ], defaults)).toBe("100 Default Ave, Boise, ID 83702");
  });

  it("does not substitute another property when the default address is blank", () => {
    expect(customerListAddress([
      property(1, "42 Transfer Lane"),
      property(2, "9 Other Street"),
    ], { physicalAddress: "  ", physicalCity: null, physicalState: null, physicalZip: null })).toBeNull();
  });

  it("does not show an archived or sold property when it is the only one left", () => {
    expect(customerListAddress([
      property(2, "9 Sold Street", { isArchived: true, archivedAt: new Date("2026-03-01T00:00:00Z") }),
    ], {
      physicalAddress: "9 Sold Street",
      physicalCity: "Boise",
      physicalState: "ID",
      physicalZip: "83702",
    })).toBeNull();
  });

  it("counts one imported address as a single property", () => {
    expect(customerListAddress([
      property(1, "123 Main Street"),
      property(2, "123 Main St"),
    ], defaults)).toBe("123 Main Street, Boise, ID 83702");
  });

  it("is included on each customer list row", () => {
    const route = readFileSync(new URL("../routes/customers.ts", import.meta.url), "utf8");
    expect(route).toContain(
      "listAddress: customerListAddress(propertiesByCustomer.get(c.id) ?? [], c, c.id)",
    );
  });
});
