import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const history = readFileSync(new URL("../src/pages/vendor-invoice-history.tsx", import.meta.url), "utf8");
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
  });
});
