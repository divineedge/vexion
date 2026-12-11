import { describe, expect, it } from "vitest";
import { customerHoverShare, customerHoverText } from "../../../customer-portal/src/lib/measurementHover";

const area = { mode: "area", areaSqft: 2400, lengthFt: 90 };
const linear = { mode: "linear", areaSqft: 0, lengthFt: 86 };
const both = { mode: "both", areaSqft: 400, lengthFt: 40 };

describe("customer measurement hover", () => {
  it("defaults to the size that matches how the area was measured", () => {
    expect(customerHoverShare(undefined)).toBe("both");
    expect(customerHoverShare("nope")).toBe("both");
    expect(customerHoverText(area, "both")).toBe("2,400 sq ft");
    expect(customerHoverText(linear, "both")).toBe("86 linear ft");
    expect(customerHoverText(both, "both")).toBe("400 sq ft · 40 linear ft");
    expect(customerHoverText({ areaSqft: 10 }, "both")).toBe("10 sq ft");
  });

  it("hides a unit the business turned off", () => {
    expect(customerHoverText(area, "sqft")).toBe("2,400 sq ft");
    expect(customerHoverText(linear, "sqft")).toBeNull();
    expect(customerHoverText(both, "sqft")).toBe("400 sq ft");
    expect(customerHoverText(area, "linear")).toBeNull();
    expect(customerHoverText(linear, "linear")).toBe("86 linear ft");
    expect(customerHoverText(both, "linear")).toBe("40 linear ft");
  });
});
