import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import { and, eq } from "drizzle-orm";
import {
  db,
  expenseEntriesTable,
  inventoryItemsTable,
  inventoryLocationsTable,
  inventoryLocationStockTable,
  inventoryTransfersTable,
  jobsTable,
  tenantsTable,
  usersTable,
} from "@workspace/db";
import inventoryLocationsRouter from "./inventoryLocations";

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  const current = req as typeof req & { user?: { id: number; business_id: number }; verifiedTenantId?: number; verifiedUserId?: number };
  current.user = { id: Number(req.headers["x-user-id"]), business_id: Number(req.headers["x-tenant-id"]) };
  current.verifiedTenantId = current.user.business_id;
  current.verifiedUserId = current.user.id;
  next();
});
app.use(inventoryLocationsRouter);

describe("inventory location edit and delete", () => {
  let tenantId = 0;
  let userId = 0;
  let itemId = 0;

  beforeAll(async () => {
    const [tenant] = await db.insert(tenantsTable).values({ name: "Location edit tenant" }).returning();
    tenantId = tenant.id;
    const [user] = await db.insert(usersTable).values({
      tenantId,
      name: "Owner",
      email: `owner-${tenantId}@locations.invalid`,
      role: "company_owner",
    }).returning();
    userId = user.id;
    const [item] = await db.insert(inventoryItemsTable).values({
      tenantId,
      name: "PVC Pipe",
      sku: `pipe-${tenantId}`,
      quantity: 4,
    }).returning();
    itemId = item.id;
  });

  afterAll(async () => {
    if (!tenantId) return;
    await db.update(usersTable).set({ assignedLocationId: null }).where(eq(usersTable.tenantId, tenantId));
    await db.delete(inventoryTransfersTable).where(eq(inventoryTransfersTable.tenantId, tenantId));
    await db.delete(inventoryLocationStockTable).where(eq(inventoryLocationStockTable.tenantId, tenantId));
    await db.delete(inventoryLocationsTable).where(eq(inventoryLocationsTable.tenantId, tenantId));
    await db.delete(jobsTable).where(eq(jobsTable.tenantId, tenantId));
    await db.delete(expenseEntriesTable).where(eq(expenseEntriesTable.tenantId, tenantId));
    await db.delete(inventoryItemsTable).where(eq(inventoryItemsTable.tenantId, tenantId));
    await db.delete(usersTable).where(eq(usersTable.tenantId, tenantId));
    await db.delete(tenantsTable).where(eq(tenantsTable.id, tenantId)).catch(() => undefined);
  });

  const authed = () => ({ "x-tenant-id": String(tenantId), "x-user-id": String(userId) });

  it("renames a location and keeps the new name, type, description, and active flag", async () => {
    const created = await request(app).post("/inventory/locations").set(authed()).send({ name: "  Crew Trailer  ", type: "trailer" });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.name).toBe("Crew Trailer");

    const updated = await request(app).patch(`/inventory/locations/${created.body.id}`).set(authed()).send({
      name: " North Trailer ",
      description: " Weekday crew ",
      type: "trailer",
      isActive: false,
    });
    expect(updated.status, JSON.stringify(updated.body)).toBe(200);
    expect(updated.body).toMatchObject({ name: "North Trailer", description: "Weekday crew", type: "trailer", isActive: false });

    const listed = await request(app).get("/inventory/locations").set(authed());
    expect(listed.body.find((location: { id: number }) => location.id === created.body.id)).toMatchObject({ name: "North Trailer" });
  });

  it("deletes an empty location", async () => {
    const created = await request(app).post("/inventory/locations").set(authed()).send({ name: "Empty cage", type: "other" });
    expect(created.status).toBe(201);
    const removed = await request(app).delete(`/inventory/locations/${created.body.id}`).set(authed());
    expect(removed.status, JSON.stringify(removed.body)).toBe(204);
    const listed = await request(app).get("/inventory/locations").set(authed());
    expect(listed.body.some((location: { id: number }) => location.id === created.body.id)).toBe(false);
  });

  it("refuses to delete a location that still holds stock and leaves the quantity in place", async () => {
    const created = await request(app).post("/inventory/locations").set(authed()).send({ name: "Stocked shed", type: "warehouse" });
    expect(created.status).toBe(201);
    const stock = await request(app).post(`/inventory/locations/${created.body.id}/stock`).set(authed()).send({
      inventoryItemId: itemId,
      quantity: 4,
    });
    expect(stock.status, JSON.stringify(stock.body)).toBe(200);
    expect(stock.body.quantity).toBe(4);

    const removed = await request(app).delete(`/inventory/locations/${created.body.id}`).set(authed());
    expect(removed.status).toBe(409);
    expect(removed.body.error).toContain("PVC Pipe (4)");
    expect(removed.body.error).toContain("stock quantities were not changed");

    const stillThere = await request(app).get(`/inventory/locations/${created.body.id}/stock`).set(authed());
    expect(stillThere.body).toEqual([expect.objectContaining({ inventoryItemId: itemId, quantity: 4 })]);
    const [item] = await db.select({ quantity: inventoryItemsTable.quantity }).from(inventoryItemsTable).where(eq(inventoryItemsTable.id, itemId));
    expect(item.quantity).toBe(4);
    const [location] = await db.select({ id: inventoryLocationsTable.id }).from(inventoryLocationsTable).where(and(
      eq(inventoryLocationsTable.id, created.body.id),
      eq(inventoryLocationsTable.tenantId, tenantId),
    ));
    expect(location?.id).toBe(created.body.id);
  });

  it("refuses to delete a location that is only in transfer or job history", async () => {
    const created = await request(app).post("/inventory/locations").set(authed()).send({ name: "History bay", type: "warehouse" });
    expect(created.status).toBe(201);
    await db.insert(inventoryTransfersTable).values({
      tenantId,
      inventoryItemId: itemId,
      toLocationId: created.body.id,
      quantity: 1,
      reason: "Received earlier",
    });
    const blocked = await request(app).delete(`/inventory/locations/${created.body.id}`).set(authed());
    expect(blocked.status).toBe(409);
    expect(blocked.body.error).toContain("stock transfer");
    const [still] = await db.select({ id: inventoryLocationsTable.id }).from(inventoryLocationsTable).where(eq(inventoryLocationsTable.id, created.body.id));
    expect(still?.id).toBe(created.body.id);

    await db.delete(inventoryTransfersTable).where(eq(inventoryTransfersTable.toLocationId, created.body.id));
    const [job] = await db.insert(jobsTable).values({
      tenantId,
      title: "Used from history bay",
      scheduledAt: new Date("2026-06-01T15:00:00Z"),
      jobParts: [{
        inventoryItemId: itemId,
        name: "PVC Pipe",
        quantity: 1,
        unitPrice: 2,
        total: 2,
        _stockUsage: { locations: [{ locationId: created.body.id, quantity: 1 }], allocations: [], total: 2 },
      }],
    }).returning();
    const jobBlocked = await request(app).delete(`/inventory/locations/${created.body.id}`).set(authed());
    expect(jobBlocked.status, JSON.stringify(jobBlocked.body)).toBe(409);
    expect(jobBlocked.body.error).toContain("job");
    await db.delete(jobsTable).where(eq(jobsTable.id, job.id));

    await db.update(usersTable).set({ assignedLocationId: created.body.id }).where(eq(usersTable.id, userId));
    const assigned = await request(app).delete(`/inventory/locations/${created.body.id}`).set(authed());
    expect(assigned.status).toBe(409);
    expect(assigned.body.error).toContain("Owner");
    await db.update(usersTable).set({ assignedLocationId: null }).where(eq(usersTable.id, userId));

    const removed = await request(app).delete(`/inventory/locations/${created.body.id}`).set(authed());
    expect(removed.status, JSON.stringify(removed.body)).toBe(204);
  });
});
