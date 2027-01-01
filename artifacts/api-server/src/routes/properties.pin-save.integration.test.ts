import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";

const RUN = !!process.env.DATABASE_URL;
const suite = RUN ? describe.sequential : describe.skip;

suite("saving a moved property pin keeps the dropped coordinates", () => {
  let tenantId = 0;
  let userId = 0;
  let propertyId = 0;
  let db!: typeof import("@workspace/db").db;
  let pool!: typeof import("@workspace/db").pool;
  let customersTable!: typeof import("@workspace/db").customersTable;
  let propertiesTable!: typeof import("@workspace/db").propertiesTable;
  let tenantsTable!: typeof import("@workspace/db").tenantsTable;
  let usersTable!: typeof import("@workspace/db").usersTable;
  let app!: express.Express;

  beforeAll(async () => {
    const database = await import("@workspace/db");
    const { default: propertiesRouter } = await import("./properties");
    const { installPropertyMeasurementSchema } = await import("../lib/propertyMeasurementSchema");
    db = database.db;
    pool = database.pool;
    customersTable = database.customersTable;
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

    await installPropertyMeasurementSchema();
    const [tenant] = await db.insert(tenantsTable).values({ name: "__test_property_pin_save__" }).returning({ id: tenantsTable.id });
    tenantId = tenant.id;
    const [user] = await db.insert(usersTable).values({
      tenantId,
      name: "Pin Save Owner",
      email: `pin-save-${randomUUID()}@example.test`,
      passwordHash: "mock",
      role: "company_owner",
    }).returning({ id: usersTable.id });
    userId = user.id;
    const [customer] = await db.insert(customersTable).values({
      tenantId,
      name: "Pin Save Customer",
      email: `pin-save-customer-${randomUUID()}@example.test`,
      phone: "555-0144",
    }).returning({ id: customersTable.id });
    const [property] = await db.insert(propertiesTable).values({
      tenantId,
      customerId: customer.id,
      address: "1700 Broadway",
      city: "Denver",
      state: "CO",
      zip: "80290",
      lat: 39.741524,
      lng: -104.987512,
      geofenceLat: 39.741524,
      geofenceLng: -104.987512,
      geofenceRadius: 90,
    }).returning({ id: propertiesTable.id });
    propertyId = property.id;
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

  it("stores the exact dropped pin and moves the geofence center with it", async () => {
    const dropped = { lat: 39.741481234567, lng: -104.987498765432 };
    const saved = await request(app).patch(`/api/properties/${propertyId}`).send(dropped);
    expect(saved.status).toBe(200);
    expect(saved.body.lat).toBe(dropped.lat);
    expect(saved.body.lng).toBe(dropped.lng);
    expect(saved.body.geofenceLat).toBe(dropped.lat);
    expect(saved.body.geofenceLng).toBe(dropped.lng);
    expect(saved.body.geocodeStatus).toBe("skipped");

    const loaded = await request(app).get(`/api/properties/${propertyId}`);
    expect(loaded.status).toBe(200);
    expect(loaded.body.lat).toBe(dropped.lat);
    expect(loaded.body.lng).toBe(dropped.lng);
    expect(loaded.body.geofenceLat).toBe(dropped.lat);
    expect(loaded.body.geofenceLng).toBe(dropped.lng);

    const [row] = await db.select({
      lat: propertiesTable.lat,
      lng: propertiesTable.lng,
      geofenceLat: propertiesTable.geofenceLat,
      geofenceLng: propertiesTable.geofenceLng,
    }).from(propertiesTable).where(eq(propertiesTable.id, propertyId));
    expect(row.lat).toBe(dropped.lat);
    expect(row.lng).toBe(dropped.lng);
    expect(row.geofenceLat).toBe(dropped.lat);
    expect(row.geofenceLng).toBe(dropped.lng);
  });

  it("keeps a later geofence save on the same dropped pin", async () => {
    const dropped = { lat: 39.741512345678, lng: -104.98747654321 };
    const saved = await request(app).patch(`/api/properties/${propertyId}/geofence`).send({
      ...dropped,
      radius: 110,
    });
    expect(saved.status).toBe(200);
    expect(saved.body.lat).toBe(dropped.lat);
    expect(saved.body.lng).toBe(dropped.lng);
    expect(saved.body.geofenceLat).toBe(dropped.lat);
    expect(saved.body.geofenceLng).toBe(dropped.lng);
    expect(saved.body.geofenceRadius).toBe(110);
  });
});
