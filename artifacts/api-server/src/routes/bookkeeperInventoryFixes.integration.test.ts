import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import {
  db,
  ensureAiEmployeeAccessSchema,
  inventoryItemsTable,
  inventoryPartSizesTable,
  inventoryPartTypesTable,
  mediaAttachmentsTable,
  tenantsTable,
  usersTable,
} from "@workspace/db";
import { installInventoryCostSchema } from "../lib/inventoryCosting";
import { installAdditiveSettingsSchema } from "../lib/schemaSafety";
import inventoryRouter from "./inventory";
import aiRouter from "./aiEmployees";
import apiRouter from "./aiEmployeeApi";
import vendorDocumentsRouter from "./vendorDocuments";

process.env.LOCAL_OBJECT_DIR ??= mkdtempSync(join(tmpdir(), "bookkeeper-inventory-"));

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const RUN = !!process.env.DATABASE_URL;

describe.skipIf(!RUN)("bookkeeper inventory production fixes", () => {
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
    await installInventoryCostSchema();
    await installAdditiveSettingsSchema();
    await ensureAiEmployeeAccessSchema();
    const [tenant] = await db.insert(tenantsTable).values({ name: `Bookkeeper fixes ${suffix}`, defaultMarkupPct: 20 }).returning();
    tenantId = tenant.id;
    ownerId = (await db.insert(usersTable).values({
      tenantId, name: "Owner", email: `owner-bk-${suffix}@example.invalid`, role: "company_owner",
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
    })).status).toBe(200);
    return created.body as { id: number; apiCode: string; accessCode: string };
  }

  it("lets a pipe sold by the foot be edited and given a photo", async () => {
    const created = await request(app).post("/inventory").set(asOwner()).send({
      name: "Poly pipe", sku: `PIPE-${suffix}`, costPrice: 1.2, quantity: 100, unit: "ft", usageUnit: "ft",
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const itemId = created.body.id as number;

    const edited = await request(app).patch(`/inventory/${itemId}`).set(asOwner()).send({
      usageUnit: "ft", quantity: 90, photoUrl: PNG,
    });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect(edited.body.usageUnit).toBe("ft");
    expect(edited.body.photoUrl).toMatch(/^\/objects\//);

    const counted = await request(app).patch(`/inventory/${itemId}`).set(asOwner()).send({ usageUnit: "each" });
    expect(counted.status, JSON.stringify(counted.body)).toBe(200);
    expect(counted.body.usageUnit).toBe("each");
  });

  it("drafts an inventory delete and removes the item only after approval", async () => {
    const created = await request(app).post("/inventory").set(asOwner()).send({
      name: "Spare valve", sku: `DEL-${suffix}`, costPrice: 4, quantity: 1,
    });
    expect(created.status).toBe(201);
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

  it("clears an invoice line inventory link when the edit sends a blank value", async () => {
    const item = await request(app).post("/inventory").set(asOwner()).send({
      name: "Linked blade", sku: `LNK-${suffix}`, costPrice: 8, quantity: 2,
    });
    expect(item.status).toBe(201);
    const documentId = randomUUID();
    const invoiceId = randomUUID();
    const lineId = randomUUID();
    await db.execute(sql`INSERT INTO document_uploads (id, company_id, file_url, file_name, file_type, processed_status)
      VALUES (${documentId}, ${tenantId}, ${"data:application/pdf;base64,JVBERi0xLjQKCiUlRU9G"}, ${"invoice.pdf"}, ${"pdf"}, ${"pending"})`);
    await db.execute(sql`INSERT INTO vendor_invoice_records (id, company_id, document_id, invoice_number, invoice_date, total_amount, payment_status, vendor_confirmed)
      VALUES (${invoiceId}, ${tenantId}, ${documentId}, ${`INV-${suffix}`}, ${"2026-12-01"}, ${20}, ${"unpaid"}, ${false})`);
    await db.execute(sql`INSERT INTO vendor_invoice_line_items (id, invoice_id, description, quantity, unit_price, total_price, destination_type, destination_id, inventory_item_id)
      VALUES (${lineId}, ${invoiceId}, ${"Mower blade"}, ${2}, ${10}, ${20}, ${"inventory"}, ${String(item.body.id)}, ${item.body.id})`);

    const cleared = await request(app).patch(`/vendor-documents/${invoiceId}`).set(asOwner()).send({
      lines: [{ id: lineId, description: "Mower blade", quantity: 2, unitPrice: 10, totalPrice: 20, inventoryItemId: "" }],
    });
    expect(cleared.status, JSON.stringify(cleared.body)).toBe(200);
    const line = (cleared.body.lines as Array<{ id: string; inventoryItemId: number | null }>).find((row) => row.id === lineId);
    expect(line?.inventoryItemId).toBeNull();
  });

  it("lets a new size and type name win over the old ids on approval", async () => {
    const [oldType] = await db.insert(inventoryPartTypesTable).values({ tenantId, name: `Pipe ${suffix}` }).returning();
    const [oldSize] = await db.insert(inventoryPartSizesTable).values({ tenantId, typeId: oldType.id, name: `1 inch ${suffix}` }).returning();
    const created = await request(app).post("/inventory").set(asOwner()).send({
      name: "Main line", sku: `SZ-${suffix}`, costPrice: 3, quantity: 4, typeId: oldType.id, sizeId: oldSize.id,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const itemId = created.body.id as number;
    const drafter = await bookkeeper();

    const drafted = await asEmployee(drafter.apiCode, drafter.accessCode).post("/ai-employee-api/v1/work").send({
      area: "inventory",
      mode: "edit",
      recordId: itemId,
      change: { typeId: oldType.id, typeName: `Coupling ${suffix}`, sizeId: oldSize.id, sizeName: `3/4 inch ${suffix}` },
    });
    expect(drafted.status, JSON.stringify(drafted.body)).toBe(200);
    expect((await request(app).post(`/ai-employee-drafts/${drafted.body.record.draftId}/approve`).set(asOwner())).status).toBe(200);

    const live = await request(app).get(`/inventory/${itemId}`).set(asOwner());
    expect(live.status).toBe(200);
    expect(live.body.typeName).toBe(`Coupling ${suffix}`);
    expect(live.body.sizeName).toBe(`3/4 inch ${suffix}`);
    expect(live.body.typeId).not.toBe(oldType.id);
    expect(live.body.sizeId).not.toBe(oldSize.id);
  });

  it("accepts a photo file upload whose bytes would otherwise trip the AI wall", async () => {
    const created = await request(app).post("/inventory").set(asOwner()).send({
      name: "Photo item", sku: `PHO-${suffix}`, costPrice: 5, quantity: 1,
    });
    expect(created.status).toBe(201);
    const itemId = created.body.id as number;
    const drafter = await bookkeeper();
    const pngBytes = Buffer.from(PNG.split(",")[1], "base64");
    const wallBait = `${"A".repeat(240)}+sql+${"B".repeat(40)}+rce+`;
    expect(wallBait).toMatch(/\bsql\b/);

    const blockedBytes = await asEmployee(drafter.apiCode, drafter.accessCode).post("/ai-employee-api/v1/work").send({
      area: "inventory",
      mode: "edit",
      recordId: itemId,
      change: { photoBase64: `${wallBait}${pngBytes.toString("base64")}` },
    });
    expect(blockedBytes.status, JSON.stringify(blockedBytes.body)).not.toBe(403);

    const uploaded = await asEmployee(drafter.apiCode, drafter.accessCode).post("/ai-employee-api/v1/work").send({
      area: "inventory",
      mode: "edit",
      recordId: itemId,
      change: { photoBase64: pngBytes.toString("base64") },
    });
    expect(uploaded.status, JSON.stringify(uploaded.body)).toBe(200);
    expect(uploaded.body.record.photoUrl).toMatch(/^\/objects\//);

    const live = await request(app).get(`/inventory/${itemId}`).set(asOwner());
    expect(live.body.photoUrl).toBeNull();
    expect((await request(app).post(`/ai-employee-drafts/${uploaded.body.record.draftId}/approve`).set(asOwner())).status).toBe(200);
    const after = await request(app).get(`/inventory/${itemId}`).set(asOwner());
    expect(after.body.photoUrl).toBe(uploaded.body.record.photoUrl);

    const [attachment] = await db.select({ fileKey: mediaAttachmentsTable.fileKey, tenantId: mediaAttachmentsTable.tenantId })
      .from(mediaAttachmentsTable)
      .where(eq(mediaAttachmentsTable.fileKey, after.body.photoUrl))
      .limit(1);
    expect(attachment?.tenantId).toBe(tenantId);
  });
});
