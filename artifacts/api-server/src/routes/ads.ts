import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import multer from "multer";
import { and, desc, eq, sql } from "drizzle-orm";
import { adUploadsTable, adsTable, db } from "@workspace/db";
import { getTenantId, getUserId } from "../lib/tenantHelper";
import { isAdminRole } from "../lib/roles";
import { AD_PLATFORMS, MAX_AD_FILE_BYTES, adAssignmentError, adFileName, adSourceValue, detectAdFile, parseAdSource, type AdPlatform } from "../lib/adSource";

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_AD_FILE_BYTES, files: 1, fields: 8, fieldSize: 20_000 },
});

const router: IRouter = Router();

function officeOnly(req: Request, res: Response): Promise<boolean> {
  return isAdminRole(getTenantId(req), getUserId(req)).then(ok => {
    if (!ok) res.status(403).json({ error: "Restricted to office managers and above" });
    return ok;
  });
}

function readUpload(req: Request, res: Response, next: NextFunction): void {
  const type = String(req.headers["content-type"] ?? "");
  if (!type.includes("multipart/form-data")) {
    res.status(400).json({ error: "Upload a PDF or JPG of the ad" });
    return;
  }
  upload.single("file")(req, res, (error: unknown) => {
    if (error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE") {
      res.status(413).json({ error: "Upload a PDF or JPG of the ad, up to 10 MB" });
      return;
    }
    if (error) {
      res.status(400).json({ error: "Upload a PDF or JPG of the ad" });
      return;
    }
    next();
  });
}

function creative(req: Request): { fileName: string; contentType: "application/pdf" | "image/jpeg"; bytes: Buffer } | { error: string; status: number } {
  if (!req.file?.buffer?.length) return { error: "Upload a PDF or JPG of the ad", status: 400 };
  const detected = detectAdFile(req.file.buffer);
  if (!detected) return { error: "Upload a PDF or JPG of the ad. Other file types are not accepted.", status: 400 };
  return { fileName: adFileName(req.file.originalname || "", detected.contentType), contentType: detected.contentType, bytes: req.file.buffer };
}

function textField(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function moneyField(value: unknown): number | null {
  if (value == null || value === "") return 0;
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0 || amount > 10_000_000) return null;
  return Math.round(amount * 100) / 100;
}

function presentAd(row: typeof adsTable.$inferSelect, stats: { customers: number; revenue: number; uploads: number }) {
  const spend = Number(row.spend ?? 0);
  return {
    id: row.id,
    platform: row.platform,
    name: row.name,
    externalId: row.externalId,
    status: row.status,
    spend,
    notes: row.notes,
    source: adSourceValue(row.id),
    customerCount: stats.customers,
    totalRevenue: stats.revenue,
    uploadCount: stats.uploads,
    archivedAt: row.archivedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function statsFor(tenantId: number) {
  const [customers, revenue, uploads] = await Promise.all([
    db.execute(sql`SELECT referral_source AS source, count(*)::int AS customers FROM customers WHERE tenant_id = ${tenantId} AND archived_at IS NULL AND referral_source LIKE 'ad:%' GROUP BY referral_source`),
    db.execute(sql`SELECT c.referral_source AS source, COALESCE(SUM(i.total), 0)::float AS revenue FROM customers c JOIN invoices i ON i.customer_id = c.id AND i.tenant_id = c.tenant_id WHERE c.tenant_id = ${tenantId} AND c.archived_at IS NULL AND i.archived_at IS NULL AND i.status = 'paid' AND c.referral_source LIKE 'ad:%' GROUP BY c.referral_source`),
    db.execute(sql`SELECT ad_id, count(*)::int AS uploads FROM ad_uploads WHERE tenant_id = ${tenantId} GROUP BY ad_id`),
  ]);
  const customersBySource = new Map<string, number>();
  for (const row of customers.rows as { source: string; customers: number }[]) customersBySource.set(row.source, Number(row.customers));
  const revenueBySource = new Map<string, number>();
  for (const row of revenue.rows as { source: string; revenue: number }[]) revenueBySource.set(row.source, Number(row.revenue ?? 0));
  const uploadsByAd = new Map<number, number>();
  for (const row of uploads.rows as { ad_id: number; uploads: number }[]) uploadsByAd.set(Number(row.ad_id), Number(row.uploads));
  return { customersBySource, revenueBySource, uploadsByAd };
}

router.get("/marketing/ads", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const rows = await db.select().from(adsTable).where(eq(adsTable.tenantId, tenantId)).orderBy(desc(adsTable.updatedAt));
  const stats = await statsFor(tenantId);
  res.json({
    ads: rows.map(row => presentAd(row, {
      customers: stats.customersBySource.get(adSourceValue(row.id)) ?? 0,
      revenue: stats.revenueBySource.get(adSourceValue(row.id)) ?? 0,
      uploads: stats.uploadsByAd.get(row.id) ?? 0,
    })),
  });
});

router.get("/marketing/ads/:id", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const id = parseInt(req.params.id, 10);
  const [row] = await db.select().from(adsTable).where(and(eq(adsTable.id, id), eq(adsTable.tenantId, tenantId)));
  if (!row) { res.status(404).json({ error: "Ad not found" }); return; }
  const stats = await statsFor(tenantId);
  const uploads = await db.select({
    id: adUploadsTable.id,
    fileName: adUploadsTable.fileName,
    contentType: adUploadsTable.contentType,
    size: adUploadsTable.size,
    note: adUploadsTable.note,
    createdAt: adUploadsTable.createdAt,
  }).from(adUploadsTable).where(and(eq(adUploadsTable.adId, row.id), eq(adUploadsTable.tenantId, tenantId))).orderBy(desc(adUploadsTable.createdAt));
  res.json({
    ...presentAd(row, {
      customers: stats.customersBySource.get(adSourceValue(row.id)) ?? 0,
      revenue: stats.revenueBySource.get(adSourceValue(row.id)) ?? 0,
      uploads: uploads.length,
    }),
    uploads: uploads.map(file => ({ ...file, createdAt: file.createdAt.toISOString() })),
  });
});

router.post("/marketing/ads", readUpload, async (req, res): Promise<void> => {
  if (!(await officeOnly(req, res))) return;
  const tenantId = getTenantId(req);
  const platform = textField(req.body?.platform, 20);
  const name = textField(req.body?.name, 120);
  if (!AD_PLATFORMS.includes(platform as AdPlatform)) { res.status(400).json({ error: "Choose Google or Facebook" }); return; }
  if (!name) { res.status(400).json({ error: "Name the ad" }); return; }
  const spend = moneyField(req.body?.spend);
  if (spend == null) { res.status(400).json({ error: "Enter a spend amount of zero or more" }); return; }
  const file = creative(req);
  if ("error" in file) { res.status(file.status).json({ error: file.error }); return; }
  const created = await db.transaction(async tx => {
    const [ad] = await tx.insert(adsTable).values({
      tenantId,
      platform,
      name,
      externalId: textField(req.body?.externalId, 80) || null,
      spend: String(spend),
      notes: textField(req.body?.notes, 2000) || null,
    }).returning();
    await tx.insert(adUploadsTable).values({
      tenantId,
      adId: ad.id,
      fileName: file.fileName,
      contentType: file.contentType,
      bytes: file.bytes,
      size: file.bytes.length,
      note: textField(req.body?.versionNote, 500) || null,
    });
    return ad;
  });
  res.status(201).json({ id: created.id, source: adSourceValue(created.id) });
});

router.post("/marketing/ads/:id/uploads", readUpload, async (req, res): Promise<void> => {
  if (!(await officeOnly(req, res))) return;
  const tenantId = getTenantId(req);
  const id = parseInt(req.params.id, 10);
  const [ad] = await db.select().from(adsTable).where(and(eq(adsTable.id, id), eq(adsTable.tenantId, tenantId)));
  if (!ad) { res.status(404).json({ error: "Ad not found" }); return; }
  if (ad.status === "archived") { res.status(409).json({ error: "Restore this ad before uploading another version" }); return; }
  const file = creative(req);
  if ("error" in file) { res.status(file.status).json({ error: file.error }); return; }
  const [saved] = await db.insert(adUploadsTable).values({
    tenantId,
    adId: ad.id,
    fileName: file.fileName,
    contentType: file.contentType,
    bytes: file.bytes,
    size: file.bytes.length,
    note: textField(req.body?.versionNote, 500) || null,
  }).returning({ id: adUploadsTable.id });
  await db.update(adsTable).set({ updatedAt: new Date() }).where(eq(adsTable.id, ad.id));
  res.status(201).json({ id: saved.id });
});

router.get("/marketing/ads/:id/uploads/:uploadId", async (req, res): Promise<void> => {
  if (!(await officeOnly(req, res))) return;
  const tenantId = getTenantId(req);
  const adId = parseInt(req.params.id, 10);
  const uploadId = parseInt(req.params.uploadId, 10);
  const [file] = await db.select().from(adUploadsTable).where(and(
    eq(adUploadsTable.id, uploadId),
    eq(adUploadsTable.adId, adId),
    eq(adUploadsTable.tenantId, tenantId),
  ));
  if (!file) { res.status(404).json({ error: "Upload not found" }); return; }
  const safeName = file.fileName.replace(/["\r\n]/g, "");
  res.setHeader("Content-Type", file.contentType);
  res.setHeader("Content-Length", String(file.bytes.length));
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Disposition", `inline; filename="${safeName}"`);
  res.setHeader("Cache-Control", "private, max-age=0");
  res.send(file.bytes);
});

router.post("/marketing/ads/:id/archive", async (req, res): Promise<void> => {
  if (!(await officeOnly(req, res))) return;
  const tenantId = getTenantId(req);
  const id = parseInt(req.params.id, 10);
  const [updated] = await db.update(adsTable).set({ status: "archived", archivedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(adsTable.id, id), eq(adsTable.tenantId, tenantId), eq(adsTable.status, "active")))
    .returning({ id: adsTable.id });
  if (!updated) { res.status(404).json({ error: "Active ad not found" }); return; }
  res.json({ id: updated.id, status: "archived" });
});

router.post("/marketing/ads/:id/restore", async (req, res): Promise<void> => {
  if (!(await officeOnly(req, res))) return;
  const tenantId = getTenantId(req);
  const id = parseInt(req.params.id, 10);
  const [updated] = await db.update(adsTable).set({ status: "active", archivedAt: null, updatedAt: new Date() })
    .where(and(eq(adsTable.id, id), eq(adsTable.tenantId, tenantId), eq(adsTable.status, "archived")))
    .returning({ id: adsTable.id });
  if (!updated) { res.status(404).json({ error: "Archived ad not found" }); return; }
  res.json({ id: updated.id, status: "active" });
});

export async function customerAdSourceError(tenantId: number, source: string | null | undefined, previous?: string | null): Promise<string | null> {
  const id = parseAdSource(source);
  if (id == null) return adAssignmentError(source, null, previous);
  const [ad] = await db.select({ status: adsTable.status }).from(adsTable).where(and(eq(adsTable.id, id), eq(adsTable.tenantId, tenantId)));
  return adAssignmentError(source, ad ?? null, previous);
}

export default router;
