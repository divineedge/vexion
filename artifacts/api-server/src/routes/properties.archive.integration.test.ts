import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import { and, eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";

const RUN = !!process.env.DATABASE_URL;

const archiveSuite = RUN ? describe.sequential : describe.skip;
archiveSuite("archiving a sold property keeps its history and reuses the record", () => {
  let tenantId = 0;
  let userId = 0;
  let db!: typeof import("@workspace/db").db;
  let pool!: typeof import("@workspace/db").pool;
  let customersTable!: typeof import("@workspace/db").customersTable;
  let jobsTable!: typeof import("@workspace/db").jobsTable;
  let propertiesTable!: typeof import("@workspace/db").propertiesTable;
  let tenantsTable!: typeof import("@workspace/db").tenantsTable;
  let usersTable!: typeof import("@workspace/db").usersTable;
  let app!: express.Express;

  beforeAll(async () => {
    const database = await import("@workspace/db");
    const { default: propertiesRouter } = await import("./properties");
    db = database.db;
    pool = database.pool;
    customersTable = database.customersTable;
    jobsTable = database.jobsTable;
    propertiesTable = database.propertiesTable;
    tenantsTable = database.tenantsTable;
    usersTable = database.usersTable;
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      (req as express.Request & { user?: { id: number; business_id: number } }).user = { id: userId, business_id: tenantId };
      next();
    });
    app.use("/api", propertiesRouter);

    await pool.query(`ALTER TABLE properties ADD COLUMN IF NOT EXISTS archived_at timestamptz`);
    await pool.query(`ALTER TABLE properties ADD COLUMN IF NOT EXISTS is_archived boolean NOT NULL DEFAULT false`);
    const [tenant] = await db.insert(tenantsTable).values({ name: "__test_property_archive__" }).returning({ id: tenantsTable.id });
    tenantId = tenant.id;
    const [user] = await db.insert(usersTable).values({
      tenantId,
      name: "Archive Test Owner",
      email: `archive-owner-${randomUUID()}@example.test`,
      passwordHash: "mock",
      role: "company_owner",
    }).returning({ id: usersTable.id });
    userId = user.id;
  });

  afterAll(async () => {
    if (!tenantId || !pool) return;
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

  async function createCustomer(name: string) {
    const [customer] = await db.insert(customersTable).values({
      tenantId,
      name,
      email: `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${randomUUID()}@example.test`,
      phone: "5550100",
    }).returning({ id: customersTable.id });
    return customer.id;
  }

  it("hides the sold property, keeps the customer, and restores the same record later", async () => {
    const sellerId = await createCustomer("Seller Stays");
    const buyerId = await createCustomer("Later Buyer");
    const zones = [{ id: "front", label: "Front yard", areaSqft: 2400 }];
    const [sold] = await db.insert(propertiesTable).values({
      tenantId,
      customerId: sellerId,
      address: "123 Main Street",
      city: "Boise",
      state: "ID",
      zip: "83702",
      notes: "Gate code 1234",
      measurementPolygons: zones,
      serviceableAreaSqft: 2400,
    }).returning({ id: propertiesTable.id });
    const [stillActive] = await db.insert(propertiesTable).values({
      tenantId,
      customerId: sellerId,
      address: "9 Stays Active",
      notes: "Still serviced",
    }).returning({ id: propertiesTable.id });
    const [job] = await db.insert(jobsTable).values({
      tenantId,
      customerId: sellerId,
      propertyId: sold.id,
      title: "Spring mow",
      status: "completed",
      scheduledAt: new Date("2026-04-02T15:00:00Z"),
      completedAt: new Date("2026-04-02T17:00:00Z"),
    }).returning({ id: jobsTable.id });

    const archived = await request(app).patch(`/api/properties/${sold.id}`).send({ isArchived: true });
    expect(archived.status).toBe(200);
    expect(archived.body.isArchived).toBe(true);
    expect(archived.body.notes).toBe("Gate code 1234");

    const activeList = await request(app).get("/api/properties").query({ customerId: sellerId });
    expect(activeList.status).toBe(200);
    expect(activeList.body.map((property: { id: number }) => property.id)).toEqual([stillActive.id]);

    const withArchived = await request(app).get("/api/properties").query({ customerId: sellerId, includeArchived: "true" });
    expect(withArchived.body.map((property: { id: number }) => property.id)).toContain(sold.id);

    const [seller] = await db.select({ archivedAt: customersTable.archivedAt }).from(customersTable).where(eq(customersTable.id, sellerId));
    expect(seller.archivedAt).toBeNull();
    const [kept] = await db.select({
      notes: propertiesTable.notes,
      isArchived: propertiesTable.isArchived,
    }).from(propertiesTable).where(eq(propertiesTable.id, stillActive.id));
    expect(kept.isArchived).toBe(false);
    expect(kept.notes).toBe("Still serviced");

    const [storedJob] = await db.select({ propertyId: jobsTable.propertyId, customerId: jobsTable.customerId }).from(jobsTable).where(eq(jobsTable.id, job.id));
    expect(storedJob).toEqual({ propertyId: sold.id, customerId: sellerId });

    const restored = await request(app).post("/api/properties").send({
      customerId: sellerId,
      address: "123 Main St",
      city: "Boise",
      state: "ID",
      zip: "83702",
      notes: "This blank note must not replace the gate code",
    });
    expect(restored.status).toBe(200);
    expect(restored.body.id).toBe(sold.id);
    expect(restored.body.reused).toBe("restored");
    expect(restored.body.isArchived).toBe(false);
    expect(restored.body.notes).toBe("Gate code 1234");
    expect(restored.body.measurementPolygons).toEqual(zones);
    expect(restored.body.customerId).toBe(sellerId);

    const [{ count }] = await db.select({ count: sql<number>`count(*)::int` }).from(propertiesTable)
      .where(and(eq(propertiesTable.tenantId, tenantId), eq(propertiesTable.customerId, sellerId)));
    expect(count).toBe(2);

    await request(app).patch(`/api/properties/${sold.id}`).send({ isArchived: true }).expect(200);
    const broughtBack = await request(app).post("/api/properties").send({
      customerId: buyerId,
      address: "123 Main Street",
      city: "Boise",
      state: "ID",
      zip: "83702",
    });
    expect(broughtBack.status).toBe(409);
    expect(broughtBack.body.code).toBe("property_exists");
    expect(broughtBack.body.action).toBe("restore");
    expect(broughtBack.body.property.id).toBe(sold.id);
    const [beforeConfirm] = await db.select({ customerId: propertiesTable.customerId, isArchived: propertiesTable.isArchived }).from(propertiesTable).where(eq(propertiesTable.id, sold.id));
    expect(beforeConfirm).toEqual({ customerId: sellerId, isArchived: true });
    const restored = await request(app).post(`/api/properties/${sold.id}/transfer`).send({ newCustomerId: buyerId });
    expect(restored.status).toBe(200);
    expect(restored.body.id).toBe(sold.id);
    expect(restored.body.customerId).toBe(buyerId);
    expect(restored.body.notes).toBe("Gate code 1234");
    expect(restored.body.serviceableAreaSqft).toBe(2400);

    const [movedJob] = await db.select({ propertyId: jobsTable.propertyId, customerId: jobsTable.customerId }).from(jobsTable).where(eq(jobsTable.id, job.id));
    expect(movedJob).toEqual({ propertyId: sold.id, customerId: buyerId });
    const [sellerAfter] = await db.select({ archivedAt: customersTable.archivedAt }).from(customersTable).where(eq(customersTable.id, sellerId));
    expect(sellerAfter.archivedAt).toBeNull();
    const [activeAfter] = await db.select({ customerId: propertiesTable.customerId, isArchived: propertiesTable.isArchived }).from(propertiesTable).where(eq(propertiesTable.id, stillActive.id));
    expect(activeAfter).toEqual({ customerId: sellerId, isArchived: false });
  });

  it("does not take an active property away from its current customer", async () => {
    const ownerId = await createCustomer("Current Owner");
    const otherId = await createCustomer("Someone Else");
    const [active] = await db.insert(propertiesTable).values({
      tenantId,
      customerId: ownerId,
      address: "50 Active Lane",
      city: "Boise",
      state: "ID",
      zip: "83702",
      notes: "Leave this active",
    }).returning({ id: propertiesTable.id });

    const created = await request(app).post("/api/properties").send({
      customerId: otherId,
      address: "50 Active Lane",
      city: "Boise",
      state: "ID",
      zip: "83702",
      lat: 43.6,
      lng: -116.2,
    });
    expect(created.status).toBe(409);
    expect(created.body.code).toBe("property_exists");
    expect(created.body.action).toBe("transfer");
    expect(created.body.property.id).toBe(active.id);
    const duplicates = await db.select({ id: propertiesTable.id }).from(propertiesTable).where(and(
      eq(propertiesTable.tenantId, tenantId),
      eq(propertiesTable.address, "50 Active Lane"),
    ));
    expect(duplicates).toHaveLength(1);
    const [unchanged] = await db.select({
      customerId: propertiesTable.customerId,
      isArchived: propertiesTable.isArchived,
      notes: propertiesTable.notes,
    }).from(propertiesTable).where(eq(propertiesTable.id, active.id));
    expect(unchanged).toEqual({ customerId: ownerId, isArchived: false, notes: "Leave this active" });
  });
});
