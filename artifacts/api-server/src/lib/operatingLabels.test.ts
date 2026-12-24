import { describe, expect, it } from "vitest";
import { resolvedLabels, sanitizeCustomLabels, sanitizeHiddenItems } from "./operatingLabels";

describe("operating labels", () => {
  it("keeps only known hide keys and drops trademarked custom labels", () => {
    expect(sanitizeHiddenItems(["meetings", "yearlyCheckup", "nope", "meetings"])).toEqual(["meetings", "yearlyCheckup"]);
    expect(sanitizeCustomLabels({ meetings: "Weekly huddle", issues: "Rocks", coreValues: "Values" })).toEqual({
      meetings: "Weekly huddle",
      coreValues: "Values",
    });
  });

  it("uses default labels when custom labels are hidden", () => {
    const labels = resolvedLabels({ meetings: "Weekly huddle" }, ["customLabels"]);
    expect(labels.meetings).toBe("Meetings");
    expect(labels.quarterPriorities).toBe("Quarter priorities");
  });
});
