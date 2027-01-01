import { Readable } from "node:stream";
import { Router, type IRouter, type Response } from "express";
import { AI_AREAS, aiEmployeeDraftOnly, aiEmployeeMay, type AiAreaId } from "../lib/aiEmployeeAccess";
import { authorizeAiEmployeeApi, publicEmployeeApiIdentity } from "../lib/aiEmployeeCredentials";
import { connectedAiRefusal } from "../lib/connectedAiIsolation";
import { prepareAiWork } from "../lib/aiEmployeeWork";
import { getEmployeeDraft, listEmployeeDrafts, withdrawEmployeeDraft } from "../lib/aiEmployeeDrafts";
import { prepareBulkAiWork, readBulkWork } from "../lib/aiEmployeeBulkWork";
import { bulkWorkHelp } from "../lib/aiDraftReview";
import { contextIsSafe } from "../lib/aiEmployeeWall";
import { logger } from "../lib/logger";
import { jobFormPhotoFile, jobMediaFile, visitMediaFile } from "../lib/completionPhotos";
import { storedBroadcastPhotos } from "../lib/broadcastPhotos";
import { aiEmployeeApiNotes } from "../lib/aiEmployeeNotes";
import { db, broadcastsTable } from "@workspace/db";
import { and, eq } from "drizzle-orm";
import { vendorInvoiceFile } from "../lib/vendorInvoiceHistory";
import { propertySatelliteImagery } from "../lib/propertyMeasurementsAi";
import { ObjectStorageService } from "../lib/objectStorage";

const objectStorageService = new ObjectStorageService();

const router: IRouter = Router();

router.get("/ai-employee-api/v1/me", async (req, res): Promise<void> => {
  const auth = await authorizeAiEmployeeApi(req);
  if (!auth.ok) { res.status(auth.status).json({ error: auth.error }); return; }
  const isolated = connectedAiRefusal({ tenantId: auth.context.tenantId, body: req.body, query: req.query });
  if (!isolated.ok) { res.status(isolated.status).json({ error: isolated.error }); return; }
  res.json({ ...publicEmployeeApiIdentity(auth.context), notes: aiEmployeeApiNotes() });
});

router.get("/ai-employee-api/v1/notes", async (req, res): Promise<void> => {
  const auth = await authorizeAiEmployeeApi(req);
  if (!auth.ok) { res.status(auth.status).json({ error: auth.error }); return; }
  const isolated = connectedAiRefusal({ tenantId: auth.context.tenantId, body: req.body, query: req.query });
  if (!isolated.ok) { res.status(isolated.status).json({ error: isolated.error }); return; }
  res.json({ employeeId: auth.context.employeeId, notes: aiEmployeeApiNotes() });
});

function sendDraftError(res: Response, error: unknown): void {
  const status = (error as { status?: number }).status ?? 500;
  if (status >= 500) throw error;
  res.status(status).json({ error: (error as Error).message });
}

async function employeeDraftWork(input: {
  tenantId: number;
  employeeId: number;
  mode: string;
  recordId?: number;
  change?: Record<string, unknown>;
  statusQuery?: unknown;
}): Promise<{ ok: true; record: Record<string, unknown> } | { ok: false; status: number; error: string }> {
  const status = typeof input.change?.status === "string"
    ? input.change.status
    : typeof input.statusQuery === "string" ? input.statusQuery : undefined;
  try {
    if (input.mode === "view" && input.recordId) {
      return { ok: true, record: { draft: await getEmployeeDraft(input.tenantId, input.employeeId, input.recordId) } };
    }
    if (input.mode === "view") {
      return { ok: true, record: { drafts: await listEmployeeDrafts(input.tenantId, input.employeeId, status) } };
    }
    const action = typeof input.change?.action === "string" ? input.change.action : "";
    if (input.mode === "edit" && input.recordId && (action === "withdraw" || action === "delete")) {
      return { ok: true, record: { draft: await withdrawEmployeeDraft(input.tenantId, input.employeeId, input.recordId) } };
    }
    return { ok: false, status: 400, error: "List drafts, look up one draft, or withdraw a pending draft" };
  } catch (error) {
    const statusCode = (error as { status?: number }).status ?? 500;
    if (statusCode >= 500) throw error;
    return { ok: false, status: statusCode, error: (error as Error).message };
  }
}

router.get("/ai-employee-api/v1/drafts", async (req, res): Promise<void> => {
  const auth = await authorizeAiEmployeeApi(req);
  if (!auth.ok) { res.status(auth.status).json({ error: auth.error }); return; }
  const isolated = connectedAiRefusal({ tenantId: auth.context.tenantId, body: req.body, query: req.query });
  if (!isolated.ok) { res.status(isolated.status).json({ error: isolated.error }); return; }
  try {
    const status = typeof req.query.status === "string" ? req.query.status : undefined;
    res.json({
      employeeId: auth.context.employeeId,
      drafts: await listEmployeeDrafts(auth.context.tenantId, auth.context.employeeId, status),
    });
  } catch (error) {
    sendDraftError(res, error);
  }
});

router.get("/ai-employee-api/v1/drafts/:id", async (req, res): Promise<void> => {
  const auth = await authorizeAiEmployeeApi(req);
  if (!auth.ok) { res.status(auth.status).json({ error: auth.error }); return; }
  const isolated = connectedAiRefusal({ tenantId: auth.context.tenantId, body: req.body, query: req.query });
  if (!isolated.ok) { res.status(isolated.status).json({ error: isolated.error }); return; }
  const draftId = Number(req.params.id);
  if (!Number.isInteger(draftId) || draftId <= 0) { res.status(400).json({ error: "Choose a draft" }); return; }
  try {
    res.json({
      employeeId: auth.context.employeeId,
      draft: await getEmployeeDraft(auth.context.tenantId, auth.context.employeeId, draftId),
    });
  } catch (error) {
    sendDraftError(res, error);
  }
});

router.post("/ai-employee-api/v1/drafts/:id/withdraw", async (req, res): Promise<void> => {
  const auth = await authorizeAiEmployeeApi(req);
  if (!auth.ok) { res.status(auth.status).json({ error: auth.error }); return; }
  const isolated = connectedAiRefusal({ tenantId: auth.context.tenantId, body: req.body, query: req.query });
  if (!isolated.ok) { res.status(isolated.status).json({ error: isolated.error }); return; }
  if (req.body?.employeeId !== undefined && Number(req.body.employeeId) !== auth.context.employeeId) {
    res.status(403).json({ error: "This credential cannot act as another AI employee" });
    return;
  }
  const draftId = Number(req.params.id);
  if (!Number.isInteger(draftId) || draftId <= 0) { res.status(400).json({ error: "Choose a draft" }); return; }
  try {
    res.json({
      employeeId: auth.context.employeeId,
      draft: await withdrawEmployeeDraft(auth.context.tenantId, auth.context.employeeId, draftId),
    });
  } catch (error) {
    sendDraftError(res, error);
  }
});

router.post("/ai-employee-api/v1/work", async (req, res): Promise<void> => {
  const auth = await authorizeAiEmployeeApi(req);
  if (!auth.ok) { res.status(auth.status).json({ error: auth.error }); return; }
  const isolated = connectedAiRefusal({ tenantId: auth.context.tenantId, body: req.body, query: req.query });
  if (!isolated.ok) { res.status(isolated.status).json({ error: isolated.error }); return; }
  if (req.body?.employeeId !== undefined && Number(req.body.employeeId) !== auth.context.employeeId) {
    res.status(403).json({ error: "This credential cannot act as another AI employee" });
    return;
  }
  const area = typeof req.body?.area === "string" ? req.body.area : "";
  const mode = typeof req.body?.mode === "string" ? req.body.mode : "";
  if (area === "drafts") {
    if (mode !== "view" && mode !== "edit") {
      res.status(400).json({ error: "Choose an area and view or edit" });
      return;
    }
    const rawRecordId = req.body?.recordId;
    const recordKey = rawRecordId === undefined || rawRecordId === null ? undefined : String(rawRecordId);
    const recordId = recordKey && /^\d+$/.test(recordKey) ? Number(recordKey) : undefined;
    const change = req.body?.change && typeof req.body.change === "object" && !Array.isArray(req.body.change)
      ? req.body.change as Record<string, unknown>
      : undefined;
    const prepared = await employeeDraftWork({
      tenantId: auth.context.tenantId,
      employeeId: auth.context.employeeId,
      mode,
      recordId,
      change,
    });
    if (!prepared.ok) { res.status(prepared.status).json({ error: prepared.error }); return; }
    logger.info({ tenantId: auth.context.tenantId, employeeId: auth.context.employeeId, area, mode, status: "allowed" }, "ai employee api work");
    res.json({ employeeId: auth.context.employeeId, area, mode, record: prepared.record });
    return;
  }
  if (!AI_AREAS.some((item) => item.id === area) || (mode !== "view" && mode !== "edit")) {
    res.status(400).json({ error: "Choose an area and view or edit" });
    return;
  }
  if (!aiEmployeeMay(auth.context.grants, area, mode)) {
    logger.info({ tenantId: auth.context.tenantId, employeeId: auth.context.employeeId, area, mode, status: "denied" }, "ai employee api work");
    res.status(403).json({ error: "This AI employee cannot use that area" });
    return;
  }
  const bulk = mode === "edit" ? readBulkWork(req.body as Record<string, unknown>) : null;
  if (bulk) {
    if (!bulk.ok) { res.status(400).json({ error: bulk.error }); return; }
    let preparedBulk: Awaited<ReturnType<typeof prepareBulkAiWork>>;
    try {
      preparedBulk = await prepareBulkAiWork({
        tenantId: auth.context.tenantId,
        employeeId: auth.context.employeeId,
        area: area as AiAreaId,
        items: bulk.items,
        draftOnly: aiEmployeeDraftOnly(auth.context.grants, area),
        grants: auth.context.grants,
      });
    } catch (error) {
      logger.error({ err: error, tenantId: auth.context.tenantId, employeeId: auth.context.employeeId, area, mode }, "ai employee api work failed");
      res.status(500).json({ error: "Unable to complete that work" });
      return;
    }
    if (!preparedBulk.ok) { res.status(preparedBulk.status).json({ error: preparedBulk.error }); return; }
    if (!contextIsSafe(preparedBulk.data)) { res.status(500).json({ error: "Work context was blocked" }); return; }
    let record: Record<string, unknown>;
    try {
      record = preparedBulk.commit ? await preparedBulk.commit() : preparedBulk.data;
    } catch (error) {
      const status = (error as { status?: number }).status ?? 500;
      if (status >= 500) throw error;
      res.status(status).json({ error: (error as Error).message });
      return;
    }
    if (!contextIsSafe(record)) { res.status(500).json({ error: "Work context was blocked" }); return; }
    logger.info({ tenantId: auth.context.tenantId, employeeId: auth.context.employeeId, area, mode, status: "allowed" }, "ai employee api work");
    res.json({ employeeId: auth.context.employeeId, area, mode, record });
    return;
  }
  const rawRecordId = req.body?.recordId;
  const recordKey = rawRecordId === undefined || rawRecordId === null ? undefined : String(rawRecordId);
  const recordId = recordKey && /^\d+$/.test(recordKey) ? Number(recordKey) : undefined;
  let change = req.body?.change && typeof req.body.change === "object" && !Array.isArray(req.body.change)
    ? req.body.change as Record<string, unknown>
    : undefined;
  if (area === "invoiceIntake" && typeof req.body?.recordId === "string" && req.body.recordId.trim()) {
    change = { ...(change ?? {}), invoiceId: change?.invoiceId ?? req.body.recordId.trim() };
  }
  if (mode === "view" && (area === "jobs" || area === "visits" || area === "invoiceIntake" || area === "properties" || area === "propertyMeasurements" || area === "customers")) {
    const merged = { ...(change ?? {}) };
    const keys = area === "invoiceIntake"
      ? (["page", "limit"] as const)
      : area === "customers"
        ? (["page", "limit", "filter", "kind", "list", "audience", "status", "includeArchived", "archivedOnly"] as const)
      : area === "properties" || area === "propertyMeasurements"
        ? (["page", "limit", "customerId", "q", "search", "address", "includeArchived", "archivedOnly"] as const)
        : ([
        "status", "startDate", "endDate", "completedStartDate", "completedEndDate", "customerId",
        "billingKind", "invoiced", "page", "limit", "kind", "list",
      ] as const);
    for (const key of keys) {
      if (req.body?.[key] !== undefined && merged[key] === undefined) merged[key] = req.body[key];
    }
    if (Object.keys(merged).length > 0) change = merged;
  }
  let prepared: Awaited<ReturnType<typeof prepareAiWork>>;
  try {
    prepared = await prepareAiWork({
      tenantId: auth.context.tenantId,
      employeeId: auth.context.employeeId,
      area: area as AiAreaId,
      mode,
      recordId,
      recordKey,
      change,
      draftOnly: mode === "edit" && aiEmployeeDraftOnly(auth.context.grants, area),
      grants: auth.context.grants,
    });
  } catch (error) {
    logger.error({ err: error, tenantId: auth.context.tenantId, employeeId: auth.context.employeeId, area, mode }, "ai employee api work failed");
    res.status(500).json({ error: "Unable to complete that work" });
    return;
  }
  if (!prepared.ok) { res.status(prepared.status).json({ error: prepared.error }); return; }
  if (!contextIsSafe(prepared.data)) { res.status(500).json({ error: "Work context was blocked" }); return; }
  let record: Record<string, unknown>;
  try {
    record = prepared.commit ? await prepared.commit() : prepared.data;
  } catch (error) {
    const status = (error as { status?: number }).status ?? 500;
    if (status >= 500) throw error;
    res.status(status).json({ error: (error as Error).message });
    return;
  }
  if (!contextIsSafe(record)) { res.status(500).json({ error: "Work context was blocked" }); return; }
  logger.info({ tenantId: auth.context.tenantId, employeeId: auth.context.employeeId, area, mode, status: "allowed" }, "ai employee api work");
  res.json({ employeeId: auth.context.employeeId, area, mode, record });
});

async function streamEmployeePhoto(res: Response, fileKey: string): Promise<void> {
  try {
    const objectFile = await objectStorageService.getObjectEntityFile(fileKey);
    const response = await objectStorageService.downloadObject(objectFile, 0);
    res.status(response.status);
    response.headers.forEach((value, key) => res.setHeader(key, value));
    if (response.body) {
      Readable.fromWeb(response.body as ReadableStream<Uint8Array>).pipe(res);
      return;
    }
    res.end();
  } catch {
    res.status(503).json({ error: "Unable to read that photo" });
  }
}

router.get("/ai-employee-api/v1/invoice-intake/:invoiceId/file", async (req, res): Promise<void> => {
  const auth = await authorizeAiEmployeeApi(req);
  if (!auth.ok) { res.status(auth.status).json({ error: auth.error }); return; }
  const isolated = connectedAiRefusal({ tenantId: auth.context.tenantId, body: req.body, query: req.query });
  if (!isolated.ok) { res.status(isolated.status).json({ error: isolated.error }); return; }
  if (!aiEmployeeMay(auth.context.grants, "invoiceIntake", "view")) {
    res.status(403).json({ error: "This AI employee cannot use that area" });
    return;
  }
  const file = await vendorInvoiceFile(auth.context.tenantId, String(req.params.invoiceId));
  if (!file) { res.status(404).json({ error: "Invoice file not found" }); return; }
  res.setHeader("Content-Type", file.contentType);
  res.setHeader("Content-Disposition", `inline; filename="${file.fileName}"`);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "private, no-store");
  res.send(file.bytes);
});

router.get("/ai-employee-api/v1/properties/:propertyId/imagery", async (req, res): Promise<void> => {
  const auth = await authorizeAiEmployeeApi(req);
  if (!auth.ok) { res.status(auth.status).json({ error: auth.error }); return; }
  const isolated = connectedAiRefusal({ tenantId: auth.context.tenantId, body: req.body, query: req.query });
  if (!isolated.ok) { res.status(isolated.status).json({ error: isolated.error }); return; }
  if (!aiEmployeeMay(auth.context.grants, "propertyMeasurements", "view")) {
    res.status(403).json({ error: "This AI employee cannot use that area" });
    return;
  }
  const propertyId = Number(req.params.propertyId);
  if (!Number.isInteger(propertyId) || propertyId <= 0) {
    res.status(400).json({ error: "Choose a property" });
    return;
  }
  const image = await propertySatelliteImagery(auth.context.tenantId, propertyId);
  if (!image.ok) { res.status(image.status).json({ error: image.error }); return; }
  res.setHeader("Content-Type", image.contentType);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "private, no-store");
  res.send(image.bytes);
});

router.get("/ai-employee-api/v1/broadcasts/:broadcastId/photos/:photoId", async (req, res): Promise<void> => {
  const auth = await authorizeAiEmployeeApi(req);
  if (!auth.ok) { res.status(auth.status).json({ error: auth.error }); return; }
  const isolated = connectedAiRefusal({ tenantId: auth.context.tenantId, body: req.body, query: req.query });
  if (!isolated.ok) { res.status(isolated.status).json({ error: isolated.error }); return; }
  if (!aiEmployeeMay(auth.context.grants, "broadcast", "view")) {
    res.status(403).json({ error: "This AI employee cannot use that area" });
    return;
  }
  const broadcastId = Number(req.params.broadcastId);
  const photoId = String(req.params.photoId ?? "");
  if (!Number.isInteger(broadcastId) || broadcastId <= 0 || !photoId) {
    res.status(400).json({ error: "Choose a broadcast photo" });
    return;
  }
  const [row] = await db.select({ photos: broadcastsTable.photos }).from(broadcastsTable)
    .where(and(eq(broadcastsTable.id, broadcastId), eq(broadcastsTable.tenantId, auth.context.tenantId)));
  const photo = storedBroadcastPhotos(row?.photos).find((item) => item.id === photoId);
  if (!photo) { res.status(404).json({ error: "Photo not found" }); return; }
  await streamEmployeePhoto(res, photo.fileKey);
});

router.get("/ai-employee-api/v1/jobs/:jobId/photos/:photoId", async (req, res): Promise<void> => {
  const auth = await authorizeAiEmployeeApi(req);
  if (!auth.ok) { res.status(auth.status).json({ error: auth.error }); return; }
  const isolated = connectedAiRefusal({ tenantId: auth.context.tenantId, body: req.body, query: req.query });
  if (!isolated.ok) { res.status(isolated.status).json({ error: isolated.error }); return; }
  if (!aiEmployeeMay(auth.context.grants, "jobs", "view")) {
    res.status(403).json({ error: "This AI employee cannot use that area" });
    return;
  }
  const jobId = Number(req.params.jobId);
  const photoId = Number(req.params.photoId);
  const source = req.query.source === "form" ? "form" : "media";
  if (!Number.isInteger(jobId) || jobId <= 0 || !Number.isInteger(photoId) || photoId <= 0) {
    res.status(400).json({ error: "Choose a job photo" });
    return;
  }
  const file = source === "form"
    ? await jobFormPhotoFile(auth.context.tenantId, jobId, photoId)
    : await jobMediaFile(auth.context.tenantId, jobId, photoId);
  if (!file) { res.status(404).json({ error: "Photo not found" }); return; }
  const fileKey = "fileKey" in file ? file.fileKey : file.objectPath;
  await streamEmployeePhoto(res, fileKey);
});

router.get("/ai-employee-api/v1/visits/:visitId/photos/:photoId", async (req, res): Promise<void> => {
  const auth = await authorizeAiEmployeeApi(req);
  if (!auth.ok) { res.status(auth.status).json({ error: auth.error }); return; }
  const isolated = connectedAiRefusal({ tenantId: auth.context.tenantId, body: req.body, query: req.query });
  if (!isolated.ok) { res.status(isolated.status).json({ error: isolated.error }); return; }
  if (!aiEmployeeMay(auth.context.grants, "visits", "view")) {
    res.status(403).json({ error: "This AI employee cannot use that area" });
    return;
  }
  const visitId = Number(req.params.visitId);
  const photoId = Number(req.params.photoId);
  if (!Number.isInteger(visitId) || visitId <= 0 || !Number.isInteger(photoId) || photoId <= 0) {
    res.status(400).json({ error: "Choose a visit photo" });
    return;
  }
  const file = await visitMediaFile(auth.context.tenantId, visitId, photoId);
  if (!file) { res.status(404).json({ error: "Photo not found" }); return; }
  await streamEmployeePhoto(res, file.fileKey);
});

export default router;
