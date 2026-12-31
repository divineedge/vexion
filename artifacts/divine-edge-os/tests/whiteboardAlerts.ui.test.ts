import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const popup = readFileSync(new URL("../src/components/layout/StaffAlertPopup.tsx", import.meta.url), "utf8");

describe("whiteboard staff alerts", () => {
  it("keeps the top banner and opens the note instead of the Needs attention popup", () => {
    expect(popup).toContain("staff-alert-banner");
    expect(popup).toContain("alert.source !== 'whiteboard'");
    expect(popup).toContain("current.source === 'ai_draft' || current.source === 'whiteboard'");
    expect(popup).toContain("setLocation(current.href)");
    expect(popup).toContain("setPopupOpen(true)");
  });
});
