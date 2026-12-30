import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import { eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import {
  customersTable,
  db,
  inventoryCostLotsTable,
  inventoryItemsTable,
  inventoryKitUsesTable,
  inventoryLocationStockTable,
  inventoryLocationsTable,
  inventoryTransfersTable,
  jobReportBaselinesTable,
  jobsTable,
  tenantsTable,
  usersTable,
  vendorsTable,
} from "@workspace/db";
import { installInventoryCostSchema } from "../lib/inventoryCosting";
import { installAdditiveSettingsSchema } from "../lib/schemaSafety";
import { applyInventoryPayload, buildInventoryDraft, listInventoryCoverage } from "../lib/inventoryCoverageAi";
import { CreateExpenseBody } from "@workspace/api-zod";
import inventoryRouter from "./inventory";
import inventoryLocationsRouter from "./inventoryLocations";
import jobsRouter from "./jobs";
import vendorDocumentsRouter from "./vendorDocuments";

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  const current = req as typeof req & { user?: { id: number; business_id: number }; verifiedTenantId?: number; verifiedUserId?: number };
  current.user = { id: Number(req.headers["x-user-id"]), business_id: Number(req.headers["x-tenant-id"]) };
  current.verifiedTenantId = current.user.business_id;
  current.verifiedUserId = current.user.id;
  next();
});
app.use(inventoryRouter);
app.use(inventoryLocationsRouter);
app.use(jobsRouter);
app.use(vendorDocumentsRouter);

describe("inventory tracked by partial pounds", () => {
  let tenantId = 0;
  let userId = 0;
  let customerId = 0;

  beforeAll(async () => {
    await installAdditiveSettingsSchema();
    await installInventoryCostSchema();
    const [tenant] = await db.insert(tenantsTable).values({ name: "Weight stock", defaultMarkupPct: 25 }).returning();
    tenantId = tenant.id;
    const [user] = await db.insert(usersTable).values({
      tenantId,
      name: "Owner",
      email: `owner-${tenantId}@weight.invalid`,
      role: "company_owner",
    }).returning();
    userId = user.id;
    const [customer] = await db.insert(customersTable).values({ tenantId, name: "Weight customer", email: "", phone: "" }).returning();
    customerId = customer.id;
  });

  afterAll(async () => {
    if (!tenantId) return;
    await db.delete(inventoryKitUsesTable).where(eq(inventoryKitUsesTable.tenantId, tenantId)).catch(() => undefined);
    await db.delete(jobReportBaselinesTable).where(eq(jobReportBaselinesTable.tenantId, tenantId)).catch(() => undefined);
    await db.delete(jobsTable).where(eq(jobsTable.tenantId, tenantId));
    await db.delete(inventoryTransfersTable).where(eq(inventoryTransfersTable.tenantId, tenantId));
    await db.delete(inventoryLocationStockTable).where(eq(inventoryLocationStockTable.tenantId, tenantId));
    await db.delete(inventoryLocationsTable).where(eq(inventoryLocationsTable.tenantId, tenantId));
    await db.delete(inventoryCostLotsTable).where(eq(inventoryCostLotsTable.tenantId, tenantId));
    await db.execute(sql`DELETE FROM inventory_receipt_lines WHERE inventory_item_id IN (SELECT id FROM inventory_items WHERE tenant_id=${tenantId})`).catch(() => undefined);
    await db.execute(sql`DELETE FROM inventory_receipts WHERE company_id=${tenantId}`).catch(() => undefined);
    await db.execute(sql`DELETE FROM vendor_invoice_line_items WHERE invoice_id IN (SELECT id FROM vendor_invoice_records WHERE company_id=${tenantId})`).catch(() => undefined);
    await db.execute(sql`DELETE FROM vendor_invoice_records WHERE company_id=${tenantId}`).catch(() => undefined);
    await db.execute(sql`DELETE FROM document_uploads WHERE company_id=${tenantId}`).catch(() => undefined);
    await db.delete(inventoryItemsTable).where(eq(inventoryItemsTable.tenantId, tenantId));
    await db.delete(customersTable).where(eq(customersTable.tenantId, tenantId));
    await db.delete(vendorsTable).where(eq(vendorsTable.tenantId, tenantId)).catch(() => undefined);
    await db.delete(usersTable).where(eq(usersTable.tenantId, tenantId));
    await db.delete(tenantsTable).where(eq(tenantsTable.id, tenantId)).catch(() => undefined);
  });

  const authed = () => ({ "x-tenant-id": String(tenantId), "x-user-id": String(userId) });

  it("stores, adjusts, relocates, uses, and reorders a fractional pound quantity", async () => {
    const created = await request(app).post("/inventory").set(authed()).send({
      name: "Grass seed",
      sku: `SEED-${tenantId}`,
      costPrice: 4,
      quantity: 12.5,
      reorderPoint: 0.25,
      unit: "lb",
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.quantity).toBe(12.5);
    expect(created.body.reorderPoint).toBe(0.25);

    const stored = await db.execute(sql`SELECT quantity, reorder_point AS "reorderPoint" FROM inventory_items WHERE id=${created.body.id}`);
    expect(Number(stored.rows[0].quantity)).toBe(12.5);
    expect(Number(stored.rows[0].reorderPoint)).toBe(0.25);

    const adjusted = await request(app).post(`/inventory/${created.body.id}/adjust-stock`).set(authed()).send({ delta: -0.25, reason: "Used a quarter pound" });
    expect(adjusted.status, JSON.stringify(adjusted.body)).toBe(200);
    expect(adjusted.body.quantity).toBe(12.25);

    const location = await request(app).post("/inventory/locations").set(authed()).send({ name: "Seed shed", type: "warehouse" });
    expect(location.status, JSON.stringify(location.body)).toBe(201);
    const placed = await request(app).post(`/inventory/locations/${location.body.id}/stock`).set(authed()).send({
      inventoryItemId: created.body.id,
      quantity: 12.25,
      reorderPoint: 0.25,
    });
    expect(placed.status, JSON.stringify(placed.body)).toBe(200);
    expect(placed.body.quantity).toBe(12.25);
    expect(placed.body.reorderPoint).toBe(0.25);

    const locAdjust = await request(app).post(`/inventory/locations/${location.body.id}/stock/adjust`).set(authed()).send({
      inventoryItemId: created.body.id,
      delta: -0.25,
    });
    expect(locAdjust.status, JSON.stringify(locAdjust.body)).toBe(200);
    expect(locAdjust.body.quantity).toBe(12);

    const destination = await request(app).post("/inventory/locations").set(authed()).send({ name: "Truck", type: "trailer" });
    expect(destination.status, JSON.stringify(destination.body)).toBe(201);
    const transferred = await request(app).post("/inventory/transfer").set(authed()).send({
      inventoryItemId: created.body.id,
      fromLocationId: location.body.id,
      toLocationId: destination.body.id,
      quantity: 0.25,
    });
    expect(transferred.status, JSON.stringify(transferred.body)).toBe(200);
    expect(transferred.body.quantity).toBe(0.25);

    const [job] = await db.insert(jobsTable).values({
      tenantId, customerId, title: "Overseed", status: "scheduled",
      scheduledAt: new Date("2026-12-30T16:00:00Z"),
      totalAmount: 80, lineItems: [{ description: "Overseed", quantity: 1, unitPrice: 80, total: 80 }],
    }).returning();
    const used = await request(app).post(`/jobs/${job.id}/parts`).set(authed()).send({ inventoryItemId: created.body.id, quantity: 0.25 });
    expect(used.status, JSON.stringify(used.body)).toBe(200);
    const afterUse = await request(app).get(`/inventory/${created.body.id}`).set(authed());
    expect(afterUse.body.quantity).toBe(11.75);

    const listed = await listInventoryCoverage(tenantId, true);
    const row = (listed.records as Array<{ id: number; quantity: number; reorderPoint: number }>).find(item => item.id === created.body.id);
    expect(row?.quantity).toBe(11.75);
    expect(row?.reorderPoint).toBe(0.25);

    const draft = await buildInventoryDraft(tenantId, {
      name: "Starter fertilizer",
      sku: `FERT-${tenantId}`,
      quantity: 12.5,
      reorderPoint: 0.25,
      unit: "lb",
      usageUnit: "lb",
    });
    expect(draft.ok).toBe(true);
    if (!draft.ok) return;
    const savedId = await applyInventoryPayload(tenantId, draft.payload, null);
    const saved = await db.execute(sql`SELECT quantity, reorder_point AS "reorderPoint", unit FROM inventory_items WHERE id=${savedId}`);
    expect(Number(saved.rows[0].quantity)).toBe(12.5);
    expect(Number(saved.rows[0].reorderPoint)).toBe(0.25);

    const whole = await request(app).post("/inventory").set(authed()).send({
      name: "Valve",
      sku: `VALVE-${tenantId}`,
      costPrice: 10,
      quantity: 4,
      reorderPoint: 2,
      unit: "each",
    });
    expect(whole.status, JSON.stringify(whole.body)).toBe(201);
    expect(whole.body.quantity).toBe(4);
    expect(whole.body.reorderPoint).toBe(2);
  });

  it("receives a fractional pound quantity from a vendor invoice", async () => {
    const item = await request(app).post("/inventory").set(authed()).send({
      name: "Mulch", sku: `MULCH-${tenantId}`, costPrice: 3, quantity: 1, reorderPoint: 0.25, unit: "lb",
    });
    expect(item.status, JSON.stringify(item.body)).toBe(201);
    const [vendor] = await db.insert(vendorsTable).values({ tenantId, name: "Seed Supply" }).returning();
    const documentId = randomUUID();
    const invoiceId = randomUUID();
    const lineId = randomUUID();
    await db.execute(sql`INSERT INTO document_uploads (id, company_id, file_url, file_name, file_type, processed_status)
      VALUES (${documentId}, ${tenantId}, ${"data:application/pdf;base64,JVBERi0xLjQKCiUlRU9G"}, ${"invoice.pdf"}, ${"pdf"}, ${"pending"})`);
    await db.execute(sql`INSERT INTO vendor_invoice_records (id, company_id, document_id, vendor_id, invoice_number, invoice_date, total_amount, payment_status, vendor_confirmed)
      VALUES (${invoiceId}, ${tenantId}, ${documentId}, ${vendor.id}, ${"W-1"}, ${"2026-12-01"}, ${37.5}, ${"unpaid"}, ${false})`);
    await db.execute(sql`INSERT INTO vendor_invoice_line_items (id, invoice_id, description, quantity, unit_price, total_price, destination_type, destination_id, inventory_item_id, bbox)
      VALUES (${lineId}, ${invoiceId}, ${"Mulch"}, ${12.5}, ${3}, ${37.5}, ${"inventory"}, ${String(item.body.id)}, ${item.body.id}, ${JSON.stringify({ sku: item.body.sku, unit: "lb" })}::jsonb)`);

    const receipt = await request(app).post(`/vendor-documents/${invoiceId}/receipt`).set(authed());
    expect(receipt.status, JSON.stringify(receipt.body)).toBe(201);
    const received = await request(app).post(`/vendor-documents/${invoiceId}/receipt/receive`).set(authed());
    expect(received.status, JSON.stringify(received.body)).toBe(200);
    const stock = await db.execute(sql`SELECT quantity FROM inventory_items WHERE id=${item.body.id}`);
    expect(Number(stock.rows[0].quantity)).toBe(13.5);
  });

  it("creates an invoice part in weight ounces with a fractional reorder point", async () => {
    const [vendor] = await db.insert(vendorsTable).values({ tenantId, name: "Weight Supply" }).returning();
    const documentId = randomUUID();
    const invoiceId = randomUUID();
    const lineId = randomUUID();
    await db.execute(sql`INSERT INTO document_uploads (id, company_id, file_url, file_name, file_type, processed_status)
      VALUES (${documentId}, ${tenantId}, ${"data:application/pdf;base64,JVBERi0xLjQKCiUlRU9G"}, ${"invoice.pdf"}, ${"pdf"}, ${"pending"})`);
    await db.execute(sql`INSERT INTO vendor_invoice_records (id, company_id, document_id, vendor_id, invoice_number, invoice_date, total_amount, payment_status, vendor_confirmed)
      VALUES (${invoiceId}, ${tenantId}, ${documentId}, ${vendor.id}, ${"W-2"}, ${"2026-12-01"}, ${8}, ${"unpaid"}, ${false})`);
    await db.execute(sql`INSERT INTO vendor_invoice_line_items (id, invoice_id, description, quantity, unit_price, total_price, destination_type, bbox)
      VALUES (${lineId}, ${invoiceId}, ${"Granular insecticide"}, ${0.5}, ${16}, ${8}, ${"inventory"}, ${JSON.stringify({ sku: `WTOZ-${tenantId}`, unit: "lb" })}::jsonb)`);

    const created = await request(app).post(`/vendor-documents/${invoiceId}/lines/${lineId}/inventory-part`).set(authed()).send({
      name: "Granular insecticide",
      sku: `WTOZ-${tenantId}`,
      unit: "lb",
      unitCost: 16,
      purchaseSize: 1,
      purchaseUnit: "lb",
      usageUnit: "wt oz",
      applicationRate: 4,
      applicationRateUnit: "wt oz",
      reorderPoint: 0.25,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const saved = await db.execute(sql`SELECT unit, usage_unit AS "usageUnit", reorder_point AS "reorderPoint", application_rate_unit AS "applicationRateUnit", quantity
      FROM inventory_items WHERE id=${created.body.inventoryItemId}`);
    expect(saved.rows[0].unit).toBe("wt oz");
    expect(saved.rows[0].usageUnit).toBe("wt oz");
    expect(Number(saved.rows[0].reorderPoint)).toBe(0.25);
    expect(saved.rows[0].applicationRateUnit).toBe("wt oz");
    expect(Number(saved.rows[0].quantity)).toBe(0);
  });

  it("posts a fractional pound invoice line without rounding the received quantity", async () => {
    const item = await request(app).post("/inventory").set(authed()).send({
      name: "Posted mulch", sku: `POST-${tenantId}`, costPrice: 3, quantity: 1, reorderPoint: 0.25, unit: "lb",
    });
    expect(item.status, JSON.stringify(item.body)).toBe(201);
    const [vendor] = await db.insert(vendorsTable).values({ tenantId, name: "Post Supply" }).returning();
    const documentId = randomUUID();
    const invoiceId = randomUUID();
    const lineId = randomUUID();
    await db.execute(sql`INSERT INTO document_uploads (id, company_id, file_url, file_name, file_type, processed_status)
      VALUES (${documentId}, ${tenantId}, ${"data:application/pdf;base64,JVBERi0xLjQKCiUlRU9G"}, ${"invoice.pdf"}, ${"pdf"}, ${"pending"})`);
    await db.execute(sql`INSERT INTO vendor_invoice_records (id, company_id, document_id, vendor_id, invoice_number, invoice_date, total_amount, payment_status, vendor_confirmed)
      VALUES (${invoiceId}, ${tenantId}, ${documentId}, ${vendor.id}, ${"W-3"}, ${"2026-12-01"}, ${37.5}, ${"unpaid"}, ${false})`);
    await db.execute(sql`INSERT INTO vendor_invoice_line_items (id, invoice_id, description, quantity, unit_price, total_price, destination_type, destination_id, inventory_item_id, bbox)
      VALUES (${lineId}, ${invoiceId}, ${"Posted mulch"}, ${12.5}, ${3}, ${37.5}, ${"inventory"}, ${String(item.body.id)}, ${item.body.id}, ${JSON.stringify({ sku: item.body.sku, unit: "lb" })}::jsonb)`);

    const posted = await request(app).post(`/vendor-documents/${invoiceId}/commit`).set(authed()).send({
      vendorConfirmed: true,
      vendorId: vendor.id,
      invoiceNumber: "W-3",
      invoiceDate: "2026-12-01",
      totalAmount: 37.5,
      taxAmount: 0,
      shippingAmount: 0,
      paymentStatus: "unpaid",
      lines: [{
        id: lineId,
        description: "Posted mulch",
        quantity: 12.5,
        unitPrice: 3,
        totalPrice: 37.5,
        destinationType: "inventory",
        destinationId: String(item.body.id),
      }],
    });
    expect(posted.status, JSON.stringify(posted.body)).toBe(200);
    const stock = await db.execute(sql`SELECT quantity FROM inventory_items WHERE id=${item.body.id}`);
    expect(Number(stock.rows[0].quantity)).toBe(13.5);
  });

  it("accepts a fractional expense receipt quantity", () => {
    const parsed = CreateExpenseBody.safeParse({
      date: "2026-12-30",
      amount: 50,
      inventoryReceipts: [{ inventoryItemId: 1, quantity: 12.5, costPrice: 4, updatePrice: false }],
    });
    expect(parsed.success, parsed.success ? "" : JSON.stringify(parsed.error.issues)).toBe(true);
  });
});
