import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const examples = readFileSync(new URL("../src/components/settings/AiEmployeeCredentials.tsx", import.meta.url), "utf8");

describe("AI employee draft examples", () => {
  it("shows list, status, and withdraw requests beside the bot address", () => {
    expect(examples).toContain("ai-employee-draft-examples");
    expect(examples).toContain('{"area":"drafts","mode":"view"}');
    expect(examples).toContain('{"area":"drafts","mode":"view","change":{"status":"pending"}}');
    expect(examples).toContain('{"area":"drafts","mode":"view","change":{"status":"approved"}}');
    expect(examples).toContain('{"area":"drafts","mode":"view","change":{"status":"rejected"}}');
    expect(examples).toContain('{"area":"drafts","mode":"view","recordId":12}');
    expect(examples).toContain('{"area":"drafts","mode":"edit","recordId":12,"change":{"action":"withdraw"}}');
    expect(examples).toContain("/drafts?status=pending");
    expect(examples).toContain("No extra page grant");
  });
});
