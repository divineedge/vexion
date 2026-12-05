import { describe, expect, it } from "vitest";
import { adAssignmentError, adChoiceLabel, adSourceValue, detectAdFile, parseAdSource } from "./adSource";

describe("ad source choices", () => {
  it("stores an ad on the existing source value", () => {
    expect(adSourceValue(12)).toBe("ad:12");
    expect(parseAdSource("ad:12")).toBe(12);
    expect(parseAdSource("Google")).toBeNull();
    expect(parseAdSource("ad:0")).toBeNull();
  });

  it("keeps an archived ad on the customer who already has it", () => {
    expect(adAssignmentError("ad:4", { status: "archived" }, "ad:4")).toBeNull();
    expect(adAssignmentError("ad:4", { status: "archived" }, "Word of Mouth")).toBe("That ad is archived. Choose an active ad.");
    expect(adAssignmentError("ad:4", { status: "active" }, null)).toBeNull();
    expect(adAssignmentError("ad:9", null, null)).toBe("Choose an ad from this business");
  });

  it("labels the platform and the ad name", () => {
    expect(adChoiceLabel({ platform: "google", name: "Spring lawn" })).toBe("Google ad · Spring lawn");
    expect(adChoiceLabel({ platform: "facebook", name: "Spring lawn" })).toBe("Facebook ad · Spring lawn");
  });

  it("accepts a PDF or JPG and rejects other files", () => {
    expect(detectAdFile(Buffer.from("%PDF-1.4"))?.contentType).toBe("application/pdf");
    expect(detectAdFile(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))?.contentType).toBe("image/jpeg");
    expect(detectAdFile(Buffer.from("hello"))).toBeNull();
  });
});
