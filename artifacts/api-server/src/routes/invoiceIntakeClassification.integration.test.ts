import { randomBytes, randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";

const holder = vi.hoisted(() => ({ connection: null as any }));
vi.mock("@workspace/db", async (importOriginal) => {
  const original = await importOriginal<typeof import("@workspace/db")>();
  return {
    ...original,
    db: new Proxy(original.db, { get(target, key) {
      const current = holder.connection ?? target;
      const value = current[key];
      return typeof value === "function" ? value.bind(current) : value;
    } }),
  };
});

import { db, pool, tenantsTable, usersTable, vendorsTable } from "@workspace/db";
import { installAdditiveSettingsSchema } from "../lib/schemaSafety";
import vendorDocumentsRouter from "./vendorDocuments";

const RUN = !!process.env.DATABASE_URL;

describe.skipIf(!RUN)("invoice intake classification and overhead receipts", () => {
  const app = express();
  app.use(express.json());
  let client: { query: (text: string) => Promise<unknown>; release: () => void };
  let tenant = 0;
  let owner = 0;
  let vendorId = 0;
  let inventoryItem = 0;
  const suffix = randomBytes(4).toString("hex");

  app.use((req, _res, next) => {
    Object.assign(req, { verifiedTenantId: tenant, verifiedUserId: owner });
    next();
  });
  app.use(vendorDocumentsRouter);

  beforeAll(async () => {
    await installAdditiveSettingsSchema();
    client = await pool.connect() as unknown as typeof client;
    await client.query("BEGIN");
    let savepoint = 0;
    const base = drizzle(client as never);
    holder.connection = new Proxy(base, { get(target, key) {
      if (key === "transaction") return async (fn: (tx: unknown) => Promise<unknown>) => {
        const name = `invoice_classify_${++savepoint}`;
        await client.query(`SAVEPOINT ${name}`);
        try {
          const result = await fn(holder.connection);
          await client.query(`RELEASE SAVEPOINT ${name}`);
          return result;
        } catch (error) {
          await client.query(`ROLLBACK TO SAVEPOINT ${name}`);
          await client.query(`RELEASE SAVEPOINT ${name}`);
          throw error;
        }
      };
      const value = (target as unknown as Record<PropertyKey, unknown>)[key];
      return typeof value === "function" ? value.bind(target) : value;
    } });

    tenant = (await db.insert(tenantsTable).values({ name: `Classify ${suffix}`, timezone: "America/Denver" }).returning())[0].id;
    owner = (await db.insert(usersTable).values({
      tenantId: tenant, role: "company_owner", name: "owner", email: `owner-classify-${suffix}@example.invalid`, passwordHash: "mock",
    }).returning())[0].id;
    vendorId = (await db.insert(vendorsTable).values({ tenantId: tenant, name: "SupplyHouse" }).returning())[0].id;
    const created = await db.execute(sql`INSERT INTO inventory_items (tenant_id, name, sku, unit_price, quantity, unit)
      VALUES (${tenant}, ${"PVC fitting"}, ${"PVC-1"}, ${4}, ${2}, ${"each"}) RETURNING id`);
    inventoryItem = Number(created.rows[0].id);
  });

  afterAll(async () => {
    if (client) {
      try { await client.query("ROLLBACK"); } finally {
        holder.connection = null;
        client.release();
        await pool.end();
      }
    }
  });

  it("keeps a new upload in intake until lines are classified, then receipts skip overhead", async () => {
    const uploaded = await request(app).post("/vendor-documents").send({
      fileName: "supplyhouse.pdf",
      fileUrl: "data:application/pdf;base64,JVBERi0xLjQK",
      vendorName: "SupplyHouse",
      ocrText: [
        "SupplyHouse",
        "Invoice # 30183349",
        "Date 2026-12-01",
        "PVC fitting 2 4.00 8.00",
        "Heater 2F350W 1 120.00 120.00",
        "Tax $8.32",
        "Total $136.32",
      ].join("\n"),
    });
    expect(uploaded.status, JSON.stringify(uploaded.body)).toBe(201);
    const invoiceId = String(uploaded.body.id);
    expect(Number(uploaded.body.taxAmount)).toBe(8.32);
    expect(Number(uploaded.body.totalAmount)).toBe(136.32);
    expect((uploaded.body.lines as Array<{ classified: boolean }>).every((line) => line.classified === false)).toBe(true);

    const historyBefore = await request(app).get("/vendor-documents?queue=history");
    expect(historyBefore.body.records.some((row: { id: string }) => row.id === invoiceId)).toBe(false);
    const intakeBefore = await request(app).get("/vendor-documents?queue=intake");
    expect(intakeBefore.body.records.some((row: { id: string }) => row.id === invoiceId)).toBe(true);

    const blocked = await request(app).post(`/vendor-documents/${invoiceId}/receipt`);
    expect(blocked.status).toBe(400);
    expect(blocked.body.error).toMatch(/Classify every invoice line/);

    const opened = await request(app).get(`/vendor-documents/${invoiceId}`);
    const lines = opened.body.lines as Array<{ id: string; description: string; quantity: number; unitPrice: number; totalPrice: number; sku: string; unit: string }>;
    const fitting = lines.find((line) => /PVC fitting/i.test(line.description));
    const heater = lines.find((line) => /2F350W|Heater/i.test(line.description));
    expect(fitting).toBeTruthy();
    expect(heater).toBeTruthy();

    const classified = await request(app).patch(`/vendor-documents/${invoiceId}`).send({
      vendorId,
      invoiceNumber: "30183349",
      invoiceDate: "2026-12-01",
      totalAmount: 136.32,
      taxAmount: 8.32,
      shippingAmount: 0,
      lines: [
        { id: fitting!.id, description: fitting!.description, quantity: fitting!.quantity, unitPrice: fitting!.unitPrice, totalPrice: fitting!.totalPrice, destinationType: "inventory", destinationId: String(inventoryItem), sku: fitting!.sku, unit: fitting!.unit, inventoryItemId: inventoryItem },
        { id: heater!.id, description: heater!.description, quantity: heater!.quantity, unitPrice: heater!.unitPrice, totalPrice: heater!.totalPrice, destinationType: "overhead", destinationId: null, sku: "2F350W", unit: heater!.unit },
      ],
    });
    expect(classified.status, JSON.stringify(classified.body)).toBe(200);
    expect(classified.body.classificationComplete).toBe(true);
    expect(Number(classified.body.totalAmount)).toBe(136.32);
    expect(Number(classified.body.taxAmount)).toBe(8.32);
    expect(classified.body.lines).toHaveLength(2);
    expect(classified.body.lines.find((line: { id: string }) => line.id === heater!.id).destinationType).toBe("overhead");

    const historyAfter = await request(app).get("/vendor-documents?queue=history");
    expect(historyAfter.body.records.some((row: { id: string }) => row.id === invoiceId)).toBe(true);
    const intakeAfter = await request(app).get("/vendor-documents?queue=intake");
    expect(intakeAfter.body.records.some((row: { id: string }) => row.id === invoiceId)).toBe(false);

    const unlinked = await request(app).patch(`/vendor-documents/${invoiceId}`).send({
      lines: [
        { id: fitting!.id, description: fitting!.description, quantity: fitting!.quantity, unitPrice: fitting!.unitPrice, totalPrice: fitting!.totalPrice, destinationType: "inventory", destinationId: null, inventoryItemId: "" },
        { id: heater!.id, description: heater!.description, quantity: heater!.quantity, unitPrice: heater!.unitPrice, totalPrice: heater!.totalPrice, destinationType: "overhead", destinationId: null },
      ],
    });
    expect(unlinked.status).toBe(200);
    const stillNeedsLink = await request(app).post(`/vendor-documents/${invoiceId}/receipt`);
    expect(stillNeedsLink.status).toBe(400);
    expect(stillNeedsLink.body.error).toMatch(/inventory line/);

    const relinked = await request(app).post(`/vendor-documents/${invoiceId}/lines/${fitting!.id}/inventory-link`).send({ inventoryItemId: inventoryItem });
    expect(relinked.status).toBe(200);

    const stockBefore = await db.execute(sql`SELECT quantity FROM inventory_items WHERE id=${inventoryItem}`);
    const heaterStockBefore = await db.execute(sql`SELECT count(*)::int AS n FROM inventory_items WHERE tenant_id=${tenant} AND (sku=${"2F350W"} OR lower(name) LIKE ${"%heater%"})`);
    const receipt = await request(app).post(`/vendor-documents/${invoiceId}/receipt`);
    expect(receipt.status, JSON.stringify(receipt.body)).toBe(201);
    expect(receipt.body.lines).toHaveLength(1);
    expect(receipt.body.lines[0].inventoryItemId).toBe(inventoryItem);
    expect(receipt.body.lines.some((line: { item: string }) => /heater|2F350W/i.test(line.item))).toBe(false);

    const received = await request(app).post(`/vendor-documents/${invoiceId}/receipt/receive`);
    expect(received.status).toBe(200);
    const stockAfter = await db.execute(sql`SELECT quantity FROM inventory_items WHERE id=${inventoryItem}`);
    expect(Number(stockAfter.rows[0].quantity)).toBe(Number(stockBefore.rows[0].quantity) + Number(fitting!.quantity));
    const heaterStockAfter = await db.execute(sql`SELECT count(*)::int AS n FROM inventory_items WHERE tenant_id=${tenant} AND (sku=${"2F350W"} OR lower(name) LIKE ${"%heater%"})`);
    expect(Number(heaterStockAfter.rows[0].n)).toBe(Number(heaterStockBefore.rows[0].n));

    const saved = await request(app).get(`/vendor-documents/${invoiceId}`);
    expect(Number(saved.body.totalAmount)).toBe(136.32);
    expect(Number(saved.body.taxAmount)).toBe(8.32);
    expect(saved.body.lines).toHaveLength(2);
  });
});
