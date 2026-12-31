/**
 * Customer portal service requests must save even when the company requires a
 * saved card before scheduling. The request stays pending; the card rule still
 * applies when staff later put the job on the calendar.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import crypto from "crypto";
import {
  db,
  tenantsTable,
  customersTable,
  propertiesTable,
  customerOtpSessionsTable,
  jobsTable,
  internalTasksTable,
  taskNotificationsTable,
  jobReportBaselinesTable,
} from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import portalRouter from "./portal";
import { SchedulingPaymentError } from "../lib/paymentPolicy";

const RUN = !!process.env.DATABASE_URL;

function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use(portalRouter);
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (error instanceof SchedulingPaymentError) {
      res.status(422).json({ error: error.message });
      return;
    }
    res.status(500).json({ error: error instanceof Error ? error.message : "Internal error" });
  });
  return app;
}

describe.skipIf(!RUN)("portal service request submission", () => {
  const app = buildApp();
  let tenantId: number;
  let customerId: number;
  let propertyId: number;
  const rawToken = crypto.randomBytes(32).toString("hex");

  beforeAll(async () => {
    const [tenant] = await db.insert(tenantsTable).values({
      name: "__test_portal_service_request__",
      paymentPolicy: { requireCard: true },
    }).returning({ id: tenantsTable.id });
    tenantId = tenant.id;

    const [customer] = await db.insert(customersTable).values({
      tenantId,
      name: "Portal Request Customer",
      email: "portal-sr@example.invalid",
      phone: "555-0144",
    }).returning({ id: customersTable.id });
    customerId = customer.id;

    const [property] = await db.insert(propertiesTable).values({
      tenantId,
      customerId,
      address: "44 Request Lane",
    }).returning({ id: propertiesTable.id });
    propertyId = property.id;

    await db.insert(customerOtpSessionsTable).values({
      tenantId,
      customerId,
      email: "portal-sr@example.invalid",
      otpHash: "",
      sessionToken: hashToken(rawToken),
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });
  });

  afterAll(async () => {
    if (!tenantId) return;
    await db.delete(taskNotificationsTable).where(eq(taskNotificationsTable.tenantId, tenantId));
    await db.delete(internalTasksTable).where(eq(internalTasksTable.tenantId, tenantId));
    await db.delete(jobReportBaselinesTable).where(eq(jobReportBaselinesTable.tenantId, tenantId));
    await db.delete(jobsTable).where(eq(jobsTable.tenantId, tenantId));
    await db.delete(customerOtpSessionsTable).where(eq(customerOtpSessionsTable.tenantId, tenantId));
    await db.delete(propertiesTable).where(eq(propertiesTable.tenantId, tenantId));
    await db.delete(customersTable).where(eq(customersTable.tenantId, tenantId));
    await db.execute(sql`
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'payroll_rates_immutable') THEN
          ALTER TABLE payroll_rates DISABLE TRIGGER payroll_rates_immutable;
        END IF;
      END $$
    `);
    await db.execute(sql`DELETE FROM payroll_rates WHERE tenant_id = ${tenantId}`);
    await db.execute(sql`
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'payroll_rates_immutable') THEN
          ALTER TABLE payroll_rates ENABLE TRIGGER payroll_rates_immutable;
        END IF;
      END $$
    `);
    await db.delete(tenantsTable).where(eq(tenantsTable.id, tenantId));
  });

  it("creates a pending request when the company requires a saved card", async () => {
    const res = await request(app)
      .post("/portal/service-requests")
      .set("x-portal-token", rawToken)
      .send({
        propertyId,
        description: "The sprinkler head in the front yard is broken.",
        preferredDateStart: "",
        priority: "normal",
      });

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      title: "Service Request",
      status: "pending",
      description: "The sprinkler head in the front yard is broken.",
      propertyAddress: "44 Request Lane",
    });

    const [saved] = await db.select().from(jobsTable).where(eq(jobsTable.id, res.body.id));
    expect(saved).toMatchObject({
      tenantId,
      customerId,
      propertyId,
      status: "pending",
      source: "portal",
    });
  });
});
