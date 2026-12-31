import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const history = readFileSync(new URL("../src/pages/vendor-invoice-history.tsx", import.meta.url), "utf8");
const processPage = readFileSync(new URL("../src/pages/vendor-documents.tsx", import.meta.url), "utf8");
const picker = readFileSync(new URL("../src/components/inventory/InvoiceInventoryPicker.tsx", import.meta.url), "utf8");
const createDialog = readFileSync(new URL("../src/components/inventory/InvoiceInventoryCreateDialog.tsx", import.meta.url), "utf8");
const nav = readFileSync(new URL("../src/components/layout/navConfig.ts", import.meta.url), "utf8");
const examples = readFileSync(new URL("../src/components/settings/AiEmployeeCredentials.tsx", import.meta.url), "utf8");
const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");

describe("invoice intake history", () => {
  it("adds a history screen with the uploaded invoice columns", () => {
    expect(nav).toContain("href: '/vendors/documents'");
    expect(app).toContain('path="/vendors/documents"');
    expect(history).toContain("Date uploaded");
    expect(history).toContain("Imported into inventory");
    expect(history).toContain("Due date");
    expect(history).toContain("Overdue only");
    expect(history).toContain("history-terms");
    expect(history).toContain("Flagged duplicate");
    expect(history).toContain("invoice-delete-confirm");
    expect(history).toContain("already pulled into inventory");
  });

  it("shows the bot invoice history requests next to the bot address", () => {
    expect(examples).toContain('{"area":"invoiceIntake","mode":"view"}');
    expect(examples).toContain('{"area":"invoiceIntake","mode":"view","change":{"page":1,"limit":50}}');
    expect(examples).toContain('{"area":"invoiceIntake","mode":"edit","recordId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","change":{"action":"archive"}}');
    expect(examples).toContain("invoiceId");
    expect(examples).toContain('{"area":"invoiceIntake","mode":"edit","change":{"invoiceId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","action":"create_receipt"}}');
    expect(examples).toContain("create_inventory_part");
    expect(examples).toContain('"overdue":true');
    expect(examples).toContain('"terms":"Net 30"');
    expect(history).toContain("Add as new inventory part");
    expect(history).toContain("Mark receipt received");
    expect(history).toContain("queue', 'history'");
    expect(history).toContain("does not add stock");
    expect(history).toContain("history-destination-");
    expect(processPage).toContain("invoice-intake-queue");
    expect(processPage).toContain("Save classification");
    expect(processPage).toContain("Create inventory receipt");
    expect(processPage).toContain("queue=intake");
    expect(examples).toContain('"kind":"inventory"');
    expect(examples).toContain("link_inventory");
  });

  it("lets staff search any inventory part and find invoices by the linked item", () => {
    expect(picker).toContain("/api/vendor-documents/inventory-search");
    expect(picker).toContain("Search name, SKU, category, type, size, or vendor");
    expect(processPage).toContain("InvoiceInventoryPicker");
    expect(processPage).toContain("Add as new inventory part");
    expect(history).toContain("InvoiceInventoryPicker");
    expect(history).toContain("Search vendor, invoice number, or inventory item");
    expect(history).toContain("Add as new inventory part");
    expect(picker).toContain("Show more inventory");
    expect(picker).toContain("Create a new inventory part");
    expect(picker).toContain("Likely matches");
    expect(createDialog).toContain("invoice-create-type");
    expect(createDialog).toContain("invoice-create-category");
    expect(createDialog).toContain("invoice-create-coverage");
    expect(createDialog).toContain("Tax-inclusive unit cost");
    expect(createDialog).toContain('value="wt oz"');
    expect(createDialog).toContain("oz (fluid)");
    expect(createDialog).toContain("lineStockUnit");
    expect(createDialog).toContain('step="any"');
    expect(processPage).toContain('step="any"');
  });
});
