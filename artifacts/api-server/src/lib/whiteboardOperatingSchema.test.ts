import { describe, expect, it } from "vitest";
import { WHITEBOARD_OPERATING_SQL, drizzleMigrationMatchesInlineSql } from "./whiteboardOperatingSchema";

describe("whiteboard operating schema", () => {
  it("keeps the bundled startup SQL aligned with the additive migration", () => {
    expect(drizzleMigrationMatchesInlineSql()).toBe(true);
  });

  it("only adds tables, columns, and indexes", () => {
    expect(WHITEBOARD_OPERATING_SQL).toMatch(/ALTER TABLE internal_tasks ADD COLUMN IF NOT EXISTS source text/);
    expect(WHITEBOARD_OPERATING_SQL).toMatch(/ALTER TABLE internal_tasks ADD COLUMN IF NOT EXISTS source_id integer/);
    expect(WHITEBOARD_OPERATING_SQL).toMatch(/CREATE TABLE IF NOT EXISTS operating_settings/);
    expect(WHITEBOARD_OPERATING_SQL).toMatch(/CREATE TABLE IF NOT EXISTS whiteboard_notes/);
    expect(WHITEBOARD_OPERATING_SQL).toMatch(/ADD COLUMN IF NOT EXISTS remind_group boolean NOT NULL DEFAULT true/);
    expect(WHITEBOARD_OPERATING_SQL).not.toMatch(/\b(DROP TABLE|DROP COLUMN|TRUNCATE)\b/i);
  });
});
