import { describe, expect, it } from "vitest";
import { attachSettingsTags, libraryTagSelected, tagMatchKey, toggleLibraryTag } from "../src/lib/customerTags";

describe("customer tag picker", () => {
  it("matches a settings tag ignoring case and extra spaces", () => {
    expect(tagMatchKey("  Commercial ")).toBe("commercial");
    expect(libraryTagSelected([" commercial ", "Walk-in"], "Commercial")).toBe(true);
    expect(libraryTagSelected(["Walk-in"], "Commercial")).toBe(false);
  });

  it("toggles the settings name and leaves an older label in place", () => {
    expect(toggleLibraryTag(["walk-in"], "Commercial")).toEqual(["walk-in", "Commercial"]);
    expect(toggleLibraryTag([" commercial ", "walk-in"], "Commercial")).toEqual(["walk-in"]);
    expect(attachSettingsTags([" commercial ", "Commercial", "walk-in"], ["Commercial"])).toEqual(["Commercial", "walk-in"]);
  });
});
