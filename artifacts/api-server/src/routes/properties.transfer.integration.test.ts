import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import { and, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import {
  blueprintsTable,
  communicationsLogTable,
  customerPlansTable,
  customersTable,
  db,
  estimatesTable,
  invoicesTable,
  jobRequestsTable,
  jobsTable,
  planTemplatesTable,
  pool,
  portalMessagesTable,
  propertiesTable,
  propertyOwnershipHistoryTable,
  propertyServiceLogsTable,
  quotesTable,
  repairLogsTable,
  tenantsTable,
  usersTable,
  visitsTable,
  websiteIntakeSubmissionsTable,
} from "@workspace/db";
import propertiesRouter from "./properties";

const RUN = !!process.env.DATABASE_URL;

describe.sequential.skipIf(!RUN)("property transfer keeps property data and leaves invoices", () => {
  let tenantId = 0;
  let userId = 0;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as express.Request & { user?: { id: number; business_id: number } }).user = { id: userId, business_id: tenantId };
    next();
  });
  app.use("/api", propertiesRouter);

  beforeAll(async () => {
    const [tenant] = await db.insert(tenantsTable).values({ name: "__test_property_transfer__" }).returning({ id: tenantsTable.id });
    tenantId = tenant.id;
    const [user] = await db.insert(usersTable).values({
      tenantId,
      name: "Transfer Test Owner",
      email: `transfer-owner-${randomUUID()}@example.test`,
      passwordHash: "mock",
      role: "company_owner",
    }).returning({ id: usersTable.id });
    userId = user.id;
  });

  afterAll(async () => {
    if (!tenantId) return;
    const client = await pool.connect();
    try {
      const tables = await client.query<{ relname: string }>(`
        SELECT c.relname
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
        WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> 'tenants'
      `);
      await client.query("BEGIN");
      await client.query("SET LOCAL session_replication_role = replica");
      for (const table of tables.rows) {
        await client.query(`DELETE FROM ${client.escapeIdentifier(table.relname)} WHERE tenant_id = $1`, [tenantId]);
      }
      await client.query("DELETE FROM tenants WHERE id = $1", [tenantId]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  });

  async function createCustomer(name: string, notes?: string) {
    const [customer] = await db.insert(customersTable).values({
      tenantId,
      name,
      email: `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${randomUUID()}@example.test`,
      phone: "5550100",
      notes: notes ?? null,
    }).returning({ id: customersTable.id });
    return customer.id;
  }

  it("moves the property and its records, and leaves invoices and messages on the original customer", async () => {
    const previousId = await createCustomer("Ada Previous", "Prefers a phone call");
    const nextId = await createCustomer("Bea Next");
    const [property] = await db.insert(propertiesTable).values({
      tenantId,
      customerId: previousId,
      address: "42 Transfer Lane",
      city: "Mount Pleasant",
      state: "UT",
      zip: "84647",
      notes: "Gate code 1234",
      measurementPolygons: [{ id: "front", label: "Front yard", areaSqft: 2400 }],
      serviceableAreaSqft: 2400,
    }).returning({ id: propertiesTable.id });
    const [otherProperty] = await db.insert(propertiesTable).values({
      tenantId,
      customerId: previousId,
      address: "9 Stays Behind",
    }).returning({ id: propertiesTable.id });

    const [completed] = await db.insert(jobsTable).values({
      tenantId,
      customerId: previousId,
      propertyId: property.id,
      title: "Spring mow",
      status: "completed",
      scheduledAt: new Date("2026-04-02T15:00:00Z"),
      completedAt: new Date("2026-04-02T17:00:00Z"),
      totalAmount: 80,
    }).returning({ id: jobsTable.id });
    const [upcoming] = await db.insert(jobsTable).values({
      tenantId,
      customerId: previousId,
      propertyId: property.id,
      title: "Next mow",
      status: "scheduled",
      scheduledAt: new Date("2026-12-20T15:00:00Z"),
    }).returning({ id: jobsTable.id });
    const [personalJob] = await db.insert(jobsTable).values({
      tenantId,
      customerId: previousId,
      title: "Office consult",
      scheduledAt: new Date("2026-03-01T15:00:00Z"),
    }).returning({ id: jobsTable.id });
    const [otherJob] = await db.insert(jobsTable).values({
      tenantId,
      customerId: previousId,
      propertyId: otherProperty.id,
      title: "Other lot mow",
      scheduledAt: new Date("2026-05-01T15:00:00Z"),
    }).returning({ id: jobsTable.id });

    const [jobInvoice] = await db.insert(invoicesTable).values({
      tenantId,
      invoiceNumber: `INV-${randomUUID().slice(0, 8)}`,
      customerId: previousId,
      jobId: completed.id,
      status: "sent",
      total: 80,
    }).returning({ id: invoicesTable.id });
    await db.update(jobsTable).set({ invoiceId: jobInvoice.id }).where(eq(jobsTable.id, completed.id));

    const [template] = await db.insert(planTemplatesTable).values({
      tenantId,
      name: "Weekly mow",
    }).returning({ id: planTemplatesTable.id });
    const [plan] = await db.insert(customerPlansTable).values({
      tenantId,
      customerId: previousId,
      propertyId: property.id,
      templateId: template.id,
      templateName: "Weekly mow",
      startDate: new Date("2026-01-01T00:00:00Z"),
      endDate: new Date("2026-12-31T00:00:00Z"),
      nextBillingDate: "2026-12-15",
      status: "active",
      autoRenew: true,
    }).returning({ id: customerPlansTable.id });
    const [planInvoice] = await db.insert(invoicesTable).values({
      tenantId,
      invoiceNumber: `PLAN-${randomUUID().slice(0, 8)}`,
      customerId: previousId,
      planId: plan.id,
      status: "paid",
      total: 120,
    }).returning({ id: invoicesTable.id });
    const [personalInvoice] = await db.insert(invoicesTable).values({
      tenantId,
      invoiceNumber: `ACCT-${randomUUID().slice(0, 8)}`,
      customerId: previousId,
      status: "draft",
      total: 15,
      notes: "Account setup",
    }).returning({ id: invoicesTable.id });

    const [estimate] = await db.insert(estimatesTable).values({
      tenantId,
      customerId: previousId,
      propertyId: property.id,
      total: 200,
      notes: "Aeration quote",
    }).returning({ id: estimatesTable.id });
    const [visit] = await db.insert(visitsTable).values({
      tenantId,
      customerId: previousId,
      propertyId: property.id,
      purpose: "Walkthrough",
    }).returning({ id: visitsTable.id });
    const [jobRequest] = await db.insert(jobRequestsTable).values({
      tenantId,
      requesterId: userId,
      customerId: previousId,
      propertyId: property.id,
      requestedStartDate: new Date("2026-06-01T15:00:00Z"),
      idempotencyKey: randomUUID(),
      notes: "Add edging",
    }).returning({ id: jobRequestsTable.id });
    const [quote] = await db.insert(quotesTable).values({
      tenantId,
      propertyId: property.id,
      token: randomUUID(),
      serviceName: "Aeration",
      detachedCustomerId: previousId,
    }).returning({ id: quotesTable.id });
    const [blueprint] = await db.insert(blueprintsTable).values({
      tenantId,
      propertyId: property.id,
      name: "Front yard plan",
    }).returning({ id: blueprintsTable.id });
    const [repair] = await db.insert(repairLogsTable).values({
      tenantId,
      propertyId: property.id,
      componentType: "head",
      replacedWhat: "Cracked rotor",
    }).returning({ id: repairLogsTable.id });
    const intakeReference = `ref-${randomUUID()}`;
    const [intake] = await db.insert(websiteIntakeSubmissionsTable).values({
      tenantId,
      kind: "quote",
      requestId: randomUUID(),
      requestHash: randomUUID(),
      reference: intakeReference,
      payload: { address: "42 Transfer Lane" },
      snapshot: {},
      path: {},
      customerId: previousId,
      propertyId: property.id,
    }).returning({ id: websiteIntakeSubmissionsTable.id });
    const [message] = await db.insert(portalMessagesTable).values({
      tenantId,
      customerId: previousId,
      direction: "inbound",
      body: "Please call me about the bill",
    }).returning({ id: portalMessagesTable.id });
    const [mail] = await db.insert(communicationsLogTable).values({
      tenantId,
      customerId: previousId,
      direction: "outbound",
      channel: "email",
      body: "Invoice for the spring mow",
      jobId: completed.id,
    }).returning({ id: communicationsLogTable.id });

    const response = await request(app).post(`/api/properties/${property.id}/transfer`).send({
      newCustomerId: nextId,
      notes: "Sold the house",
    });

    expect(response.status).toBe(200);
    expect(response.body.id).toBe(property.id);
    expect(response.body.customerId).toBe(nextId);
    expect(response.body.customerName).toBe("Bea Next");
    expect(response.body.notes).toBe("Gate code 1234");
    expect(response.body.transfer).toMatchObject({
      jobsMoved: 2,
      estimatesMoved: 1,
      visitsMoved: 1,
      jobRequestsMoved: 1,
      plansMoved: 1,
      intakeMoved: 1,
      quotesKept: 1,
      blueprintsKept: 1,
      invoicesKept: 2,
    });

    const [moved] = await db.select().from(propertiesTable).where(eq(propertiesTable.id, property.id));
    expect(moved.customerId).toBe(nextId);
    expect(moved.notes).toBe("Gate code 1234");
    expect(moved.serviceableAreaSqft).toBe(2400);
    expect(moved.measurementPolygons).toEqual([{ id: "front", label: "Front yard", areaSqft: 2400 }]);
    expect(await db.select({ id: propertiesTable.id }).from(propertiesTable).where(eq(propertiesTable.address, "42 Transfer Lane"))).toHaveLength(1);
    expect(await db.select({ id: propertiesTable.id }).from(propertiesTable).where(eq(propertiesTable.customerId, previousId))).toEqual([{ id: otherProperty.id }]);
    expect(await db.select({ id: propertiesTable.id }).from(propertiesTable).where(eq(propertiesTable.customerId, nextId))).toEqual([{ id: property.id }]);

    const [completedRow] = await db.select().from(jobsTable).where(eq(jobsTable.id, completed.id));
    expect(completedRow).toMatchObject({ customerId: nextId, propertyId: property.id, status: "completed", invoiceId: jobInvoice.id, totalAmount: 80 });
    const [upcomingRow] = await db.select().from(jobsTable).where(eq(jobsTable.id, upcoming.id));
    expect(upcomingRow).toMatchObject({ customerId: nextId, propertyId: property.id, status: "scheduled", isRecurrencePaused: false });
    const [personalRow] = await db.select().from(jobsTable).where(eq(jobsTable.id, personalJob.id));
    expect(personalRow).toMatchObject({ customerId: previousId, propertyId: null });
    const [otherRow] = await db.select().from(jobsTable).where(eq(jobsTable.id, otherJob.id));
    expect(otherRow).toMatchObject({ customerId: previousId, propertyId: otherProperty.id });

    const [estimateRow] = await db.select().from(estimatesTable).where(eq(estimatesTable.id, estimate.id));
    expect(estimateRow).toMatchObject({ customerId: nextId, propertyId: property.id, notes: "Aeration quote" });
    const [visitRow] = await db.select().from(visitsTable).where(eq(visitsTable.id, visit.id));
    expect(visitRow).toMatchObject({ customerId: nextId, propertyId: property.id });
    const [requestRow] = await db.select().from(jobRequestsTable).where(eq(jobRequestsTable.id, jobRequest.id));
    expect(requestRow).toMatchObject({ customerId: nextId, propertyId: property.id });
    const [planRow] = await db.select().from(customerPlansTable).where(eq(customerPlansTable.id, plan.id));
    expect(planRow).toMatchObject({ customerId: nextId, propertyId: property.id, status: "active", autoRenew: true });
    const [intakeRow] = await db.select().from(websiteIntakeSubmissionsTable).where(eq(websiteIntakeSubmissionsTable.id, intake.id));
    expect(intakeRow).toMatchObject({ customerId: nextId, propertyId: property.id });
    const [quoteRow] = await db.select().from(quotesTable).where(eq(quotesTable.id, quote.id));
    expect(quoteRow).toMatchObject({ propertyId: property.id, detachedCustomerId: null, serviceName: "Aeration" });
    const [blueprintRow] = await db.select().from(blueprintsTable).where(eq(blueprintsTable.id, blueprint.id));
    expect(blueprintRow).toMatchObject({ propertyId: property.id, name: "Front yard plan" });
    const [repairRow] = await db.select().from(repairLogsTable).where(eq(repairLogsTable.id, repair.id));
    expect(repairRow).toMatchObject({ propertyId: property.id, replacedWhat: "Cracked rotor" });

    const [jobInvoiceRow] = await db.select().from(invoicesTable).where(eq(invoicesTable.id, jobInvoice.id));
    expect(jobInvoiceRow).toMatchObject({ customerId: previousId, jobId: completed.id, status: "sent", total: 80 });
    const [planInvoiceRow] = await db.select().from(invoicesTable).where(eq(invoicesTable.id, planInvoice.id));
    expect(planInvoiceRow).toMatchObject({ customerId: previousId, planId: plan.id, status: "paid", total: 120 });
    const [personalInvoiceRow] = await db.select().from(invoicesTable).where(eq(invoicesTable.id, personalInvoice.id));
    expect(personalInvoiceRow).toMatchObject({ customerId: previousId, notes: "Account setup" });

    const [messageRow] = await db.select().from(portalMessagesTable).where(eq(portalMessagesTable.id, message.id));
    expect(messageRow.customerId).toBe(previousId);
    const [mailRow] = await db.select().from(communicationsLogTable).where(eq(communicationsLogTable.id, mail.id));
    expect(mailRow).toMatchObject({ customerId: previousId, jobId: completed.id });
    const [previousCustomer] = await db.select().from(customersTable).where(eq(customersTable.id, previousId));
    expect(previousCustomer.notes).toBe("Prefers a phone call");

    const logs = await db.select().from(propertyServiceLogsTable).where(eq(propertyServiceLogsTable.propertyId, property.id));
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ sourceJobId: completed.id, serviceName: "Spring mow" });
    const history = await db.select().from(propertyOwnershipHistoryTable).where(and(
      eq(propertyOwnershipHistoryTable.propertyId, property.id),
      eq(propertyOwnershipHistoryTable.previousCustomerId, previousId),
      eq(propertyOwnershipHistoryTable.newCustomerId, nextId),
    ));
    expect(history).toHaveLength(1);
    expect(history[0].notes).toBe("Sold the house");

    const again = await request(app).post(`/api/properties/${property.id}/transfer`).send({ newCustomerId: nextId });
    expect(again.status).toBe(400);
    expect((await db.select().from(invoicesTable).where(eq(invoicesTable.id, jobInvoice.id)))[0].customerId).toBe(previousId);
    expect(await db.select({ id: propertiesTable.id }).from(propertiesTable).where(eq(propertiesTable.address, "42 Transfer Lane"))).toHaveLength(1);
  });
});
