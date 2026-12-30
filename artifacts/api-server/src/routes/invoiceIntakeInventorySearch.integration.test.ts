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

describe.skipIf(!RUN)("invoice intake inventory search", () => {
  const app = express();
  app.use(express.json());
  let client: { query: (text: string) => Promise<unknown>; release: () => void };
  let tenant = 0;
  let otherTenant = 0;
  let owner = 0;
  let vendorId = 0;
  let invoiceId = "";
  let lineId = "";
  let otherInvoice = "";
  let hiddenItem = 0;
  let otherItem = 0;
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

  async function insertInvoice(companyId: number, vendor: number | null, number: string, description: string, sku: string) {
    const documentId = randomUUID();
    const id = randomUUID();
    const line = randomUUID();
    await db.execute(sql`INSERT INTO document_uploads (id, company_id, file_url, file_name, file_type, processed_status)
      VALUES (${documentId}, ${companyId}, ${"data:application/pdf;base64,JVBERi0xLjQKCiUlRU9G"}, ${"invoice.pdf"}, ${"pdf"}, ${"pending"})`);
    await db.execute(sql`INSERT INTO vendor_invoice_records (id, company_id, document_id, vendor_id, invoice_number, invoice_date, total_amount, payment_status, vendor_confirmed)
      VALUES (${id}, ${companyId}, ${documentId}, ${vendor}, ${number}, ${"2026-12-01"}, ${20}, ${"unpaid"}, ${false})`);
    await db.execute(sql`INSERT INTO vendor_invoice_line_items (id, invoice_id, description, quantity, unit_price, total_price, destination_type, bbox)
      VALUES (${line}, ${id}, ${description}, ${2}, ${10}, ${20}, ${"overhead"}, ${JSON.stringify({ sku, unit: "each" })}::jsonb)`);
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
        const name = `inventory_search_${++savepoint}`;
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

    tenant = (await db.insert(tenantsTable).values({ name: `Search ${suffix}`, timezone: "America/Denver" }).returning())[0].id;
    otherTenant = (await db.insert(tenantsTable).values({ name: `Other search ${suffix}` }).returning())[0].id;
    owner = (await db.insert(usersTable).values({
      tenantId: tenant, role: "company_owner", name: "owner", email: `owner-search-${suffix}@example.invalid`, passwordHash: "mock",
    }).returning())[0].id;
    vendorId = (await db.insert(vendorsTable).values({ tenantId: tenant, name: "Acme Supply" }).returning())[0].id;
    const otherVendor = (await db.insert(vendorsTable).values({ tenantId: otherTenant, name: "Other Supply" }).returning())[0].id;

    for (let index = 1; index <= 55; index += 1) {
      const label = String(index).padStart(2, "0");
      await db.execute(sql`INSERT INTO inventory_items (tenant_id, name, sku, unit_price, quantity, unit, category)
        VALUES (${tenant}, ${`Filler part ${label}`}, ${`FIL-${label}`}, ${3}, ${1}, ${"each"}, ${"Fillers"})`);
    }
    const hidden = await db.execute(sql`INSERT INTO inventory_items (tenant_id, name, sku, unit_price, quantity, unit, category, description)
      VALUES (${tenant}, ${"Hidden hedge shears"}, ${"HDG-99"}, ${42}, ${2}, ${"each"}, ${"Tools"}, ${"Long reach hedge shears"}) RETURNING id`);
    hiddenItem = Number(hidden.rows[0].id);
    const foreign = await db.execute(sql`INSERT INTO inventory_items (tenant_id, name, sku, unit_price, quantity, unit)
      VALUES (${otherTenant}, ${"Hidden hedge shears"}, ${"HDG-99"}, ${9}, ${1}, ${"each"}) RETURNING id`);
    otherItem = Number(foreign.rows[0].id);

    const matched = await insertInvoice(tenant, vendorId, "S-1", "Hedge shears", "HDG-99");
    invoiceId = matched.id;
    lineId = matched.line;
    otherInvoice = (await insertInvoice(otherTenant, otherVendor, "Z-1", "Other part", "ZZ-1")).id;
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

  it("finds any tenant part, filters history by the linked item, and keeps AI grants and dollars in place", async () => {
    const firstPage = await request(app).get("/vendor-documents/inventory-search");
    expect(firstPage.status).toBe(200);
    expect(firstPage.body.records.length).toBeLessThanOrEqual(50);
    expect(firstPage.body.total).toBeGreaterThan(55);
    expect(firstPage.body.records.some((row: { sku: string }) => row.sku === "HDG-99")).toBe(false);

    const bySku = await request(app).get("/vendor-documents/inventory-search?q=HDG-99");
    expect(bySku.status).toBe(200);
    expect(bySku.body.records).toHaveLength(1);
    expect(bySku.body.records[0].id).toBe(hiddenItem);

    const filler = await request(app).get("/vendor-documents/inventory-search?q=FIL-01");
    expect(filler.body.records).toHaveLength(1);
    const pinned = await request(app).get(`/vendor-documents/inventory-search?q=FIL-01&id=${hiddenItem}`);
    expect(pinned.status).toBe(200);
    expect(pinned.body.total).toBe(1);
    expect(pinned.body.records.map((row: { sku: string }) => row.sku)).toEqual(["FIL-01"]);
    expect(bySku.body.records[0].name).toBe("Hidden hedge shears");
    expect(bySku.body.records[0].unitPrice).toBe(42);
    expect(bySku.body.records.some((row: { id: number }) => row.id === otherItem)).toBe(false);

    const byCategory = await request(app).get("/vendor-documents/inventory-search?q=Tools");
    expect(byCategory.body.records.some((row: { id: number }) => row.id === hiddenItem)).toBe(true);

    const pageTwo = await request(app).get("/vendor-documents/inventory-search?page=2&limit=50");
    expect(pageTwo.status).toBe(200);
    expect(pageTwo.body.records.some((row: { sku: string }) => row.sku === "HDG-99")).toBe(true);

    const suggested = await request(app).get("/vendor-documents/inventory-search?suggestSku=HDG-99&suggestName=Hidden%20hedge%20shears");
    expect(suggested.body.suggestions.some((row: { id: number }) => row.id === hiddenItem)).toBe(true);

    const fromLine = await request(app).get("/vendor-documents/inventory-search?suggestName=Hedge%20shears%20HDG-99");
    expect(fromLine.body.suggestions.some((row: { id: number }) => row.id === hiddenItem)).toBe(true);

    const linked = await request(app).post(`/vendor-documents/${invoiceId}/lines/${lineId}/inventory-link`).send({ inventoryItemId: hiddenItem });
    expect(linked.status).toBe(200);

    const history = await request(app).get("/vendor-documents?inventory=HDG-99");
    expect(history.status).toBe(200);
    expect(history.body.records.map((row: { id: string }) => row.id)).toEqual([invoiceId]);
    expect(history.body.records[0].lines[0].inventoryItemSku).toBe("HDG-99");

    const reader = await request(app).post("/ai-employees").send({ name: "Search Reader" });
    const writer = await request(app).post("/ai-employees").send({ name: "Search Writer" });
    const closed = await request(app).post("/ai-employees").send({ name: "Search Closed" });
    expect((await request(app).patch(`/ai-employees/${reader.body.id}`).send({ areas: { invoiceIntake: "view" } })).status).toBe(200);
    expect((await request(app).patch(`/ai-employees/${writer.body.id}`).send({ areas: { invoiceIntake: "edit" }, reportAmounts: true })).status).toBe(200);

    expect((await asEmployee(closed.body.apiCode, closed.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "invoiceIntake", mode: "view", change: { kind: "inventory", q: "HDG-99" },
    })).status).toBe(403);

    const hiddenSearch = await asEmployee(reader.body.apiCode, reader.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "invoiceIntake", mode: "view", change: { kind: "inventory", q: "HDG-99" },
    });
    expect(hiddenSearch.status).toBe(200);
    expect(hiddenSearch.body.record.records[0].id).toBe(hiddenItem);
    expect(hiddenSearch.body.record.records[0].unitPrice).toBeUndefined();
    expect(hiddenSearch.body.record.records.some((row: { id: number }) => row.id === otherItem)).toBe(false);

    const priced = await asEmployee(writer.body.apiCode, writer.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "invoiceIntake", mode: "view", change: { kind: "inventory", q: "hedge shears" },
    });
    expect(priced.status).toBe(200);
    expect(priced.body.record.records[0].unitPrice).toBe(42);

    const listed = await asEmployee(reader.body.apiCode, reader.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "invoiceIntake", mode: "view", change: { inventory: "Hidden hedge shears" },
    });
    expect(listed.status).toBe(200);
    expect(listed.body.record.records.map((row: { id: string }) => row.id)).toEqual([invoiceId]);
    expect(listed.body.record.records.some((row: { id: string }) => row.id === otherInvoice)).toBe(false);

    const paged = await asEmployee(reader.body.apiCode, reader.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "invoiceIntake", mode: "view", change: { page: 1, limit: 10, inventory: "HDG-99" },
    });
    expect(paged.status).toBe(200);
    expect(paged.body.record.records.map((row: { id: string }) => row.id)).toEqual([invoiceId]);

    expect((await asEmployee(reader.body.apiCode, reader.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "invoiceIntake", mode: "view", change: { kind: "inventory", q: "HDG-99" }, tenantId: otherTenant,
    })).status).toBe(403);

    const createdLine = await insertInvoice(tenant, vendorId, "S-3", "Spring fertilizer", "FERT-50");
    const created = await request(app).post(`/vendor-documents/${createdLine.id}/lines/${createdLine.line}/inventory-part`).send({
      name: "Spring fertilizer",
      sku: "FERT-50",
      category: "Fertilizer",
      type: "Bagged product",
      size: "50 lb",
      unitCost: 42.5,
      purchaseSize: 50,
      purchaseUnit: "lb",
      usageUnit: "lb",
      coverageAmount: 5000,
      coverageUnit: "sqft",
      description: "Seasonal fertilizer",
    });
    expect(created.status).toBe(201);
    expect(created.body.created).toBe(true);
    const saved = await db.execute(sql`SELECT category, purchase_size AS "purchaseSize", coverage_amount AS "coverageAmount", quantity FROM inventory_items WHERE id=${created.body.inventoryItemId}`);
    expect(saved.rows[0].category).toBe("Fertilizer");
    expect(Number(saved.rows[0].purchaseSize)).toBe(50);
    expect(Number(saved.rows[0].coverageAmount)).toBe(5000);
    expect(Number(saved.rows[0].quantity)).toBe(0);

    const unmatched = await insertInvoice(tenant, vendorId, "S-2", "Spare shears", "HDG-99");
    const link = await asEmployee(writer.body.apiCode, writer.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "invoiceIntake", mode: "edit",
      change: { invoiceId: unmatched.id, action: "link_inventory", lineId: unmatched.line, inventoryItemId: hiddenItem },
    });
    expect(link.status).toBe(200);
    expect(link.body.record.inventoryItemId).toBe(hiddenItem);

    const foreignLink = await asEmployee(writer.body.apiCode, writer.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "invoiceIntake", mode: "edit",
      change: { invoiceId: unmatched.id, action: "link_inventory", lineId: unmatched.line, inventoryItemId: otherItem },
    });
    expect(foreignLink.status).toBe(400);

    const noDollars = await request(app).post("/ai-employees").send({ name: "Search Writer No Dollars" });
    expect((await request(app).patch(`/ai-employees/${noDollars.body.id}`).send({ areas: { invoiceIntake: "edit" } })).status).toBe(200);
    const pricedLine = await insertInvoice(tenant, vendorId, "S-4", "Dollar hidden seed", "SEED-1");
    const hiddenCost = await asEmployee(noDollars.body.apiCode, noDollars.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "invoiceIntake", mode: "edit",
      change: {
        invoiceId: pricedLine.id, action: "create_inventory_part", lineId: pricedLine.line,
        name: "Dollar hidden seed", sku: "SEED-1", category: "Seed", unitCost: 99, taxInclusiveUnitCost: 99,
      },
    });
    expect(hiddenCost.status).toBe(200);
    const seed = await db.execute(sql`SELECT unit_price AS "unitPrice", category FROM inventory_items WHERE id=${hiddenCost.body.record.inventoryItemId}`);
    expect(Number(seed.rows[0].unitPrice)).toBe(10);
    expect(seed.rows[0].category).toBe("Seed");
  });
});
