import { describe, expect, it } from "vitest";
import { applyReviewUpdates, parseReviewChannel, reviewEditChange } from "./customerReviews";
import type { customersTable } from "@workspace/db";

const existing = {
  googleReviewLeft: false,
  googleReviewLeftAt: null,
  facebookReviewLeft: false,
  facebookReviewLeftAt: null,
  lastReviewRequestSentAt: null,
  lastReviewRequestChannel: null,
} as typeof customersTable.$inferSelect;

describe("customer review updates", () => {
  it("sets the date when staff checks a review box", () => {
    const result = applyReviewUpdates({ googleReviewLeft: true }, existing);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.updates.googleReviewLeft).toBe(true);
    expect(result.updates.googleReviewLeftAt).toBeInstanceOf(Date);
  });

  it("clears the date when staff unchecks a review box", () => {
    const result = applyReviewUpdates({ facebookReviewLeft: false }, {
      ...existing, facebookReviewLeft: true, facebookReviewLeftAt: new Date("2026-12-01T12:00:00.000Z"),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.updates.facebookReviewLeft).toBe(false);
    expect(result.updates.facebookReviewLeftAt).toBeNull();
  });

  it("accepts email or SMS for the last review request", () => {
    expect(parseReviewChannel("sms")).toBe("sms");
    expect(parseReviewChannel("email")).toBe("email");
    expect(applyReviewUpdates({ lastReviewRequestChannel: "fax" }, existing).ok).toBe(false);
  });

  it("accepts only the customer review fields", () => {
    const allowed = reviewEditChange({ googleReviewLeft: true, lastReviewRequestChannel: "sms" });
    expect(allowed.ok).toBe(true);
    expect(reviewEditChange({ googleReviewLeft: true, company: "Other Co" }).ok).toBe(false);
    expect(reviewEditChange({ name: "Pat" }).ok).toBe(false);
    expect(reviewEditChange({}).ok).toBe(false);
  });
});
