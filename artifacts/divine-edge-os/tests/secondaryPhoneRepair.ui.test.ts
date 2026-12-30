import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const customers = readFileSync(new URL("../src/pages/customers.tsx", import.meta.url), "utf8");

describe("customer secondary phone repair screen", () => {
  it("does not show a copied-secondary-phone repair control", () => {
    expect(customers).not.toContain("SecondaryPhoneRepair");
    expect(customers).not.toContain("Fix copied secondary phones");
    expect(customers).not.toContain("/api/customers/secondary-phone-repair");
  });
});
