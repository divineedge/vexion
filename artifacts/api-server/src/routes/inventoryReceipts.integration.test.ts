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
import aiRouter from "./aiEmployees";
import apiRouter from "./aiEmployeeApi";
import vendorDocumentsRouter from "./vendorDocuments";

const RUN = !!process.env.DATABASE_URL;

describe.skipIf(!RUN)("inventory receipts from vendor invoices", () => {
  const app = express();
  app.use(express.json());
  let client: { query: (text: string) => Promise<unknown>; release: () => void };
  let tenant = 0;
  let otherTenant = 0;
  let owner = 0;
  let vendorId = 0;
  let invoiceId = "";
  let lineId = "";
  let unmatchedInvoice = "";
  let unmatchedLine = "";
  let existingItem = 0;
  let otherInvoice = "";
  const suffix = randomBytes(4).toString("hex");

  app.use((req, _res, next) => {
    Object.assign(req, { verifiedTenantId: tenant, verifiedUserId: owner });
    next();
  });
  app.use(aiRouter);
  app.use(apiRouter);
  app.use(vendorDocumentsRouter);

  const asEmployee = (apiCode: string, accessCode: string) => ({
    post: (path: string) => request(app).post(path).set("authorization", `Bearer ${apiCode}`).set("x-access-code", accessCode),
  });

  async function insertInvoice(companyId: number, vendor: number | null, number: string, description: string, sku: string, quantity: number, unitPrice: number) {
    const documentId = randomUUID();
    const id = randomUUID();
    const line = randomUUID();
    await db.execute(sql`INSERT INTO document_uploads (id, company_id, file_url, file_name, file_type, processed_status)
      VALUES (${documentId}, ${companyId}, ${"data:application/pdf;base64,JVBERi0xLjQKCiUlRU9G"}, ${"invoice.pdf"}, ${"pdf"}, ${"pending"})`);
    await db.execute(sql`INSERT INTO vendor_invoice_records (id, company_id, document_id, vendor_id, invoice_number, invoice_date, total_amount, payment_status, vendor_confirmed)
      VALUES (${id}, ${companyId}, ${documentId}, ${vendor}, ${number}, ${"2026-12-01"}, ${quantity * unitPrice}, ${"unpaid"}, ${false})`);
    await db.execute(sql`INSERT INTO vendor_invoice_line_items (id, invoice_id, description, quantity, unit_price, total_price, destination_type, bbox)
      VALUES (${line}, ${id}, ${description}, ${quantity}, ${unitPrice}, ${quantity * unitPrice}, ${"inventory"}, ${JSON.stringify({ sku, unit: "each" })}::jsonb)`);
    return { id, line };
  }

  beforeAll(async () => {
    await installAdditiveSettingsSchema();
    client = await pool.connect() as unknown as typeof client;
    await client.query("BEGIN");
    let savepoint = 0;
    const base = drizzle(client as never);
    holder.connection = new Proxy(base, { get(target, key) {
      if (key === "transaction") return async (fn: (tx: unknown) => Promise<unknown>) => {
        const name = `inventory_receipt_${++savepoint}`;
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

    tenant = (await db.insert(tenantsTable).values({ name: `Receipt ${suffix}`, timezone: "America/Denver" }).returning())[0].id;
    otherTenant = (await db.insert(tenantsTable).values({ name: `Other receipt ${suffix}` }).returning())[0].id;
    owner = (await db.insert(usersTable).values({
      tenantId: tenant, role: "company_owner", name: "owner", email: `owner-receipt-${suffix}@example.invalid`, passwordHash: "mock",
    }).returning())[0].id;
    vendorId = (await db.insert(vendorsTable).values({ tenantId: tenant, name: "Acme Supply" }).returning())[0].id;
    const otherVendor = (await db.insert(vendorsTable).values({ tenantId: otherTenant, name: "Other Supply" }).returning())[0].id;
    const created = await db.execute(sql`INSERT INTO inventory_items (tenant_id, name, sku, unit_price, quantity, unit)
      VALUES (${tenant}, ${"Mower blade"}, ${"BLD-1"}, ${8}, ${4}, ${"each"}) RETURNING id`);
    existingItem = Number(created.rows[0].id);
    const matched = await insertInvoice(tenant, vendorId, "R-1", "Mower blade", "BLD-1", 2, 10);
    invoiceId = matched.id;
    lineId = matched.line;
    const unmatched = await insertInvoice(tenant, vendorId, "R-2", "New trimmer head", "TH-9", 3, 12);
    unmatchedInvoice = unmatched.id;
    unmatchedLine = unmatched.line;
    otherInvoice = (await insertInvoice(otherTenant, otherVendor, "Z-1", "Other part", "ZZ-1", 1, 5)).id;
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

  it("exposes lines, creates pending receipts, adds unmatched parts without stock, and never double-counts", async () => {
    const opened = await request(app).get(`/vendor-documents/${invoiceId}`);
    expect(opened.status).toBe(200);
    expect(opened.body.lines[0].sku).toBe("BLD-1");
    expect(Number(opened.body.lines[0].quantity)).toBe(2);

    const reader = await request(app).post("/ai-employees").send({ name: "Receipt Reader" });
    const writer = await request(app).post("/ai-employees").send({ name: "Receipt Writer" });
    const drafter = await request(app).post("/ai-employees").send({ name: "Receipt Drafter" });
    const closed = await request(app).post("/ai-employees").send({ name: "Receipt Closed" });
    expect((await request(app).patch(`/ai-employees/${reader.body.id}`).send({ areas: { invoiceIntake: "view" } })).status).toBe(200);
    expect((await request(app).patch(`/ai-employees/${writer.body.id}`).send({ areas: { invoiceIntake: "edit" }, reportAmounts: true })).status).toBe(200);
    expect((await request(app).patch(`/ai-employees/${drafter.body.id}`).send({ areas: { invoiceIntake: "draft" } })).status).toBe(200);

    const listed = await asEmployee(reader.body.apiCode, reader.body.accessCode).post("/ai-employee-api/v1/work").send({ area: "invoiceIntake", mode: "view" });
    expect(listed.status).toBe(200);
    const listedRow = listed.body.record.records.find((row: { id: string }) => row.id === invoiceId);
    expect(listedRow.lines[0].item).toBe("Mower blade");
    expect(listedRow.lines[0].sku).toBe("BLD-1");
    expect(listedRow.lines[0].unitCost).toBeUndefined();
    expect(listed.body.record.records.some((row: { id: string }) => row.id === otherInvoice)).toBe(false);

    const viewed = await asEmployee(writer.body.apiCode, writer.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "invoiceIntake", mode: "view", change: { invoiceId },
    });
    expect(viewed.body.record.lines[0].unitCost).toBe(10);
    expect(viewed.body.record.lines[0].inventoryItemId).toBeNull();

    expect((await asEmployee(closed.body.apiCode, closed.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "invoiceIntake", mode: "edit", change: { invoiceId, action: "create_receipt" },
    })).status).toBe(403);
    expect((await asEmployee(reader.body.apiCode, reader.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "invoiceIntake", mode: "view", tenantId: otherTenant,
    })).status).toBe(403);

    const drafted = await asEmployee(drafter.body.apiCode, drafter.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "invoiceIntake", mode: "edit", change: { invoiceId, action: "create_receipt" },
    });
    expect(drafted.status).toBe(200);
    expect(drafted.body.record.status).toBe("pending");
    expect((await request(app).get("/inventory-receipts")).body.records.length).toBe(0);
    expect((await request(app).post(`/ai-employee-drafts/${drafted.body.record.draftId}/approve`)).status).toBe(200);

    const pending = await request(app).get(`/vendor-documents/${invoiceId}`);
    expect(pending.body.receipt.status).toBe("pending");
    expect(pending.body.lines[0].inventoryItemId).toBe(existingItem);
    const stockBefore = await db.execute(sql`SELECT quantity, unit_price AS "unitPrice" FROM inventory_items WHERE id=${existingItem}`);
    expect(Number(stockBefore.rows[0].quantity)).toBe(4);
    expect(Number(stockBefore.rows[0].unitPrice)).toBe(8);

    const second = await asEmployee(writer.body.apiCode, writer.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "invoiceIntake", mode: "edit", change: { invoiceId, action: "create_receipt" },
    });
    expect(second.status).toBe(409);

    const received = await request(app).post(`/vendor-documents/${invoiceId}/receipt/receive`);
    expect(received.status).toBe(200);
    expect(received.body.status).toBe("received");
    const stockAfter = await db.execute(sql`SELECT quantity, unit_price AS "unitPrice" FROM inventory_items WHERE id=${existingItem}`);
    expect(Number(stockAfter.rows[0].quantity)).toBe(6);
    expect(Number(stockAfter.rows[0].unitPrice)).toBe(10);

    const again = await request(app).post(`/vendor-documents/${invoiceId}/receipt/receive`);
    expect(again.status).toBe(200);
    const stockAgain = await db.execute(sql`SELECT quantity FROM inventory_items WHERE id=${existingItem}`);
    expect(Number(stockAgain.rows[0].quantity)).toBe(6);

    const posted = await request(app).post(`/vendor-documents/${invoiceId}/commit`).send({
      vendorConfirmed: true,
      vendorId,
      invoiceNumber: "R-1",
      invoiceDate: "2026-12-01",
      totalAmount: 20,
      lines: [{ id: lineId, description: "Mower blade", quantity: 2, unitPrice: 10, totalPrice: 20, destinationType: "inventory", destinationId: String(existingItem), sku: "BLD-1", unit: "each" }],
    });
    expect(posted.status).toBe(200);
    const stockAfterCommit = await db.execute(sql`SELECT quantity FROM inventory_items WHERE id=${existingItem}`);
    expect(Number(stockAfterCommit.rows[0].quantity)).toBe(6);

    const unmatchedCreate = await asEmployee(writer.body.apiCode, writer.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "invoiceIntake", mode: "edit", change: { invoiceId: unmatchedInvoice, action: "create_receipt" },
    });
    expect(unmatchedCreate.status).toBe(400);

    const added = await asEmployee(writer.body.apiCode, writer.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "invoiceIntake", mode: "edit", change: { invoiceId: unmatchedInvoice, action: "create_inventory_part", lineId: unmatchedLine },
    });
    expect(added.status).toBe(200);
    expect(added.body.record.created).toBe(true);
    expect(added.body.record.quantity).toBe(0);
    const newItem = Number(added.body.record.inventoryItemId);
    const createdStock = await db.execute(sql`SELECT quantity, unit_price AS "unitPrice", sku FROM inventory_items WHERE id=${newItem} AND tenant_id=${tenant}`);
    expect(Number(createdStock.rows[0].quantity)).toBe(0);
    expect(Number(createdStock.rows[0].unitPrice)).toBe(12);
    expect(createdStock.rows[0].sku).toBe("TH-9");

    const reused = await request(app).post(`/vendor-documents/${unmatchedInvoice}/lines/${unmatchedLine}/inventory-part`).send({ name: "New trimmer head", sku: "TH-9" });
    expect(reused.status).toBe(201);
    expect(reused.body.reused).toBe(true);
    expect(reused.body.inventoryItemId).toBe(newItem);
    const countParts = await db.execute(sql`SELECT count(*)::int AS n FROM inventory_items WHERE tenant_id=${tenant} AND sku=${"TH-9"}`);
    expect(Number(countParts.rows[0].n)).toBe(1);

    const receipt = await request(app).post(`/vendor-documents/${unmatchedInvoice}/receipt`);
    expect(receipt.status).toBe(201);
    expect(receipt.body.status).toBe("pending");
    const stillZero = await db.execute(sql`SELECT quantity FROM inventory_items WHERE id=${newItem}`);
    expect(Number(stillZero.rows[0].quantity)).toBe(0);

    const receivedNew = await request(app).post(`/vendor-documents/${unmatchedInvoice}/receipt/receive`);
    expect(receivedNew.status).toBe(200);
    const afterReceive = await db.execute(sql`SELECT quantity FROM inventory_items WHERE id=${newItem}`);
    expect(Number(afterReceive.rows[0].quantity)).toBe(3);

    const receipts = await asEmployee(reader.body.apiCode, reader.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "invoiceIntake", mode: "view", change: { kind: "receipts" },
    });
    expect(receipts.status).toBe(200);
    expect(receipts.body.record.records.some((row: { invoiceId: string }) => row.invoiceId === invoiceId)).toBe(true);
    expect(receipts.body.record.records.find((row: { invoiceId: string }) => row.invoiceId === invoiceId).lines[0].unitCost).toBeUndefined();
  });
});
