import { describe, expect, it } from "vitest";
import {
  carryUnknownDraftFields,
  fieldLabel,
  looksLikeImage,
  presentDraftReview,
} from "./aiDraftReview";

describe("AI draft review presentation", () => {
  it("uses record names, readable labels, and before and after values for edits", () => {
    const review = presentDraftReview({
      kind: "customer_update",
      targetId: 2,
      payload: {
        customerId: 2,
        name: "Pat Rivera",
        phone: "555-0142",
        notes: "Gate on the left",
        before: { name: "Pat Rivera", phone: "555-0100", notes: "Gate on the left", email: "pat@example.com" },
      },
    });
    expect(review.summary).toBe("Change Pat Rivera");
    expect(review.items[0]?.recordName).toBe("Pat Rivera");
    const phone = review.items[0]?.fields.find((field) => field.key === "phone");
    expect(phone).toMatchObject({ label: "Phone", before: "555-0100", after: "555-0142", changed: true });
    expect(review.items[0]?.fields.some((field) => field.key === "notes")).toBe(false);
    expect(review.items[0]?.unchangedCount).toBeGreaterThan(0);
  });

  it("flags a record that changed after the draft was made", () => {
    const review = presentDraftReview({
      kind: "area_change",
      targetId: 12,
      payload: {
        area: "inventory",
        recordId: 12,
        name: "Male Adapter",
        quantity: 8,
        before: { name: "Male Adapter", quantity: 4 },
      },
    }, new Map([["12", { name: "Male Adapter", quantity: 6 }]]));
    expect(review.items[0]?.stale).toBe(true);
    expect(review.items[0]?.staleNote).toMatch(/changed after the draft/);
  });

  it("summarizes a bulk add and keeps a new inventory field, including a photo", () => {
    const review = presentDraftReview({
      kind: "bulk",
      payload: {
        area: "inventory",
        changes: [
          {
            kind: "area_change",
            targetId: null,
            recordName: "Male Adapter",
            payload: { area: "inventory", name: "Male Adapter", sku: "MA-34", photoUrl: "https://cdn.example.com/parts/ma-34.jpg" },
          },
          {
            kind: "area_change",
            targetId: null,
            recordName: "Female Adapter",
            payload: { area: "inventory", name: "Female Adapter", sku: "FA-34" },
          },
        ],
      },
    });
    expect(review.bulk).toBe(true);
    expect(review.summary).toBe("Add 2 inventory items");
    expect(review.items).toHaveLength(2);
    const photo = review.items[0]?.fields.find((field) => field.key === "photoUrl");
    expect(photo).toMatchObject({ label: "Photo", image: true, after: "https://cdn.example.com/parts/ma-34.jpg" });
    expect(fieldLabel("scheduleRating")).toBe("Schedule rating");
    expect(looksLikeImage("binLocation", "A3")).toBe(false);
  });

  it("carries unknown inventory fields through without copying secrets or control keys", () => {
    const carried = carryUnknownDraftFields(
      { area: "inventory", name: "Male Adapter", sku: "MA-34" },
      { name: "Male Adapter", photoUrl: "https://cdn.example.com/parts/ma-34.jpg", action: "create", password: "nope", binLocation: "A3" },
    );
    expect(carried.photoUrl).toBe("https://cdn.example.com/parts/ma-34.jpg");
    expect(carried.binLocation).toBe("A3");
    expect(carried.password).toBeUndefined();
    expect(carried.action).toBeUndefined();
  });
});
