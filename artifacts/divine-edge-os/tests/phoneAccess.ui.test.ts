import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const examples = readFileSync(new URL("../src/components/settings/AiEmployeeCredentials.tsx", import.meta.url), "utf8");

describe("AI phone access office screens", () => {
  it("shows customer and lead phone requests next to the bot address", () => {
    expect(examples).toContain("ai-employee-phone-access-examples");
    expect(examples).toContain('{"area":"leads","mode":"view"}');
    expect(examples).toContain('{"area":"leads","mode":"view","recordId":2}');
    expect(examples).toContain('"phone":"555-0142"');
    expect(examples).toContain('"secondaryPhone":"555-0101"');
    expect(examples).toContain("Customer and lead lists and records include phone and secondaryPhone");
  });
});
