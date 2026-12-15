import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const customersPage = readFileSync(new URL("../src/pages/customers.tsx", import.meta.url), "utf8");

describe("customers table address", () => {
  it("shows the list address under the name on the customers table", () => {
    const nameHeader = customersPage.indexOf("Name {sortField === 'name'");
    const contactHeader = customersPage.indexOf("<TableHead>Contact</TableHead>");
    const nameCell = customersPage.indexOf("{customer.company &&");
    const address = customersPage.indexOf("customer.listAddress");
    const nextCell = customersPage.indexOf("<TableCell>", nameCell);

    expect(nameHeader).toBeGreaterThan(-1);
    expect(contactHeader).toBeGreaterThan(nameHeader);
    expect(nameCell).toBeGreaterThan(-1);
    expect(address).toBeGreaterThan(nameCell);
    expect(nextCell).toBeGreaterThan(address);
    expect(customersPage).toContain("data-testid={`text-customer-address-${customer.id}`}");
    expect(customersPage).toContain("<MapPin className=\"w-3 h-3 shrink-0\" />");
    expect(customersPage).toContain("{customer.listAddress}");
  });
});
