import { randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { customersTable, db, tenantsTable, usersTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import customersRouter from "./customers";

const RUN = !!process.env.DATABASE_URL;

describe.skipIf(!RUN)("copied secondary phone repair", () => {
  const app = express();
  app.use(express.json());
  let tenantId = 0;
  let ownerId = 0;
  let managerId = 0;
  let copiedId = 0;
  let distinctId = 0;
  let blankPhoneId = 0;

  app.use((req, _res, next) => {
    const role = String(req.header("x-test-role") ?? "owner");
    (req as express.Request & { user?: { id: number; business_id: number } }).user = {
      id: role === "manager" ? managerId : ownerId,
      business_id: tenantId,
    };
    next();
  });
  app.use("/api", customersRouter);

  beforeAll(async () => {
    const [tenant] = await db.insert(tenantsTable).values({ name: `__test_secondary_phone_${randomUUID()}` }).returning({ id: tenantsTable.id });
    tenantId = tenant.id;
    ownerId = (await db.insert(usersTable).values({
      tenantId, name: "Owner", email: `owner-secondary-${randomUUID()}@example.test`, passwordHash: "mock", role: "company_owner",
    }).returning({ id: usersTable.id }))[0].id;
    managerId = (await db.insert(usersTable).values({
      tenantId, name: "Manager", email: `manager-secondary-${randomUUID()}@example.test`, passwordHash: "mock", role: "office_manager",
    }).returning({ id: usersTable.id }))[0].id;
    copiedId = (await db.insert(customersTable).values({
      tenantId, name: "Copied Phone", email: `copied-${randomUUID()}@example.test`, phone: "555-0100", secondaryPhone: "(555) 0100",
    }).returning({ id: customersTable.id }))[0].id;
    distinctId = (await db.insert(customersTable).values({
      tenantId, name: "Real Secondary", email: `distinct-${randomUUID()}@example.test`, phone: "555-0100", secondaryPhone: "555-0199",
    }).returning({ id: customersTable.id }))[0].id;
    blankPhoneId = (await db.insert(customersTable).values({
      tenantId, name: "Blank Primary", email: `blank-${randomUUID()}@example.test`, phone: "", secondaryPhone: "555-0100",
    }).returning({ id: customersTable.id }))[0].id;
  });

  afterAll(async () => {
    if (!tenantId) return;
    await db.delete(customersTable).where(eq(customersTable.tenantId, tenantId));
    await db.delete(usersTable).where(eq(usersTable.tenantId, tenantId));
    await db.delete(tenantsTable).where(eq(tenantsTable.id, tenantId));
  });

  it("previews and clears only secondary phones that copy the primary number", async () => {
    expect((await request(app).get("/api/customers/secondary-phone-repair").set("x-test-role", "manager")).status).toBe(403);

    const preview = await request(app).get("/api/customers/secondary-phone-repair");
    expect(preview.status).toBe(200);
    expect(preview.body.count).toBe(1);
    expect(preview.body.records[0].id).toBe(copiedId);

    const applied = await request(app).post("/api/customers/secondary-phone-repair");
    expect(applied.status).toBe(200);
    expect(applied.body.cleared).toBe(1);

    const rows = await db.select().from(customersTable).where(eq(customersTable.tenantId, tenantId));
    expect(rows.find((row) => row.id === copiedId)?.secondaryPhone).toBeNull();
    expect(rows.find((row) => row.id === distinctId)?.secondaryPhone).toBe("555-0199");
    expect(rows.find((row) => row.id === blankPhoneId)?.secondaryPhone).toBe("555-0100");
  });
});
