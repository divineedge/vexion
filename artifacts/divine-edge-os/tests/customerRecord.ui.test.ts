import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const examples = readFileSync(new URL("../src/components/settings/AiEmployeeCredentials.tsx", import.meta.url), "utf8");

describe("AI customer record office screens", () => {
  it("shows the bot customer record requests next to the bot address", () => {
    expect(examples).toContain("ai-employee-customer-record-examples");
    expect(examples).toContain('{"area":"customers","mode":"view","recordId":2}');
    expect(examples).toContain("secondaryPhone");
    expect(examples).toContain("staffNote");
    expect(examples).toContain("Related tabs appear when those grants are on");
    expect(examples).toContain("Portal passwords, tokens, and payment credentials stay off");
  });
});
