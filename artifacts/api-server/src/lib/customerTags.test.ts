import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CUSTOMER_TAG_SCHEMA_SQL, REWRITE_CUSTOMER_TAG_LABELS_SQL } from "./customerTagSchema";
import { attachSettingsTags, reconcileCustomerTags, slugify, tagMatchKey } from "./customerTags";

describe("customer tags", () => {
  it("treats case and extra spaces as the same settings tag", () => {
    expect(tagMatchKey("  Commercial  ")).toBe(tagMatchKey("commercial"));
    expect(tagMatchKey("VIP   Customer")).toBe("vip customer");
    expect(slugify("Commercial")).toBe(slugify("  commercial "));
    expect(slugify("VIP Customer")).toBe(slugify("vip-customer"));
  });

  it("attaches a matching free-text label and keeps every other label", () => {
    expect(attachSettingsTags(
      ["  commercial ", "Commercial", "Walk-in", "  "],
      ["Commercial"],
    )).toEqual(["Commercial", "Walk-in"]);
  });

  it("refuses a new spelling and keeps a label already on the customer", () => {
    expect(reconcileCustomerTags({
      incoming: [" commercial ", "Walk-in", "Comercial"],
      libraryNames: ["Commercial"],
      preserved: ["walk-in"],
    })).toEqual({ ok: false, error: expect.stringContaining("Comercial") });

    expect(reconcileCustomerTags({
      incoming: [" commercial ", "Walk-in"],
      libraryNames: ["Commercial"],
      preserved: ["walk-in"],
    })).toEqual({ ok: true, tags: ["Commercial", "walk-in"] });
  });

  it("keeps an imported label that is not in Settings", () => {
    expect(reconcileCustomerTags({
      incoming: [" seasonal ", "commercial"],
      libraryNames: ["Commercial"],
      keepUnlisted: true,
    })).toEqual({ ok: true, tags: ["seasonal", "Commercial"] });
  });

  it("adds the shared tag table without deleting customer rows", () => {
    const migration = readFileSync(new URL("../../../../lib/db/drizzle/0127_business_tags.sql", import.meta.url), "utf8");
    const startup = readFileSync(new URL("./schemaSafety.ts", import.meta.url), "utf8");
    const compact = (sql: string) => sql.replace(/\s+/g, " ").trim();
    const file = compact(migration);
    for (const statement of CUSTOMER_TAG_SCHEMA_SQL) expect(file).toContain(compact(statement));
    expect(startup).toContain("CUSTOMER_TAG_SCHEMA_SQL");
    expect(migration).toContain("CREATE TABLE IF NOT EXISTS business_tags");
    expect(migration).toContain("ADD COLUMN IF NOT EXISTS tags");
    expect(migration).not.toMatch(/DELETE\s+FROM\s+customers/i);
    expect(migration).not.toMatch(/\bDROP\s+(TABLE|COLUMN)\b/i);
    expect(REWRITE_CUSTOMER_TAG_LABELS_SQL).toContain("UPDATE customers");
    expect(REWRITE_CUSTOMER_TAG_LABELS_SQL).not.toMatch(/DELETE\s+FROM\s+customers/i);
  });
});
