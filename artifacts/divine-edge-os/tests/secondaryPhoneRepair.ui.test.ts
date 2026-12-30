import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const customers = readFileSync(new URL("../src/pages/customers.tsx", import.meta.url), "utf8");
const repair = readFileSync(new URL("../src/components/data-io/SecondaryPhoneRepair.tsx", import.meta.url), "utf8");

describe("customer secondary phone repair screen", () => {
  it("lets the owner preview copied secondary phones before clearing them", () => {
    expect(customers).toContain("SecondaryPhoneRepair");
    expect(customers).toContain("isOwner");
    expect(repair).toContain("button-secondary-phone-repair");
    expect(repair).toContain("/api/customers/secondary-phone-repair");
    expect(repair).toContain("same number as Phone");
    expect(repair).toContain("Clear copied numbers");
  });
});
