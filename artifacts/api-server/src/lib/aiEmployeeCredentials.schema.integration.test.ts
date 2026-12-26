import { randomBytes } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { db, ensureAiEmployeeAccessSchema, pool, tenantsTable, usersTable } from "@workspace/db";
import { issueAiEmployeeCredentials } from "./aiEmployeeCredentials";

const RUN = !!process.env.DATABASE_URL;

describe.skipIf(!RUN)("AI employee credentials after missing area_access", () => {
  afterAll(async () => {
    await ensureAiEmployeeAccessSchema();
  });

  it("creates codes when area_access is missing and employee_id is present", async () => {
    await ensureAiEmployeeAccessSchema();
    const suffix = randomBytes(4).toString("hex");
    const [tenant] = await db.insert(tenantsTable).values({ name: `Area access ${suffix}` }).returning();
    const [owner] = await db.insert(usersTable).values({
      tenantId: tenant.id, role: "company_owner", name: "owner", email: `owner-area-${suffix}@example.invalid`, passwordHash: "mock",
    }).returning();
    const [employee] = await db.insert(usersTable).values({
      tenantId: tenant.id, role: "ai_employee", name: "Bookkeeper", email: `bookkeeper-area-${suffix}@ai.invalid`, passwordHash: "mock", isActive: true,
    }).returning();

    await pool.query(`ALTER TABLE external_connections DROP COLUMN IF EXISTS area_access`);
    const missing = await pool.query(
      `SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'external_connections' AND column_name = 'area_access'`,
    );
    expect(missing.rowCount).toBe(0);

    const issued = await issueAiEmployeeCredentials({
      tenantId: tenant.id, employeeId: employee.id, createdByUserId: owner.id, employeeName: employee.name,
    });
    expect(issued.apiCode).toMatch(/^eac_/);
    expect(issued.accessCode).toMatch(/^aea_/);
    expect(issued.active).toBe(true);

    const restored = await pool.query(
      `SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'external_connections' AND column_name = 'area_access'`,
    );
    expect(restored.rowCount).toBe(1);
  });
});
