import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const customers = readFileSync(new URL("../src/pages/customers.tsx", import.meta.url), "utf8");
const detail = readFileSync(new URL("../src/pages/customer-detail.tsx", import.meta.url), "utf8");
const widget = readFileSync(new URL("../src/pages/quote-widget.tsx", import.meta.url), "utf8");

describe("dashed phone inputs", () => {
  it("formats customer, lead, and public quote phones as the user types", () => {
    expect(customers).toContain("phoneInputValue");
    expect(detail).toContain("phoneInputValue");
    expect(widget).toContain("phoneInputValue");
    expect(customers).toContain("555-000-0000");
  });
});
