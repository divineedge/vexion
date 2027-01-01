import { randomBytes, randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db, ensureAiEmployeeAccessSchema, tenantsTable, usersTable } from "@workspace/db";
import { installAdditiveSettingsSchema } from "../lib/schemaSafety";
import inventoryRouter from "./inventory";
import aiRouter from "./aiEmployees";
import apiRouter from "./aiEmployeeApi";
import vendorDocumentsRouter from "./vendorDocuments";

const RUN = !!process.env.DATABASE_URL;

describe.skipIf(!RUN)("bookkeeper inventory API owner report", () => {
  const app = express();
  app.use(express.json({ limit: "8mb" }));
  let tenantId = 0;
  let ownerId = 0;
  const suffix = randomBytes(4).toString("hex");

  app.use((req, _res, next) => {
    Object.assign(req, { verifiedTenantId: tenantId, verifiedUserId: ownerId });
    next();
  });
  app.use(inventoryRouter);
  app.use(aiRouter);
  app.use(apiRouter);
  app.use(vendorDocumentsRouter);

  const asOwner = () => ({ "x-tenant-id": String(tenantId), "x-user-id": String(ownerId) });
  const asEmployee = (apiCode: string, accessCode: string) => ({
    post: (path: string) => request(app).post(path).set("authorization", `Bearer ${apiCode}`).set("x-access-code", accessCode),
  });

  beforeAll(async () => {
    await installAdditiveSettingsSchema();
    await ensureAiEmployeeAccessSchema();
    const [tenant] = await db.insert(tenantsTable).values({ name: `BK repro ${suffix}`, defaultMarkupPct: 20 }).returning();
    tenantId = tenant.id;
    ownerId = (await db.insert(usersTable).values({
      tenantId, name: "Owner", email: `owner-repro-${suffix}@example.invalid`, role: "company_owner",
    }).returning())[0].id;
  });

  afterAll(async () => {
    await db.delete(usersTable).where(eq(usersTable.tenantId, tenantId)).catch(() => undefined);
  });

  async function bookkeeper() {
    const created = await request(app).post("/ai-employees").set(asOwner()).send({ name: `Bookkeeper ${randomBytes(2).toString("hex")}` });
    expect(created.status).toBe(201);
    expect((await request(app).patch(`/ai-employees/${created.body.id}`).set(asOwner()).send({
      areas: { inventory: "draft", invoiceIntake: "draft" },
      reportAmounts: true,
    })).status).toBe(200);
    return created.body as { id: number; apiCode: string; accessCode: string };
  }

  it("saves a description edit after approval", async () => {
    const created = await request(app).post("/inventory").set(asOwner()).send({
      name: "Valve", sku: `DESC-${suffix}`, costPrice: 4, quantity: 1,
    });
    expect(created.status).toBe(201);
    const itemId = created.body.id as number;
    const drafter = await bookkeeper();
    const drafted = await asEmployee(drafter.apiCode, drafter.accessCode).post("/ai-employee-api/v1/work").send({
      area: "inventory", mode: "edit", recordId: itemId, change: { description: "Brass ball valve" },
    });
    expect(drafted.status, JSON.stringify(drafted.body)).toBe(200);
    expect(drafted.body.record.status).toBe("pending");
    expect((await request(app).post(`/ai-employee-drafts/${drafted.body.record.draftId}/approve`).set(asOwner())).status).toBe(200);
    const live = await request(app).get(`/inventory/${itemId}`).set(asOwner());
    expect(live.body.description).toBe("Brass ball valve");
  });

  it("lets the Bookkeeper draft a delete", async () => {
    const created = await request(app).post("/inventory").set(asOwner()).send({
      name: "Reducer", sku: `DEL2-${suffix}`, costPrice: 2, quantity: 0,
    });
    const itemId = created.body.id as number;
    const drafter = await bookkeeper();
    const drafted = await asEmployee(drafter.apiCode, drafter.accessCode).post("/ai-employee-api/v1/work").send({
      area: "inventory", mode: "edit", recordId: itemId, change: { action: "delete" },
    });
    expect(drafted.status, JSON.stringify(drafted.body)).toBe(200);
    expect(drafted.body.record.status).toBe("pending");
    expect(drafted.body.record.action).toBe("delete");
    expect((await request(app).get(`/inventory/${itemId}`).set(asOwner())).status).toBe(200);
    expect((await request(app).post(`/ai-employee-drafts/${drafted.body.record.draftId}/approve`).set(asOwner())).status).toBe(200);
    expect((await request(app).get(`/inventory/${itemId}`).set(asOwner())).status).toBe(404);
  });

  it("lets the Bookkeeper draft a merge of two items", async () => {
    const keep = await request(app).post("/inventory").set(asOwner()).send({
      name: "2 inch compression fitting", sku: `KEEP-${suffix}`, costPrice: 3, quantity: 2,
    });
    const dup = await request(app).post("/inventory").set(asOwner()).send({
      name: "2\" compression fitting", sku: `DUP-${suffix}`, costPrice: 3, quantity: 3,
    });
    const drafter = await bookkeeper();
    const drafted = await asEmployee(drafter.apiCode, drafter.accessCode).post("/ai-employee-api/v1/work").send({
      area: "inventory", mode: "edit", recordId: dup.body.id, change: { action: "merge", mergeIntoId: keep.body.id },
    });
    expect(drafted.status, JSON.stringify(drafted.body)).toBe(200);
    expect(drafted.body.record.action).toBe("merge");
    expect(drafted.body.record.status).toBe("pending");
    expect((await request(app).get(`/inventory/${dup.body.id}`).set(asOwner())).status).toBe(200);
    expect((await request(app).post(`/ai-employee-drafts/${drafted.body.record.draftId}/approve`).set(asOwner())).status).toBe(200);
    expect((await request(app).get(`/inventory/${dup.body.id}`).set(asOwner())).status).toBe(404);
    const kept = await request(app).get(`/inventory/${keep.body.id}`).set(asOwner());
    expect(kept.body.quantity).toBe(5);
  });

  it("saves a description when the Bookkeeper echoes the viewed item without recordId", async () => {
    const created = await request(app).post("/inventory").set(asOwner()).send({
      name: "Item like 139",
      sku: `LIKE139-${suffix}`,
      description: "Keep original",
      category: "Irrigation",
      costPrice: 9,
      quantity: 3,
      unit: "each",
    });
    expect(created.status).toBe(201);
    const itemId = created.body.id as number;
    const drafter = await bookkeeper();
    const viewed = await asEmployee(drafter.apiCode, drafter.accessCode).post("/ai-employee-api/v1/work").send({
      area: "inventory", mode: "view", recordId: itemId,
    });
    expect(viewed.status, JSON.stringify(viewed.body)).toBe(200);
    const before = await request(app).get("/inventory").set(asOwner());
    const drafted = await asEmployee(drafter.apiCode, drafter.accessCode).post("/ai-employee-api/v1/work").send({
      area: "inventory",
      mode: "edit",
      change: { ...viewed.body.record, description: "Saved from echoed item" },
    });
    expect(drafted.status, JSON.stringify(drafted.body)).toBe(200);
    expect(drafted.body.record.status).toBe("pending");
    expect(drafted.body.record.description).toBe("Saved from echoed item");
    const pending = await request(app).get("/ai-employee-drafts").set(asOwner());
    const draft = (pending.body.drafts as Array<{ id: number; payload?: { description?: string }; targetId?: number | null }>)
      .find((row) => row.id === drafted.body.record.draftId);
    expect(draft?.payload?.description).toBe("Saved from echoed item");
    expect((await request(app).get(`/inventory/${itemId}`).set(asOwner())).body.description).toBe("Keep original");
    expect((await request(app).post(`/ai-employee-drafts/${drafted.body.record.draftId}/approve`).set(asOwner())).status).toBe(200);
    const live = await request(app).get(`/inventory/${itemId}`).set(asOwner());
    expect(live.body.description).toBe("Saved from echoed item");
    const after = await request(app).get("/inventory").set(asOwner());
    expect((after.body as unknown[]).length).toBe((before.body as unknown[]).length);
  });

  it("saves a description from change.id on the Write grant path", async () => {
    const created = await request(app).post("/inventory").set(asOwner()).send({
      name: "Write echo valve", sku: `WID-${suffix}`, description: "Keep original", costPrice: 4, quantity: 1,
    });
    const itemId = created.body.id as number;
    const writer = await request(app).post("/ai-employees").set(asOwner()).send({ name: `Writer ${randomBytes(2).toString("hex")}` });
    expect((await request(app).patch(`/ai-employees/${writer.body.id}`).set(asOwner()).send({
      areas: { inventory: "edit" }, reportAmounts: true,
    })).status).toBe(200);
    const saved = await asEmployee(writer.body.apiCode, writer.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "inventory", mode: "edit", change: { id: itemId, description: "Written from item id" },
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.record.id).toBe(itemId);
    const live = await request(app).get(`/inventory/${itemId}`).set(asOwner());
    expect(live.body.description).toBe("Written from item id");
  });

  it("saves a description on the Write grant path", async () => {
    const created = await request(app).post("/inventory").set(asOwner()).send({
      name: "Write valve", sku: `WDESC-${suffix}`, costPrice: 4, quantity: 1,
    });
    const itemId = created.body.id as number;
    const writer = await request(app).post("/ai-employees").set(asOwner()).send({ name: `Writer ${randomBytes(2).toString("hex")}` });
    expect((await request(app).patch(`/ai-employees/${writer.body.id}`).set(asOwner()).send({
      areas: { inventory: "edit" }, reportAmounts: true,
    })).status).toBe(200);
    const saved = await asEmployee(writer.body.apiCode, writer.body.accessCode).post("/ai-employee-api/v1/work").send({
      area: "inventory", mode: "edit", recordId: itemId, change: { description: "Written description" },
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const live = await request(app).get(`/inventory/${itemId}`).set(asOwner());
    expect(live.body.description).toBe("Written description");
  });

  it("keeps custom markup when the Bookkeeper sends the viewed item with a new cost", async () => {
    const created = await request(app).post("/inventory").set(asOwner()).send({
      name: "Echo markup fitting", sku: `EMK-${suffix}`, costPrice: 10, markupPct: 35, quantity: 2,
    });
    const itemId = created.body.id as number;
    const viewed = await request(app).get(`/inventory/${itemId}`).set(asOwner());
    const drafter = await bookkeeper();
    const drafted = await asEmployee(drafter.apiCode, drafter.accessCode).post("/ai-employee-api/v1/work").send({
      area: "inventory",
      mode: "edit",
      recordId: itemId,
      change: { ...viewed.body, costPrice: 12, taxInclusiveUnitCost: 12 },
    });
    expect(drafted.status, JSON.stringify(drafted.body)).toBe(200);
    expect((await request(app).post(`/ai-employee-drafts/${drafted.body.record.draftId}/approve`).set(asOwner())).status).toBe(200);
    const live = await request(app).get(`/inventory/${itemId}`).set(asOwner());
    expect(live.body.costPrice).toBe(12);
    expect(live.body.markupPct).toBe(35);
  });

  it("accepts a Bookkeeper edit that echoes a per-foot item", async () => {
    const created = await request(app).post("/inventory").set(asOwner()).send({
      name: "Wire", sku: `WIRE-${suffix}`, costPrice: 0.4, quantity: 50, unit: "ft", usageUnit: "ft", purchaseUnit: "ft", purchaseSize: 100,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const viewed = await request(app).get(`/inventory/${created.body.id}`).set(asOwner());
    const drafter = await bookkeeper();
    const drafted = await asEmployee(drafter.apiCode, drafter.accessCode).post("/ai-employee-api/v1/work").send({
      area: "inventory", mode: "edit", recordId: created.body.id, change: { ...viewed.body, quantity: 40 },
    });
    expect(drafted.status, JSON.stringify(drafted.body)).toBe(200);
  });

  it("accepts ft usage unit on a Bookkeeper edit of a per-foot item", async () => {
    const created = await request(app).post("/inventory").set(asOwner()).send({
      name: "Poly pipe", sku: `FT-${suffix}`, costPrice: 1.2, quantity: 100, unit: "ft", usageUnit: "ft",
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const itemId = created.body.id as number;
    const viewed = await request(app).get(`/inventory/${itemId}`).set(asOwner());
    const drafter = await bookkeeper();
    const drafted = await asEmployee(drafter.apiCode, drafter.accessCode).post("/ai-employee-api/v1/work").send({
      area: "inventory",
      mode: "edit",
      recordId: itemId,
      change: { quantity: 90, usageUnit: viewed.body.usageUnit ?? viewed.body.unit, unit: viewed.body.unit },
    });
    expect(drafted.status, JSON.stringify(drafted.body)).toBe(200);
    expect((await request(app).post(`/ai-employee-drafts/${drafted.body.record.draftId}/approve`).set(asOwner())).status).toBe(200);
    const live = await request(app).get(`/inventory/${itemId}`).set(asOwner());
    expect(live.body.quantity).toBe(90);
    expect(String(live.body.usageUnit ?? live.body.unit).toLowerCase()).toMatch(/ft|feet/);
  });

  it("accepts pack as a purchase unit", async () => {
    const created = await request(app).post("/inventory").set(asOwner()).send({
      name: "IC570", sku: `PACK-${suffix}`, costPrice: 12, quantity: 5, unit: "each",
    });
    const itemId = created.body.id as number;
    const drafter = await bookkeeper();
    const drafted = await asEmployee(drafter.apiCode, drafter.accessCode).post("/ai-employee-api/v1/work").send({
      area: "inventory",
      mode: "edit",
      recordId: itemId,
      change: { purchaseSize: 5, purchaseUnit: "pack", usageUnit: "each" },
    });
    expect(drafted.status, JSON.stringify(drafted.body)).toBe(200);
    expect(drafted.body.record.status).toBe("pending");
    expect((await request(app).get(`/inventory/${itemId}`).set(asOwner())).body.purchaseUnit).not.toBe("pack");
    expect((await request(app).post(`/ai-employee-drafts/${drafted.body.record.draftId}/approve`).set(asOwner())).status).toBe(200);
    const live = await request(app).get(`/inventory/${itemId}`).set(asOwner());
    expect(live.body.purchaseUnit).toBe("pack");
    expect(live.body.purchaseSize).toBe(5);
    expect(live.body.usageUnit).toBe("each");
  });

  it("keeps custom markup when cost changes", async () => {
    const created = await request(app).post("/inventory").set(asOwner()).send({
      name: "Custom markup fitting", sku: `MK-${suffix}`, costPrice: 10, markupPct: 35, quantity: 2,
    });
    expect(created.body.markupPct).toBe(35);
    const itemId = created.body.id as number;
    const drafter = await bookkeeper();
    const drafted = await asEmployee(drafter.apiCode, drafter.accessCode).post("/ai-employee-api/v1/work").send({
      area: "inventory", mode: "edit", recordId: itemId, change: { costPrice: 12 },
    });
    expect(drafted.status, JSON.stringify(drafted.body)).toBe(200);
    expect((await request(app).post(`/ai-employee-drafts/${drafted.body.record.draftId}/approve`).set(asOwner())).status).toBe(200);
    const live = await request(app).get(`/inventory/${itemId}`).set(asOwner());
    expect(live.body.costPrice).toBe(12);
    expect(live.body.markupPct).toBe(35);
    expect(live.body.usesDefaultMarkup).toBe(false);
  });

  it("lets the Bookkeeper create a receipt when overhead lines are unlinked", async () => {
    const item = await request(app).post("/inventory").set(asOwner()).send({
      name: "PVC fitting", sku: `PVC-${suffix}`, costPrice: 4, quantity: 2,
    });
    const documentId = randomUUID();
    const invoiceId = randomUUID();
    const fittingLine = randomUUID();
    const heaterLine = randomUUID();
    await db.execute(sql`INSERT INTO document_uploads (id, company_id, file_url, file_name, file_type, processed_status)
      VALUES (${documentId}, ${tenantId}, ${"data:application/pdf;base64,JVBERi0xLjQKCiUlRU9G"}, ${"invoice.pdf"}, ${"pdf"}, ${"pending"})`);
    await db.execute(sql`INSERT INTO vendor_invoice_records (id, company_id, document_id, invoice_number, invoice_date, total_amount, payment_status, vendor_confirmed)
      VALUES (${invoiceId}, ${tenantId}, ${documentId}, ${`OVH-${suffix}`}, ${"2026-12-01"}, ${128}, ${"unpaid"}, ${false})`);
    await db.execute(sql`INSERT INTO vendor_invoice_line_items (id, invoice_id, description, quantity, unit_price, total_price, destination_type, destination_id, inventory_item_id, classified)
      VALUES (${fittingLine}, ${invoiceId}, ${"PVC fitting"}, ${2}, ${4}, ${8}, ${"inventory"}, ${String(item.body.id)}, ${item.body.id}, ${true})`);
    await db.execute(sql`INSERT INTO vendor_invoice_line_items (id, invoice_id, description, quantity, unit_price, total_price, destination_type, classified)
      VALUES (${heaterLine}, ${invoiceId}, ${"Heater 2F350W"}, ${1}, ${120}, ${120}, ${"overhead"}, ${true})`);

    const drafter = await bookkeeper();
    const drafted = await asEmployee(drafter.apiCode, drafter.accessCode).post("/ai-employee-api/v1/work").send({
      area: "invoiceIntake", mode: "edit", change: { invoiceId, action: "create_receipt" },
    });
    expect(drafted.status, JSON.stringify(drafted.body)).toBe(200);
    expect((await request(app).post(`/ai-employee-drafts/${drafted.body.record.draftId}/approve`).set(asOwner())).status).toBe(200);
    const receipt = await request(app).get(`/vendor-documents/${invoiceId}`).set(asOwner());
    expect(receipt.status).toBe(200);
    expect(receipt.body.receipt.lines).toHaveLength(1);
    expect(receipt.body.receipt.lines[0].inventoryItemId).toBe(item.body.id);
  });
});
