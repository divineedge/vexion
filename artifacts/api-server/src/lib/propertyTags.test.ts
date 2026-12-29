import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PROPERTY_TAG_SCHEMA_SQL, REWRITE_PROPERTY_TAG_LABELS_SQL } from "./propertyTagSchema";
import { attachSettingsTags, reconcileCustomerTags } from "./customerTags";

describe("property tags", () => {
  it("stores a matching settings tag and keeps an older property label", () => {
    expect(attachSettingsTags(
      ["  commercial ", "Commercial", "Gate code", "  "],
      ["Commercial"],
    )).toEqual(["Commercial", "Gate code"]);

    expect(reconcileCustomerTags({
      incoming: [" commercial ", "Gate code"],
      libraryNames: ["Commercial"],
      preserved: ["gate code"],
    })).toEqual({ ok: true, tags: ["Commercial", "gate code"] });

    expect(reconcileCustomerTags({
      incoming: ["Comercial"],
      libraryNames: ["Commercial"],
    })).toEqual({ ok: false, error: expect.stringContaining("Comercial") });
  });

  it("adds the property tags column without deleting property rows", () => {
    const migration = readFileSync(new URL("../../../../lib/db/drizzle/0138_property_tags.sql", import.meta.url), "utf8");
    const startup = readFileSync(new URL("./schemaSafety.ts", import.meta.url), "utf8");
    const compact = (sql: string) => sql.replace(/\s+/g, " ").trim();
    const file = compact(migration);
    for (const statement of PROPERTY_TAG_SCHEMA_SQL) expect(file).toContain(compact(statement));
    expect(startup).toContain("PROPERTY_TAG_SCHEMA_SQL");
    expect(migration).toContain("ADD COLUMN IF NOT EXISTS tags");
    expect(migration).not.toMatch(/DELETE\s+FROM\s+properties/i);
    expect(migration).not.toMatch(/\bDROP\s+(TABLE|COLUMN)\b/i);
    expect(REWRITE_PROPERTY_TAG_LABELS_SQL).toContain("UPDATE properties");
    expect(REWRITE_PROPERTY_TAG_LABELS_SQL).toContain("tenant_id = $1");
    expect(REWRITE_PROPERTY_TAG_LABELS_SQL).not.toMatch(/DELETE\s+FROM\s+properties/i);
  });
});
