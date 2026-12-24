import { readFile } from "node:fs/promises";
import { pool } from "@workspace/db";
import { logger } from "./logger";

export async function installWhiteboardOperatingSchema(): Promise<void> {
  const sql = await readFile(new URL("../../../../lib/db/drizzle/0133_whiteboard_operating_system.sql", import.meta.url), "utf8");
  const statements = sql
    .split(";")
    .map((part) => part.replace(/--.*$/gm, "").trim())
    .filter(Boolean);
  for (const statement of statements) {
    try {
      await pool.query(statement);
    } catch (error) {
      logger.error({ err: error, statement }, "Whiteboard operating schema step failed. Existing rows were not rewritten.");
    }
  }
}
