import { describe, expect, it } from "vitest";
import { measurementNote, parseMeasurementSizeOpinion, usableMeasuredZones } from "./measurementNote";
import { safePortalNext } from "../../../customer-portal/src/lib/portalNext";

const zones = [{
  id: "lawn-dots",
  label: "Back lawn",
  enabled: true,
  vertices: [[41.23451, -105.5], [41.23452, -105.49], [41.2346, -105.5]],
  areaSqft: 2400,
  color: "#339955",
}];

describe("measurement note shape", () => {
  it("keeps coordinates off the invoice note and points at the signed-in portal", () => {
    const note = measurementNote([{ id: 9, address: "12 Oak" }], "acme-lawn");
    expect(note).toEqual({
      text: expect.stringContaining("too small or too large"),
      properties: [{ id: 9, address: "12 Oak", href: "/portal/properties/9?measurement=1&tenant=acme-lawn" }],
    });
    expect(note?.text).toContain("Sign in to your customer portal");
    expect(JSON.stringify(note)).not.toContain("41.23451");
    expect(JSON.stringify(note)).not.toContain("vertices");
  });

  it("ignores suggested boundaries and disabled outlines", () => {
    expect(usableMeasuredZones([
      { id: "boundary", label: "Suggested Boundary", enabled: true, vertices: [[1, 2], [3, 4]] },
      { id: "off", label: "Hidden", enabled: false, vertices: [[1, 2], [3, 4]] },
      ...zones,
    ])).toHaveLength(1);
    expect(measurementNote([])).toBeNull();
  });

  it("reads the customer's size opinion from the office log", () => {
    expect(parseMeasurementSizeOpinion("Customer says the measurement at 12 Oak looks too small.")).toBe("too_small");
    expect(parseMeasurementSizeOpinion("Customer says the measurement at 12 Oak looks too large.")).toBe("too_large");
    expect(parseMeasurementSizeOpinion("something else")).toBeNull();
  });
});

describe("portal return path", () => {
  it("allows the measurement page and invoice pages only", () => {
    expect(safePortalNext("/properties/4?measurement=1")).toBe("/properties/4?measurement=1");
    expect(safePortalNext("/invoices/4")).toBe("/invoices/4");
    expect(safePortalNext("/properties/4?measurement=1&tenant=acme")).toBeNull();
    expect(safePortalNext("//evil.example")).toBeNull();
    expect(safePortalNext("https://evil.example")).toBeNull();
  });
});
