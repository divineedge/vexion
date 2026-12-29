import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const propertyPage = readFileSync(new URL("../src/pages/property-detail.tsx", import.meta.url), "utf8");
const propertiesPage = readFileSync(new URL("../src/pages/properties.tsx", import.meta.url), "utf8");

describe("property tags", () => {
  it("shows a tags section staff can edit on the property page", () => {
    expect(propertyPage).toContain('data-testid="property-tags-card"');
    expect(propertyPage).toContain('data-testid="property-tags-edit"');
    expect(propertyPage).toContain('data-testid="property-tags-save"');
    expect(propertyPage).toContain("attachSettingsTags");
    expect(propertyPage).toContain("toggleLibraryTag");
  });

  it("shows property tags on the properties list", () => {
    const headerStart = propertiesPage.indexOf("<TableHeader>");
    const headerEnd = propertiesPage.indexOf("</TableHeader>", headerStart);
    const headers = propertiesPage.slice(headerStart, headerEnd);
    expect(headers).toContain("<TableHead>Tags</TableHead>");
    expect(propertiesPage).toContain("data-testid={`text-property-tags-${property.id}`}");
  });
});
