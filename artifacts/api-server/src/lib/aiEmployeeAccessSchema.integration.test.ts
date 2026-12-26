import { afterAll, describe, expect, it } from "vitest";
import { ensureAiEmployeeAccessSchema, pool } from "@workspace/db";

const RUN = !!process.env.DATABASE_URL;

describe.skipIf(!RUN)("AI employee access schema ensure", () => {
  afterAll(async () => {
    await ensureAiEmployeeAccessSchema();
  });

  it("adds the employee credential column and table when they are missing", async () => {
    await pool.query(`DROP TABLE IF EXISTS ai_employee_access_codes`);
    await pool.query(`DROP INDEX IF EXISTS external_connections_employee_uidx`);
    await pool.query(`ALTER TABLE external_connections DROP COLUMN IF EXISTS employee_id`);

    const missingColumn = await pool.query(
      `SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'external_connections' AND column_name = 'employee_id'`,
    );
    expect(missingColumn.rowCount).toBe(0);
    const missingTable = await pool.query(`SELECT to_regclass('public.ai_employee_access_codes') AS oid`);
    expect(missingTable.rows[0]?.oid).toBeNull();

    await ensureAiEmployeeAccessSchema();

    const column = await pool.query(
      `SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'external_connections' AND column_name = 'employee_id'`,
    );
    expect(column.rowCount).toBe(1);
    const table = await pool.query(`SELECT to_regclass('public.ai_employee_access_codes') AS oid`);
    expect(table.rows[0]?.oid).toBeTruthy();
  });

  it("adds area_access when employee_id is already present", async () => {
    await ensureAiEmployeeAccessSchema();
    await pool.query(`ALTER TABLE external_connections DROP COLUMN IF EXISTS area_access`);

    const missing = await pool.query(
      `SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'external_connections' AND column_name = 'area_access'`,
    );
    expect(missing.rowCount).toBe(0);
    const employeeId = await pool.query(
      `SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'external_connections' AND column_name = 'employee_id'`,
    );
    expect(employeeId.rowCount).toBe(1);

    await ensureAiEmployeeAccessSchema();

    const restored = await pool.query(
      `SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'external_connections' AND column_name = 'area_access'`,
    );
    expect(restored.rowCount).toBe(1);
  });
});
