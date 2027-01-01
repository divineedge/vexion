import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const popup = readFileSync(new URL("../src/components/layout/StaffAlertPopup.tsx", import.meta.url), "utf8");
const settings = readFileSync(new URL("../src/pages/settings.tsx", import.meta.url), "utf8");
const hub = readFileSync(new URL("../src/pages/ai-employees-hub.tsx", import.meta.url), "utf8");
const tasks = readFileSync(new URL("../src/pages/tasks.tsx", import.meta.url), "utf8");

describe("AI draft staff alerts", () => {
  it("shows a top banner for drafts and does not open a draft popup", () => {
    expect(popup).toContain("ai_draft");
    expect(popup).toContain("staff-alert-banner");
    expect(popup).toContain("Review measurements");
    expect(popup).toContain("current.source === 'ai_draft'");
    expect(popup).toContain("setLocation(current.href)");
    expect(popup).not.toContain("staff-alert-approve");
    expect(popup).not.toContain("'Later'");
    expect(popup).not.toContain("aiDraftAlertPopup");
    expect(popup).not.toContain("staff-alert-draft-popup-setting");
  });

  it("does not keep a setting that only toggles the draft popup", () => {
    expect(settings).not.toContain("AiDraftAlertSetting");
    expect(existsSync(new URL("../src/components/settings/AiDraftAlertSetting.tsx", import.meta.url))).toBe(false);
  });

  it("opens the matching draft on the hub", () => {
    expect(hub).toContain("draftId");
    expect(hub).toContain("hub");
    expect(readFileSync(new URL("../src/components/ai/AiDraftReview.tsx", import.meta.url), "utf8")).toContain("draft-${draft.id}");
  });

  it("lets staff see and edit property measurement drafts on the map", () => {
    const review = readFileSync(new URL("../src/components/ai/MeasurementDraftReview.tsx", import.meta.url), "utf8");
    const draftReview = readFileSync(new URL("../src/components/ai/AiDraftReview.tsx", import.meta.url), "utf8");
    expect(draftReview).toContain("MeasurementDraftReview");
    expect(draftReview).toContain("property_measurement");
    expect(draftReview).toContain("draft-reject-");
    expect(hub).toContain("testPrefix=\"hub\"");
    expect(review).toContain("PropertySatelliteMap");
    expect(review).toContain("hub-draft-measurements-");
    expect(review).toContain("measurements: next, replace: true");
    expect(review).toContain("pinMove: 'location'");
    expect(review).toContain("onPinChange");
    expect(review).toContain("pendingPinRef");
    expect(review).not.toContain("lockLocation");
    expect(popup).toContain("Review measurements");
    expect(tasks).toContain("Review measurements");
  });
});
