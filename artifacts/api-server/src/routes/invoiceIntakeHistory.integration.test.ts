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

describe.skipIf(!RUN)("invoice intake history", () => {
  const app = express();
  app.use(express.json());
  let client: { query: (text: string) => Promise<unknown>; release: () => void };
  let tenant = 0;
  let otherTenant = 0;
  let owner = 0;
  let vendorId = 0;
  let invoiceId = "";
  let duplicateId = "";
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
    get: (path: string) => request(app).get(path).set("authorization", `Bearer ${apiCode}`).set("x-access-code", accessCode),
  });

  async function insertInvoice(companyId: number, vendor: number | null, number: string, amount: number, confirmed = false) {
    const documentId = randomUUID();
    const id = randomUUID();
    await db.execute(sql`INSERT INTO document_uploads (id, company_id, file_url, file_name, file_type, processed_status)
      VALUES (${documentId}, ${companyId}, ${"data:application/pdf;base64,JVBERi0xLjQKCiUlRU9G"}, ${"invoice.pdf"}, ${"pdf"}, ${confirmed ? "processed" : "pending"})`);
    await db.execute(sql`INSERT INTO vendor_invoice_records (id, company_id, document_id, vendor_id, invoice_number, invoice_date, total_amount, payment_status, vendor_confirmed)
      VALUES (${id}, ${companyId}, ${documentId}, ${vendor}, ${number}, ${"2026-12-01"}, ${amount}, ${"unpaid"}, ${confirmed})`);
    await db.execute(sql`INSERT INTO vendor_invoice_line_items (id, invoice_id, description, quantity, unit_price, total_price, destination_type)
      VALUES (${randomUUID()}, ${id}, ${"Mower blade"}, ${2}, ${10}, ${20}, ${confirmed ? "inventory" : "overhead"})`);
    return id;
  }

  beforeAll(async () => {
    await installAdditiveSettingsSchema();
    client = await pool.connect() as unknown as typeof client;
    await client.query("BEGIN");
    let savepoint = 0;
    const base = drizzle(client as never);
    holder.connection = new Proxy(base, { get(target, key) {
      if (key === "transaction") return async (fn: (tx: unknown) => Promise<unknown>) => {
        const name = `invoice_history_${++savepoint}`;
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

    tenant = (await db.insert(tenantsTable).values({ name: `Invoice ${suffix}`, timezone: "America/Denver" }).returning())[0].id;
    otherTenant = (await db.insert(tenantsTable).values({ name: `Other invoice ${suffix}` }).returning())[0].id;
    owner = (await db.insert(usersTable).values({
      tenantId: tenant, role: "company_owner", name: "owner", email: `owner-invoice-${suffix}@example.invalid`, passwordHash: "mock",
    }).returning())[0].id;
    vendorId = (await db.insert(vendorsTable).values({ tenantId: tenant, name: "Acme Fuel" }).returning())[0].id;
    const otherVendor = (await db.insert(vendorsTable).values({ tenantId: otherTenant, name: "Other Fuel" }).returning())[0].id;
    invoiceId = await insertInvoice(tenant, vendorId, "A-14", 362, true);
    duplicateId = await insertInvoice(tenant, vendorId, "A-14", 362, false);
    otherInvoice = await insertInvoice(otherTenant, otherVendor, "Z-9", 999, false);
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

  it("lists, opens, edits, flags duplicates, and keeps AI grants, dollars, drafts, and tenant isolation", async () => {
    const office = await request(app).get("/vendor-documents");
    expect(office.status).toBe(200);
    expect(office.body.records.map((row: { id: string }) => row.id).sort()).toEqual([invoiceId, duplicateId].sort());
    expect(office.body.records.every((row: { duplicate: boolean }) => row.duplicate)).toBe(true);
    expect(office.body.records.find((row: { id: string }) => row.id === invoiceId).importedIntoInventory).toBe(true);
    expect(office.body.records.some((row: { id: string }) => row.id === otherInvoice)).toBe(false);

    const opened = await request(app).get(`/vendor-documents/${invoiceId}`);
    expect(opened.status).toBe(200);
    expect(opened.body.lines.length).toBe(1);
    expect(opened.body.fileUrl).toContain(invoiceId);

    const edited = await request(app).patch(`/vendor-documents/${invoiceId}`).send({ invoiceNumber: "A-14", totalAmount: 362, paymentStatus: "paid" });
    expect(edited.status).toBe(200);
    expect(edited.body.paymentStatus).toBe("paid");

    const blocked = await request(app).post("/vendor-documents").send({
      fileName: "again.pdf",
      fileUrl: "data:application/pdf;base64,JVBERi0xLjQK",
      vendorName: "Acme Fuel",
      ocrText: "Acme Fuel\nInvoice # A-14\nTotal $362.00",
    });
    expect(blocked.status).toBe(409);
    expect(blocked.body.duplicate).toBe(true);

    expect((await request(app).delete(`/vendor-documents/${duplicateId}`).send({})).status).toBe(400);
    expect((await request(app).delete(`/vendor-documents/${invoiceId}`).send({ confirm: true })).status).toBe(409);

    const reader = await request(app).post("/ai-employees").send({ name: "Invoice Reader" });
    const writer = await request(app).post("/ai-employees").send({ name: "Invoice Writer" });
    const drafter = await request(app).post("/ai-employees").send({ name: "Invoice Drafter" });
    const closed = await request(app).post("/ai-employees").send({ name: "Invoice Closed" });
    expect((await request(app).patch(`/ai-employees/${reader.body.id}`).send({ areas: { invoiceIntake: "view" } })).status).toBe(200);
    expect((await request(app).patch(`/ai-employees/${writer.body.id}`).send({ areas: { invoiceIntake: "edit" }, reportAmounts: true })).status).toBe(200);
    expect((await request(app).patch(`/ai-employees/${drafter.body.id}`).send({ areas: { invoiceIntake: "draft" } })).status).toBe(200);

    const api = asEmployee(reader.body.apiCode, reader.body.accessCode);
    const listed = await api.post("/ai-employee-api/v1/work").send({ area: "invoiceIntake", mode: "view" });
    expect(listed.status).toBe(200);
    expect(listed.body.record.records.find((row: { id: string }) => row.id === invoiceId).totalAmount).toBeUndefined();
    expect(listed.body.record.records.some((row: { id: string }) => row.id === otherInvoice)).toBe(false);

    const viewed = await api.post("/ai-employee-api/v1/work").send({ area: "invoiceIntake", mode: "view", change: { invoiceId } });
    expect(viewed.status).toBe(200);
    expect(viewed.body.record.lines.length).toBe(1);
    expect(viewed.body.record.totalAmount).toBeUndefined();
    expect((await api.get(`/ai-employee-api/v1/invoice-intake/${invoiceId}/file`)).status).toBe(200);

    expect((await asEmployee(closed.body.apiCode, closed.body.accessCode).post("/ai-employee-api/v1/work").send({ area: "invoiceIntake", mode: "view" })).status).toBe(403);
    expect((await api.post("/ai-employee-api/v1/work").send({ area: "invoiceIntake", mode: "view", tenantId: otherTenant })).status).toBe(403);

    const drafted = await asEmployee(drafter.body.apiCode, drafter.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "invoiceIntake", mode: "edit", change: { invoiceId, paymentStatus: "unpaid" },
    });
    expect(drafted.status).toBe(200);
    expect(drafted.body.record.status).toBe("pending");
    expect((await request(app).get(`/vendor-documents/${invoiceId}`)).body.paymentStatus).toBe("paid");
    expect((await request(app).post(`/ai-employee-drafts/${drafted.body.record.draftId}/approve`)).status).toBe(200);
    expect((await request(app).get(`/vendor-documents/${invoiceId}`)).body.paymentStatus).toBe("unpaid");

    const writerApi = asEmployee(writer.body.apiCode, writer.body.accessCode);
    const priced = await writerApi.post("/ai-employee-api/v1/work").send({ area: "invoiceIntake", mode: "view", change: { invoiceId } });
    expect(priced.body.record.totalAmount).toBe(362);
    const wrote = await writerApi.post("/ai-employee-api/v1/work").send({
      area: "invoiceIntake", mode: "edit", change: { invoiceId, invoiceNumber: "A-15", totalAmount: 362 },
    });
    expect(wrote.status).toBe(200);
    expect((await request(app).get(`/vendor-documents/${invoiceId}`)).body.invoiceNumber).toBe("A-15");
  });
});
