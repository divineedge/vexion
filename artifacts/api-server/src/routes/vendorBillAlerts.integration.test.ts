import { createHash, randomBytes, randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { db, pool, staffSessionsTable, tenantsTable, usersTable, vendorsTable } from "@workspace/db";
import { installAdditiveSettingsSchema } from "../lib/schemaSafety";
import { pushVendorBillAlerts } from "../lib/vendorBillAlerts";
import staffAlertsRouter from "./staffAlerts";
import operationsRouter from "./operationsDashboard";
import settingsRouter from "./settings";
import { requireVerifiedStaff } from "../lib/verifiedStaff";

const RUN = !!process.env.DATABASE_URL;
const hash = (token: string) => createHash("sha256").update(token).digest("hex");

describe.skipIf(!RUN)("vendor bill due alerts", () => {
  const app = express();
  app.use(express.json());
  app.use(requireVerifiedStaff);
  app.use(staffAlertsRouter);
  app.use(operationsRouter);
  app.use(settingsRouter);

  let tenant = 0;
  let otherTenant = 0;
  let ownerToken = "";
  let techToken = "";
  let otherToken = "";
  let invoiceId = "";
  const suffix = randomBytes(3).toString("hex");

  async function session(tenantId: number, role: string, label: string) {
    const [user] = await db.insert(usersTable).values({
      tenantId, role, name: label, passwordHash: "mock",
      email: `bill-${label}-${suffix}@example.invalid`,
    }).returning({ id: usersTable.id });
    const token = `bill-${tenantId}-${user.id}-${randomBytes(6).toString("hex")}`;
    await db.insert(staffSessionsTable).values({
      tenantId, userId: user.id, tokenHash: hash(token), expiresAt: new Date(Date.now() + 3_600_000),
    });
    return token;
  }

  beforeAll(async () => {
    await installAdditiveSettingsSchema();
    tenant = (await db.insert(tenantsTable).values({ name: `Bill alerts ${suffix}`, timezone: "America/Denver" }).returning())[0].id;
    otherTenant = (await db.insert(tenantsTable).values({ name: `Other bills ${suffix}`, timezone: "America/Denver" }).returning())[0].id;
    ownerToken = await session(tenant, "company_owner", "Owner");
    techToken = await session(tenant, "technician", "Tech");
    otherToken = await session(otherTenant, "company_owner", "Other");
    const vendorId = (await db.insert(vendorsTable).values({ tenantId: tenant, name: "Acme Fuel" }).returning())[0].id;
    const documentId = randomUUID();
    invoiceId = randomUUID();
    await db.execute(sql`INSERT INTO document_uploads (id, company_id, file_url, file_name, file_type, processed_status)
      VALUES (${documentId}, ${tenant}, ${"data:application/pdf;base64,JVBERi0xLjQKCiUlRU9G"}, ${"bill.pdf"}, ${"pdf"}, ${"pending"})`);
    await db.execute(sql`INSERT INTO vendor_invoice_records (id, company_id, document_id, vendor_id, invoice_number, invoice_date, total_amount, payment_status, payment_terms, payment_terms_days, due_date, vendor_confirmed)
      VALUES (${invoiceId}, ${tenant}, ${documentId}, ${vendorId}, ${"VB-1"}, ${"2026-11-01"}, ${40}, ${"unpaid"}, ${"Net 30"}, ${30}, ${"2026-12-01"}, ${false})`);
  });

  afterAll(async () => {
    await pool.end();
  });

  it("alerts office admins, stays tenant isolated, and does not push twice", async () => {
    const owner = await request(app).get("/staff-alerts").set("x-staff-session", ownerToken);
    expect(owner.status).toBe(200);
    const alert = owner.body.alerts.find((row: { source: string }) => row.source === "vendor_bill_due");
    expect(alert.sourceId).toBe(invoiceId);
    expect(alert.title).toContain("overdue");
    expect(alert.href).toBe(`/vendors/documents/${invoiceId}`);

    const tech = await request(app).get("/staff-alerts").set("x-staff-session", techToken);
    expect(tech.body.alerts.some((row: { source: string }) => row.source === "vendor_bill_due")).toBe(false);

    const other = await request(app).get("/staff-alerts").set("x-staff-session", otherToken);
    expect(other.body.alerts.some((row: { sourceId: string }) => row.sourceId === invoiceId)).toBe(false);

    const dashboard = await request(app).get("/dashboard/operations").set("x-staff-session", ownerToken);
    expect(dashboard.status).toBe(200);
    expect(dashboard.body.tasks.some((task: { source: string; sourceId: string }) => task.source === "vendor_bill_due" && task.sourceId === invoiceId)).toBe(true);

    const settings = await request(app).get("/settings").set("x-staff-session", ownerToken);
    expect(settings.body.vendorBillAlertDays).toBe(3);
    const saved = await request(app).patch("/settings").set("x-staff-session", ownerToken).send({ vendorBillAlertDays: 7 });
    expect(saved.status).toBe(200);
    expect((await request(app).get("/settings").set("x-staff-session", ownerToken)).body.vendorBillAlertDays).toBe(7);
    expect((await request(app).patch("/settings").set("x-staff-session", techToken).send({ vendorBillAlertDays: 1 })).status).toBe(403);

    expect(await pushVendorBillAlerts(tenant)).toBe(1);
    expect(await pushVendorBillAlerts(tenant)).toBe(0);

    await db.execute(sql`UPDATE vendor_invoice_records SET payment_status = 'paid' WHERE id = ${invoiceId} AND company_id = ${tenant}`);
    const afterPaid = await request(app).get("/staff-alerts").set("x-staff-session", ownerToken);
    expect(afterPaid.body.alerts.some((row: { sourceId: string }) => row.sourceId === invoiceId)).toBe(false);
  });
});
