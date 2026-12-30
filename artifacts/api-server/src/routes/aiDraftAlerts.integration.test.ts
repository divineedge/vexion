import { createHash, randomBytes } from "node:crypto";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  aiEmployeeDraftsTable,
  db,
  pool,
  staffSessionsTable,
  tenantsTable,
  usersTable,
} from "@workspace/db";
import { eq } from "drizzle-orm";
import { installAdditiveSettingsSchema } from "../lib/schemaSafety";
import { saveDraft } from "../lib/aiEmployeeDrafts";
import staffAlertsRouter from "./staffAlerts";
import aiRouter from "./aiEmployees";
import hubRouter from "./aiEmployeeHub";
import { requireVerifiedStaff } from "../lib/verifiedStaff";

const RUN = !!process.env.DATABASE_URL;
const hash = (token: string) => createHash("sha256").update(token).digest("hex");

describe.skipIf(!RUN)("AI draft staff alerts", () => {
  const app = express();
  app.use(express.json());
  app.use(requireVerifiedStaff);
  app.use(staffAlertsRouter);
  app.use(aiRouter);
  app.use(hubRouter);

  let tenant = 0;
  let otherTenant = 0;
  let ownerToken = "";
  let managerToken = "";
  let techToken = "";
  let otherToken = "";
  let employee = 0;
  const suffix = randomBytes(3).toString("hex");

  async function session(tenantId: number, role: string, label: string) {
    const [user] = await db.insert(usersTable).values({
      tenantId, role, name: label, passwordHash: "mock",
      email: `draft-alert-${label}-${suffix}@example.invalid`,
    }).returning({ id: usersTable.id });
    const token = `draft-alert-${tenantId}-${user.id}-${randomBytes(6).toString("hex")}`;
    await db.insert(staffSessionsTable).values({
      tenantId, userId: user.id, tokenHash: hash(token), expiresAt: new Date(Date.now() + 3_600_000),
    });
    return { id: user.id, token };
  }

  beforeAll(async () => {
    await installAdditiveSettingsSchema();
    tenant = (await db.insert(tenantsTable).values({ name: `Draft alerts ${suffix}` }).returning())[0].id;
    otherTenant = (await db.insert(tenantsTable).values({ name: `Other drafts ${suffix}` }).returning())[0].id;
    ownerToken = (await session(tenant, "company_owner", "Owner")).token;
    managerToken = (await session(tenant, "department_manager", "Dept")).token;
    techToken = (await session(tenant, "technician", "Tech")).token;
    otherToken = (await session(otherTenant, "company_owner", "Other")).token;
    employee = (await db.insert(usersTable).values({
      tenantId: tenant, role: "ai_employee", name: "Draft Bot", passwordHash: "mock",
      email: `draft-bot-${suffix}@example.invalid`,
    }).returning())[0].id;
  });

  afterAll(async () => {
    await db.delete(aiEmployeeDraftsTable).where(eq(aiEmployeeDraftsTable.tenantId, tenant));
    await pool.end();
  });

  it("alerts owners and managers, groups drafts, stays tenant isolated, and clears on approve or reject", async () => {
    const first = await saveDraft({
      tenantId: tenant,
      employeeId: employee,
      kind: "customer",
      payload: { name: "Pat Lee", email: `pat-${suffix}@example.invalid`, phone: "555-0144", recordKind: "customer" },
      targetId: null,
      forcePending: true,
    });
    expect(first.status).toBe("pending");

    const owner = await request(app).get("/staff-alerts").set("x-staff-session", ownerToken);
    expect(owner.status).toBe(200);
    const alert = owner.body.alerts.find((row: { source: string }) => row.source === "ai_draft");
    expect(alert.sourceId).toBe(first.id);
    expect(alert.title).toContain("Pat Lee");
    expect(alert.href).toBe(`/ai-employees?tab=drafts&draftId=${first.id}`);
    expect(owner.body.aiDraftAlertPopup).toBe(true);

    const manager = await request(app).get("/staff-alerts").set("x-staff-session", managerToken);
    expect(manager.body.alerts.some((row: { source: string }) => row.source === "ai_draft")).toBe(true);

    const tech = await request(app).get("/staff-alerts").set("x-staff-session", techToken);
    expect(tech.body.alerts.some((row: { source: string }) => row.source === "ai_draft")).toBe(false);

    const other = await request(app).get("/staff-alerts").set("x-staff-session", otherToken);
    expect(other.body.alerts.some((row: { source: string }) => row.source === "ai_draft")).toBe(false);

    const second = await saveDraft({
      tenantId: tenant,
      employeeId: employee,
      kind: "service_create",
      payload: { name: "Aeration Draft", basePrice: 40 },
      targetId: null,
      forcePending: true,
    });
    const grouped = await request(app).get("/staff-alerts").set("x-staff-session", ownerToken);
    const groupedAlerts = grouped.body.alerts.filter((row: { source: string }) => row.source === "ai_draft");
    expect(groupedAlerts).toHaveLength(1);
    expect(groupedAlerts[0].title).toBe("2 AI employee drafts waiting for review");
    expect(groupedAlerts[0].sourceId).toBe(second.id);

    const handled = await request(app).post("/staff-alerts/handle").set("x-staff-session", ownerToken)
      .send({ source: "ai_draft", sourceId: second.id });
    expect(handled.status).toBe(409);

    const pref = await request(app).patch("/staff-alerts/preferences").set("x-staff-session", ownerToken)
      .send({ aiDraftAlertPopup: false });
    expect(pref.status).toBe(200);
    expect(pref.body.aiDraftAlertPopup).toBe(false);
    expect((await request(app).get("/staff-alerts").set("x-staff-session", ownerToken)).body.aiDraftAlertPopup).toBe(false);
    expect((await request(app).patch("/staff-alerts/preferences").set("x-staff-session", techToken)
      .send({ aiDraftAlertPopup: false })).status).toBe(403);

    const approved = await request(app).post(`/ai-employee-drafts/${second.id}/convert`).set("x-staff-session", ownerToken);
    expect(approved.status).toBe(200);
    const afterApprove = await request(app).get("/staff-alerts").set("x-staff-session", ownerToken);
    const remaining = afterApprove.body.alerts.find((row: { source: string }) => row.source === "ai_draft");
    expect(remaining.sourceId).toBe(first.id);
    expect(remaining.title).toContain("Pat Lee");

    const rejected = await request(app).post(`/ai-employee-drafts/${first.id}/reject`).set("x-staff-session", ownerToken);
    expect(rejected.status).toBe(200);
    const cleared = await request(app).get("/staff-alerts").set("x-staff-session", ownerToken);
    expect(cleared.body.alerts.some((row: { source: string }) => row.source === "ai_draft")).toBe(false);
  });
});
