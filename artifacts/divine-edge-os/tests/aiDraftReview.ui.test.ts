import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const review = readFileSync(new URL("../src/components/ai/AiDraftReview.tsx", import.meta.url), "utf8");
const hub = readFileSync(new URL("../src/pages/ai-employees-hub.tsx", import.meta.url), "utf8");
const tasks = readFileSync(new URL("../src/pages/tasks.tsx", import.meta.url), "utf8");
const help = readFileSync(new URL("../src/components/settings/AiPermissionHelp.tsx", import.meta.url), "utf8");
const examples = readFileSync(new URL("../src/components/settings/AiEmployeeCredentials.tsx", import.meta.url), "utf8");

describe("AI draft review", () => {
  it("shows a scannable summary, bulk table, stars, and before and after values", () => {
    expect(review).toContain("★");
    expect(review).toContain(" to ");
    expect(review).toContain("unchanged fields hidden");
    expect(review).toContain("Approved");
    expect(review).toContain("isHiddenReviewField");
    expect(review).toContain("changed after the draft");
    expect(review).toContain("draft-bulk-table-");
    expect(review).toContain("Approve");
    expect(review).toContain("Reject");
    expect(review).toContain("field.image");
    expect(hub).toContain("AiDraftReviewCard");
    expect(hub).toContain("/api/ai-employee-drafts");
    expect(hub).toContain("/api/ai-hub");
    expect(tasks).toContain("AiDraftReviewCard");
    expect(review).toContain("MeasurementDraftReview");
  });

  it("documents bulk work where bots and staff discover the API", () => {
    expect(help).toContain("recordIds");
    expect(help).toContain("one draft");
    expect(examples).toContain('"changes":[{"name":"Male Adapter"');
    expect(examples).toContain('"recordIds":[12,15,18]');
    expect(examples).toContain("including a photo");
  });
});
