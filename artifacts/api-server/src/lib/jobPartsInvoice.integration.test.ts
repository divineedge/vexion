import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import { eq } from "drizzle-orm";
import {
  activityLogTable,
  customersTable,
  db,
  inventoryCostLotsTable,
  inventoryItemsTable,
  inventoryKitUsesTable,
  inventoryPartLinkComponentsTable,
  inventoryPartLinksTable,
  inventoryTransfersTable,
  invoicesTable,
  jobsTable,
  tenantsTable,
  usersTable,
} from "@workspace/db";
import jobsRouter from "../routes/jobs";
import inventoryRouter from "../routes/inventory";

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  const current = req as typeof req & { verifiedTenantId?: number; verifiedUserId?: number };
  current.verifiedTenantId = Number(req.headers["x-tenant-id"]);
  current.verifiedUserId = Number(req.headers["x-user-id"]);
  next();
});
app.use(inventoryRouter);
app.use(jobsRouter);

describe("invoicing used parts", () => {
  let tenantId = 0;
  let userId = 0;
  const authed = () => ({ "x-tenant-id": String(tenantId), "x-user-id": String(userId) });

  beforeAll(async () => {
    const [tenant] = await db.insert(tenantsTable).values({ name: "Parts invoice", defaultMarkupPct: 20 }).returning();
    tenantId = tenant.id;
    const [user] = await db.insert(usersTable).values({
      tenantId,
      name: "Owner",
      email: `parts-invoice-${tenantId}@example.invalid`,
      role: "company_owner",
    }).returning();
    userId = user.id;
  });

  afterAll(async () => {
    if (!tenantId) return;
    await db.delete(activityLogTable).where(eq(activityLogTable.tenantId, tenantId));
    await db.update(jobsTable).set({ invoiceId: null }).where(eq(jobsTable.tenantId, tenantId));
    await db.delete(invoicesTable).where(eq(invoicesTable.tenantId, tenantId));
    await db.delete(jobsTable).where(eq(jobsTable.tenantId, tenantId));
    await db.delete(inventoryKitUsesTable).where(eq(inventoryKitUsesTable.tenantId, tenantId));
    await db.delete(inventoryPartLinkComponentsTable).where(eq(inventoryPartLinkComponentsTable.tenantId, tenantId)).catch(() => undefined);
    await db.delete(inventoryPartLinksTable).where(eq(inventoryPartLinksTable.tenantId, tenantId));
    await db.delete(inventoryTransfersTable).where(eq(inventoryTransfersTable.tenantId, tenantId));
    await db.delete(inventoryCostLotsTable).where(eq(inventoryCostLotsTable.tenantId, tenantId));
    await db.delete(inventoryItemsTable).where(eq(inventoryItemsTable.tenantId, tenantId));
    await db.delete(customersTable).where(eq(customersTable.tenantId, tenantId));
    await db.delete(usersTable).where(eq(usersTable.tenantId, tenantId));
    await db.delete(tenantsTable).where(eq(tenantsTable.id, tenantId)).catch(() => undefined);
  });

  it("collapses parts used on the job into one invoice line and does not deduct stock again", async () => {
    const [customer] = await db.insert(customersTable).values({
      tenantId, name: "Parts customer", email: "", phone: "",
    }).returning();
    const valve = await request(app).post("/inventory").set(authed()).send({
      name: "Invoice valve", sku: `INV-VALVE-${tenantId}`, costPrice: 40, quantity: 8, reorderPoint: 0, unit: "each",
    });
    const stake = await request(app).post("/inventory").set(authed()).send({
      name: "Invoice stake", sku: `INV-STAKE-${tenantId}`, costPrice: 1, quantity: 40, reorderPoint: 0, unit: "each",
    });
    const kit = await request(app).post("/inventory").set(authed()).send({
      name: "Invoice zone kit", sku: `INV-KIT-${tenantId}`, costPrice: 20, quantity: 4, reorderPoint: 0, unit: "each", catalogKind: "kit",
      linkedParts: { quantity: 1, components: [{ inventoryItemId: valve.body.id, quantity: 2 }] },
    });
    expect(valve.status, JSON.stringify(valve.body)).toBe(201);
    expect(stake.status, JSON.stringify(stake.body)).toBe(201);
    expect(kit.status, JSON.stringify(kit.body)).toBe(201);

    const [job] = await db.insert(jobsTable).values({
      tenantId, customerId: customer.id, title: "Repair visit", status: "completed",
      scheduledAt: new Date("2026-06-01T15:00:00Z"), completedAt: new Date("2026-06-01T18:00:00Z"),
      totalAmount: 80, lineItems: [{ description: "Repair visit", quantity: 1, unitPrice: 80, total: 80 }],
    }).returning();

    const usedKit = await request(app).post(`/jobs/${job.id}/parts`).set(authed()).send({ inventoryItemId: kit.body.id, quantity: 1 });
    const usedStake = await request(app).post(`/jobs/${job.id}/parts`).set(authed()).send({ inventoryItemId: stake.body.id, quantity: 5 });
    expect(usedKit.status, JSON.stringify(usedKit.body)).toBe(200);
    expect(usedStake.status, JSON.stringify(usedStake.body)).toBe(200);

    const afterUse = {
      valve: (await request(app).get(`/inventory/${valve.body.id}`).set(authed())).body.quantity,
      stake: (await request(app).get(`/inventory/${stake.body.id}`).set(authed())).body.quantity,
      kit: (await request(app).get(`/inventory/${kit.body.id}`).set(authed())).body.quantity,
    };
    expect(afterUse).toEqual({ valve: 6, stake: 35, kit: 3 });

    const invoice = await request(app).post(`/jobs/${job.id}/complete-and-invoice`).set(authed()).send({});
    expect(invoice.status, JSON.stringify(invoice.body)).toBe(201);
    const partsLines = (invoice.body.lineItems as Array<{ kind?: string; total?: number; parts?: Array<{ name: string; quantity: number; total: number; kitComponents?: unknown[] }> }>).filter(line => line.kind === "job_parts");
    expect(partsLines).toHaveLength(1);
    expect(partsLines[0].parts?.map(part => [part.name, part.quantity, part.total])).toEqual([
      ["Invoice zone kit", 1, usedStake.body.jobParts.find((part: { inventoryItemId: number }) => part.inventoryItemId === kit.body.id).total],
      ["Invoice stake", 5, usedStake.body.jobParts.find((part: { inventoryItemId: number }) => part.inventoryItemId === stake.body.id).total],
    ]);
    const partsTotal = partsLines[0].total;
    expect(invoice.body.subtotal).toBeCloseTo(80 + Number(partsTotal), 2);
    expect(JSON.stringify(partsLines[0])).not.toContain("_stockUsage");
    const kitPart = partsLines[0].parts?.find(part => part.name === "Invoice zone kit");
    expect(kitPart?.kitComponents).toEqual([expect.objectContaining({ name: "Invoice valve", quantity: 2 })]);

    const afterInvoice = {
      valve: (await request(app).get(`/inventory/${valve.body.id}`).set(authed())).body.quantity,
      stake: (await request(app).get(`/inventory/${stake.body.id}`).set(authed())).body.quantity,
      kit: (await request(app).get(`/inventory/${kit.body.id}`).set(authed())).body.quantity,
    };
    expect(afterInvoice).toEqual(afterUse);
  });
});
