import { describe, expect, it } from "vitest";
import { secondaryPhoneCopiesPrimary } from "./customerSecondaryPhoneRepair";

describe("secondary phone repair match", () => {
  it("matches only when the secondary number is the same digits as the primary phone", () => {
    expect(secondaryPhoneCopiesPrimary("555-0100", "(555) 0100")).toBe(true);
    expect(secondaryPhoneCopiesPrimary("555-0100", "555-0199")).toBe(false);
    expect(secondaryPhoneCopiesPrimary("", "555-0100")).toBe(false);
    expect(secondaryPhoneCopiesPrimary("555-0100", "")).toBe(false);
    expect(secondaryPhoneCopiesPrimary("123", "123")).toBe(false);
  });
});
