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
    expect(fieldLabel("scheduleRating")).toBe("Schedule");
    expect(fieldLabel("markupPct")).toBe("Markup");
    expect(looksLikeImage("binLocation", "A3")).toBe(false);
  });

  it("hides inventory ids and shows size and type names on a create draft", () => {
    const review = presentDraftReview({
      kind: "area_change",
      payload: {
        area: "inventory",
        name: "RPZ Backflow",
        size: '1"',
        sizeId: 2,
        type: "Backflow Preventor",
        typeId: 12,
        vendorId: 4,
        vendorName: "SiteOne",
        material: "Brass",
        photoUrl: "/objects/rpz.png",
        quantity: 1,
      },
    });
    const keys = review.items[0]?.fields.map((field) => field.key) ?? [];
    expect(keys).toContain("size");
    expect(keys).toContain("type");
    expect(keys).toContain("vendor");
    expect(keys).not.toContain("sizeId");
    expect(keys).not.toContain("typeId");
    expect(keys).not.toContain("vendorId");
    expect(keys).not.toContain("area");
    expect(review.items[0]?.fields.find((field) => field.key === "size")?.after).toBe('1"');
    expect(review.items[0]?.fields.find((field) => field.key === "type")?.after).toBe("Backflow Preventor");
    expect(review.items[0]?.fields.find((field) => field.key === "vendor")?.after).toBe("SiteOne");
    expect(review.items[0]?.fields.find((field) => field.key === "photoUrl")).toMatchObject({ image: true, label: "Photo" });
    expect(review.items[0]?.payload.sizeId).toBe(2);
  });

  it("shows an inventory edit as the old name to the new name", () => {
    const review = presentDraftReview({
      kind: "area_change",
      targetId: 12,
      payload: {
        area: "inventory",
        recordId: 12,
        name: "Male Adapter",
        type: "Adaptor",
        typeName: "Adaptor",
        typeId: 8,
        size: '3/4"',
        sizeId: 3,
        before: { name: "Male Adapter", typeName: "Fitting", typeId: 7, sizeName: '3/4"', sizeId: 3 },
      },
    });
    const type = review.items[0]?.fields.find((field) => field.key === "type");
    expect(type).toMatchObject({ label: "Type", before: "Fitting", after: "Adaptor", changed: true });
    expect(review.items[0]?.fields.some((field) => field.key === "size")).toBe(false);
    expect(review.items[0]?.fields.some((field) => field.key === "typeId")).toBe(false);
  });

  it("shows a link draft as the line description and inventory item name", () => {
    const review = presentDraftReview({
      kind: "area_change",
      payload: {
        area: "invoiceIntake",
        action: "link_inventory",
        invoiceId: "11111111-1111-4111-8111-111111111111",
        lineId: "22222222-2222-4222-8222-222222222222",
        inventoryItemId: 44,
        lineDescription: "RPZ rebuild kit",
        inventoryItemName: "RPZ Backflow",
        name: "INV-100",
      },
    });
    expect(review.summary).toBe("Link RPZ rebuild kit to RPZ Backflow");
    expect(review.items[0]?.fields.find((field) => field.key === "line")?.after).toBe("RPZ rebuild kit");
    expect(review.items[0]?.fields.find((field) => field.key === "inventoryItem")?.after).toBe("RPZ Backflow");
    expect(review.items[0]?.fields.find((field) => field.key === "invoiceNumber")?.after).toBe("INV-100");
    expect(review.items[0]?.fields.some((field) => field.key === "name")).toBe(false);
    expect(review.items[0]?.fields.some((field) => /Id$/.test(field.key))).toBe(false);
  });

  it("hides empty create fields", () => {
    const review = presentDraftReview({
      kind: "area_change",
      payload: { area: "inventory", name: "Washer", sku: "W-1", material: "", category: null },
    });
    const keys = review.items[0]?.fields.map((field) => field.key) ?? [];
    expect(keys).toEqual(["name", "sku"]);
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
