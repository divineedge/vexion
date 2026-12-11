/**
 * A company period stored on the tenant moves a lead or customer down one
 * stage when their last update is outside that window.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { pool } from "@workspace/db";
import { moveQuietEngagements } from "./engagementQuietScheduler";

const RUN = !!process.env.DATABASE_URL;

describe.sequential.skipIf(!RUN)("stage quiet period", () => {
  let tenantId = 0;
  const stamp = randomUUID().slice(0, 8);

  beforeAll(async () => {
    await pool.query(readFileSync(new URL("../../../../lib/db/drizzle/0122_customer_leads.sql", import.meta.url), "utf8"));
    await pool.query(readFileSync(new URL("../../../../lib/db/drizzle/0123_engagement_quiet.sql", import.meta.url), "utf8"));
    const tenant = await pool.query<{ id: number }>(
      `INSERT INTO tenants (name, engagement_quiet_amount, engagement_quiet_unit)
       VALUES ($1, 30, 'days') RETURNING id`,
      [`__stage_quiet_${stamp}`],
    );
    tenantId = tenant.rows[0].id;
  });

  afterAll(async () => {
    if (!tenantId) return;
    await pool.query(`DELETE FROM customers WHERE tenant_id = $1`, [tenantId]);
    await pool.query(`DELETE FROM tenants WHERE id = $1`, [tenantId]);
  });

  async function addPerson(name: string, kind: "lead" | "customer", engagement: string, updatedAt: Date) {
    const row = await pool.query<{ id: number }>(
      `INSERT INTO customers (tenant_id, name, email, phone, record_kind, engagement, updated_at)
       VALUES ($1, $2, $3, '555-0100', $4, $5, $6) RETURNING id`,
      [tenantId, name, `${name}-${stamp}@example.test`, kind, engagement, updatedAt],
    );
    return row.rows[0].id;
  }

  it("saves the company period and moves only a person past that window down one stage", async () => {
    const saved = await pool.query<{ engagement_quiet_amount: number; engagement_quiet_unit: string }>(
      `UPDATE tenants SET engagement_quiet_amount = 30, engagement_quiet_unit = 'days' WHERE id = $1
       RETURNING engagement_quiet_amount, engagement_quiet_unit`,
      [tenantId],
    );
    expect(saved.rows[0]).toEqual({ engagement_quiet_amount: 30, engagement_quiet_unit: "days" });

    const now = new Date("2026-12-11T15:00:00.000Z");
    const past = new Date("2026-11-01T15:00:00.000Z");
    const inside = new Date("2026-12-01T15:00:00.000Z");
    const activeId = await addPerson("Past Active", "customer", "active", past);
    const warmLeadId = await addPerson("Past Warm", "lead", "warm", past);
    const recentId = await addPerson("Just Updated", "customer", "active", inside);
    const coldId = await addPerson("Stays Cold", "lead", "cold", past);

    const moved = await moveQuietEngagements(tenantId, 30, "days", now);
    const byId = new Map(moved.map(row => [row.id, row.engagement]));
    expect(byId.get(activeId)).toBe("warm");
    expect(byId.get(warmLeadId)).toBe("cold");
    expect(byId.has(recentId)).toBe(false);
    expect(byId.has(coldId)).toBe(false);

    const stored = await pool.query<{ id: number; engagement: string }>(
      `SELECT id, engagement FROM customers WHERE tenant_id = $1 ORDER BY id`,
      [tenantId],
    );
    const stages = new Map(stored.rows.map(row => [row.id, row.engagement]));
    expect(stages.get(activeId)).toBe("warm");
    expect(stages.get(warmLeadId)).toBe("cold");
    expect(stages.get(recentId)).toBe("active");
    expect(stages.get(coldId)).toBe("cold");

    const again = await moveQuietEngagements(tenantId, 30, "days", now);
    expect(again.map(row => row.id)).not.toContain(activeId);
    const after = await pool.query<{ engagement: string }>(`SELECT engagement FROM customers WHERE id = $1`, [activeId]);
    expect(after.rows[0].engagement).toBe("warm");
  });

  it("does not move anyone while the setting is off, and a one-year window moves only an older person", async () => {
    const now = new Date("2026-12-11T15:00:00.000Z");
    const oldLead = await addPerson("Year Old Lead", "lead", "active", new Date("2024-12-11T15:00:00.000Z"));
    const recentCustomer = await addPerson("This Year", "customer", "warm", new Date("2026-06-01T15:00:00.000Z"));
    expect(await moveQuietEngagements(tenantId, null, "days", now)).toEqual([]);
    const stayed = await pool.query<{ engagement: string }>(`SELECT engagement FROM customers WHERE id = $1`, [oldLead]);
    expect(stayed.rows[0].engagement).toBe("active");

    await pool.query(`UPDATE tenants SET engagement_quiet_amount = 1, engagement_quiet_unit = 'years' WHERE id = $1`, [tenantId]);
    const moved = await moveQuietEngagements(tenantId, 1, "years", now);
    const byId = new Map(moved.map(row => [row.id, row.engagement]));
    expect(byId.get(oldLead)).toBe("warm");
    expect(byId.has(recentCustomer)).toBe(false);
  });
});
