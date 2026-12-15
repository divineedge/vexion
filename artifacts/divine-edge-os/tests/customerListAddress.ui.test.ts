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

  it("replaces type and property count with the customer's tags", () => {
    const headerStart = customersPage.indexOf("<TableHeader>");
    const headerEnd = customersPage.indexOf("</TableHeader>", headerStart);
    const headers = customersPage.slice(headerStart, headerEnd);

    expect(headers).toContain("<TableHead>Contact</TableHead>");
    expect(headers).toContain("<TableHead>Tags</TableHead>");
    expect(headers).not.toContain("<TableHead>Type</TableHead>");
    expect(headers).not.toContain("<TableHead>Properties</TableHead>");
    expect(headers.indexOf("<TableHead>Tags</TableHead>")).toBeGreaterThan(headers.indexOf("<TableHead>Contact</TableHead>"));
    expect(customersPage).toContain("data-testid={`text-customer-tags-${customer.id}`}");
    expect(customersPage).not.toContain("customer.propertyCount || 0");
  });
});
