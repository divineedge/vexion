import { describe, expect, it } from "vitest";
import { groupPendingDraftAlerts } from "./aiDraftAlerts";

describe("AI draft staff alerts", () => {
  it("groups many pending drafts into one banner alert", () => {
    expect(groupPendingDraftAlerts([])).toBeNull();
    const one = groupPendingDraftAlerts([{
      id: 9,
      kind: "customer",
      payload: { name: "Pat Lee" },
      createdAt: new Date("2026-12-30T18:00:00Z"),
    }]);
    expect(one?.title).toBe("Add customer Pat Lee");
    expect(one?.href).toBe("/ai-employees?tab=drafts&draftId=9");
    expect(one?.sourceId).toBe(9);
    expect(one?.draftCount).toBe(1);
    expect(one?.draftKind).toBe("customer");

    const measured = groupPendingDraftAlerts([{
      id: 21,
      kind: "property_measurement",
      payload: { name: "10 Main St" },
      createdAt: new Date("2026-12-30T18:00:00Z"),
    }]);
    expect(measured?.title).toBe("Review property measurements for 10 Main St");
    expect(measured?.href).toBe("/ai-employees?tab=drafts&draftId=21");
    expect(measured?.handleHint).toContain("measurements on the map");
    expect(measured?.draftKind).toBe("property_measurement");

    const bulk = groupPendingDraftAlerts([{
      id: 30,
      kind: "bulk",
      payload: { summary: "Add 2 inventory items", changes: [{}, {}] },
      createdAt: new Date("2026-12-30T18:00:00Z"),
    }]);
    expect(bulk?.title).toBe("Add 2 inventory items");
    expect(bulk?.draftCount).toBe(1);

    const many = groupPendingDraftAlerts([
      { id: 12, kind: "invoice", payload: {}, createdAt: new Date("2026-12-30T19:00:00Z") },
      { id: 11, kind: "lead", payload: { name: "Sam" }, createdAt: new Date("2026-12-30T18:30:00Z") },
    ]);
    expect(many?.title).toBe("2 AI employee drafts waiting for review");
    expect(many?.href).toBe("/ai-employees?tab=drafts");
    expect(many?.sourceId).toBe(12);
    expect(many?.draftCount).toBe(2);
  });
});
