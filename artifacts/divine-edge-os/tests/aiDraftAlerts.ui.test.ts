import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const popup = readFileSync(new URL("../src/components/layout/StaffAlertPopup.tsx", import.meta.url), "utf8");
const settings = readFileSync(new URL("../src/pages/settings.tsx", import.meta.url), "utf8");
const settingCard = readFileSync(new URL("../src/components/settings/AiDraftAlertSetting.tsx", import.meta.url), "utf8");
const hub = readFileSync(new URL("../src/pages/ai-employees-hub.tsx", import.meta.url), "utf8");

describe("AI draft staff alerts", () => {
  it("shows a top banner and a popup with review, approve, and later", () => {
    expect(popup).toContain("ai_draft");
    expect(popup).toContain("staff-alert-approve");
    expect(popup).toContain("'Review'");
    expect(popup).toContain("'Later'");
    expect(popup).toContain("alert.source === 'ai_draft'");
    expect(popup).toContain("aiDraftAlertPopup");
  });

  it("lets the recipient turn the draft popup off in settings", () => {
    expect(settings).toContain("AiDraftAlertSetting");
    expect(settingCard).toContain("ai-draft-alert-popup");
    expect(settingCard).toContain("/api/staff-alerts/preferences");
  });

  it("opens the matching draft on the hub", () => {
    expect(hub).toContain("draftId");
    expect(hub).toContain("hub-draft-");
  });

  it("lets staff see and edit property measurement drafts on the map", () => {
    const review = readFileSync(new URL("../src/components/ai/MeasurementDraftReview.tsx", import.meta.url), "utf8");
    expect(hub).toContain("MeasurementDraftReview");
    expect(hub).toContain("property_measurement");
    expect(hub).toContain("hub-draft-reject-");
    expect(review).toContain("PropertySatelliteMap");
    expect(review).toContain("hub-draft-measurements-");
    expect(review).toContain("measurements: next, replace: true");
    expect(popup).toContain("Review measurements");
  });
});
