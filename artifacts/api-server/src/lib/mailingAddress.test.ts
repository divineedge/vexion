import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { resolveMailingChoice } from "./mailingAddress";

const property = { id: 4, address: "10 Service Rd", city: "Denver", state: "CO", zip: "80202" };
const existing = { billingAddress: "PO Box 10", billingCity: "Austin", billingState: "TX", billingZip: "78701" };

describe("mailing address choice", () => {
  it("uses the chosen property and ignores a typed billing address", () => {
    const resolved = resolveMailingChoice({
      mode: "property",
      property,
      billingAddress: "PO Box 500",
      billingCity: "Chicago",
      billingState: "IL",
      billingZip: "60601",
      existing,
      provided: { address: true, city: true, state: true, zip: true },
    });
    expect(resolved).toEqual({
      ok: true,
      update: {
        billingPropertyId: 4,
        billingAddress: "10 Service Rd",
        billingCity: "Denver",
        billingState: "CO",
        billingZip: "80202",
      },
    });
  });

  it("saves a different address as billing only", () => {
    const resolved = resolveMailingChoice({
      mode: "billing",
      property: null,
      billingAddress: "  PO Box 500 ",
      billingCity: "Chicago",
      billingState: "IL",
      billingZip: "60601",
      existing,
      provided: { address: true, city: true, state: true, zip: true },
    });
    expect(resolved).toEqual({
      ok: true,
      update: {
        billingPropertyId: null,
        billingAddress: "PO Box 500",
        billingCity: "Chicago",
        billingState: "IL",
        billingZip: "60601",
      },
    });
  });

  it("keeps the current billing text when the link is cleared without a new address", () => {
    const resolved = resolveMailingChoice({
      mode: "billing",
      property: null,
      billingAddress: undefined,
      billingCity: undefined,
      billingState: undefined,
      billingZip: undefined,
      existing,
      provided: { address: false, city: false, state: false, zip: false },
    });
    expect(resolved).toEqual({ ok: true, update: { billingPropertyId: null, ...existing } });
  });

  it("refuses a property that is not one of this customer's properties", () => {
    expect(resolveMailingChoice({
      mode: "property",
      property: null,
      billingAddress: "10 Service Rd",
      billingCity: "Denver",
      billingState: "CO",
      billingZip: "80202",
      existing,
      provided: { address: true, city: true, state: true, zip: true },
    })).toEqual({ ok: false, error: "Choose one of this customer's properties" });
  });

  it("adds the property link only when the column is missing and does not rewrite customers or properties", () => {
    const migration = readFileSync(new URL("../../../../lib/db/drizzle/0129_customer_billing_property.sql", import.meta.url), "utf8");
    const startup = readFileSync(new URL("./schemaSafety.ts", import.meta.url), "utf8");
    expect(migration).toContain("ADD COLUMN IF NOT EXISTS billing_property_id");
    expect(startup).toContain("ADD COLUMN IF NOT EXISTS billing_property_id");
    expect(migration).not.toMatch(/\b(UPDATE|DELETE\s+FROM|DROP\s+(TABLE|COLUMN))\b/i);
  });
});
