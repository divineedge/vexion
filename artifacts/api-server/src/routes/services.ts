import { Router, type IRouter } from "express";
import { db, servicesTable } from "@workspace/db";
import { eq, and, ilike, desc, sql } from "drizzle-orm";
import { getTenantId, getUserId } from "../lib/tenantHelper";
import { isAdminRole } from "../lib/roles";
import { normalizeFieldRequirements } from "../lib/serviceFieldRequirements";
import { isMissingColumnError } from "../lib/settingsFallback";
import { syncServiceMatrix } from "../lib/matrixPricingStore";
import { storedLinkedZoneTypeIds, storedPricingMatrix as normalizePricingMatrix, type PriceRounding } from "../lib/pricingMatrix";

const PRICE_ROUNDING = new Set<PriceRounding>(["none", "nearest_1", "nearest_5", "nearest_10"]);

function moneyField(value: unknown, fallback = 0): number {
  if (value === undefined || value === null || value === "") return fallback;
  const amount = typeof value === "number" ? value : parseFloat(String(value));
  return Number.isFinite(amount) ? amount : fallback;
}

function storedPricingMatrix(pricingMode: string, pricingMatrix: unknown, priceRounding: unknown, linkedZoneTypeId?: string | null) {
  return normalizePricingMatrix(pricingMode, pricingMatrix, PRICE_ROUNDING.has(priceRounding as PriceRounding) ? priceRounding : priceRounding, linkedZoneTypeId);
}

async function requireOfficeRole(req: import("express").Request, res: import("express").Response, tenantId: number): Promise<boolean> {
  const userId = getUserId(req);
  const allowed = await isAdminRole(tenantId, userId);
  if (!allowed) {
    res.status(403).json({ error: "Forbidden: office role required" });
    return false;
  }
  return true;
}

const router: IRouter = Router();

// GET /services — list all services for tenant
router.get("/services", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const { q, category, activeOnly } = req.query as Record<string, string>;

  let where = eq(servicesTable.tenantId, tenantId);
  if (q) {
    where = and(where, ilike(servicesTable.name, `%${q}%`)) as typeof where;
  }
  if (category) {
    where = and(where, eq(servicesTable.category, category)) as typeof where;
  }
  if (activeOnly === "true") {
    where = and(where, eq(servicesTable.isActive, true)) as typeof where;
  }

  const rows = await db
    .select()
    .from(servicesTable)
    .where(where)
    .orderBy(desc(servicesTable.createdAt));

  res.json(rows.map(s => ({
    ...s,
    fieldRequirements: normalizeFieldRequirements(s.fieldRequirements),
    createdAt: s.createdAt.toISOString(),
    updatedAt: s.updatedAt.toISOString(),
  })));
});

// GET /services/:id
router.get("/services/:id", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const id = parseInt(req.params.id, 10);

  const [service] = await db
    .select()
    .from(servicesTable)
    .where(and(eq(servicesTable.id, id), eq(servicesTable.tenantId, tenantId)));

  if (!service) { res.status(404).json({ error: "Service not found" }); return; }
  res.json({ ...service, fieldRequirements: normalizeFieldRequirements(service.fieldRequirements), createdAt: service.createdAt.toISOString(), updatedAt: service.updatedAt.toISOString() });
});

// POST /services — office roles only
router.post("/services", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  if (!await requireOfficeRole(req, res, tenantId)) return;

  const { name, description, category, basePrice, estimatedDuration, p4pPercentage, isActive,
           pricingMode, pricingMatrix, priceRounding, linkedZoneTypeId, linkedZoneTypeIds, offSeasonStart, offSeasonEnd, fieldRequirements } = req.body;
  if (!name) { res.status(400).json({ error: "name is required" }); return; }

  // Treat empty-string or non-numeric p4pPercentage as null (inherit global rate)
  const parsedP4p = p4pPercentage !== undefined && p4pPercentage !== "" && p4pPercentage !== null
    ? parseFloat(p4pPercentage)
    : null;
  if (parsedP4p !== null && isNaN(parsedP4p)) {
    res.status(400).json({ error: "p4pPercentage must be a number or empty" });
    return;
  }

  const resolvedMode = ["flat", "per_sqft", "per_linear_ft", "area_and_linear", "matrix", "hourly"].includes(pricingMode)
    ? pricingMode
    : "flat";
  const hourlyRate = req.body.hourlyRate !== undefined && req.body.hourlyRate !== "" ? parseFloat(req.body.hourlyRate) : null;
  const minimumHours = req.body.minimumBillableHours !== undefined && req.body.minimumBillableHours !== "" ? parseFloat(req.body.minimumBillableHours) : null;
  if (resolvedMode === "hourly" && !(hourlyRate != null && hourlyRate > 0)) {
    res.status(400).json({ error: "Enter an hourly rate greater than zero" });
    return;
  }

  // Off-season: both must be provided together or neither
  const mmddRe = /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
  const parsedStart = offSeasonStart || null;
  const parsedEnd = offSeasonEnd || null;
  if ((parsedStart === null) !== (parsedEnd === null)) {
    res.status(400).json({ error: "offSeasonStart and offSeasonEnd must both be set or both be empty" });
    return;
  }
  if (parsedStart && !mmddRe.test(parsedStart)) {
    res.status(400).json({ error: "offSeasonStart must be MM-DD format" });
    return;
  }
  if (parsedEnd && !mmddRe.test(parsedEnd)) {
    res.status(400).json({ error: "offSeasonEnd must be MM-DD format" });
    return;
  }

  let service;
  try {
  const [inserted] = await db
    .insert(servicesTable)
    .values({
      tenantId,
      name,
      description: description || null,
      category: category || null,
      basePrice: resolvedMode === "hourly" ? (hourlyRate ?? 0) : parseFloat(basePrice) || 0,
      weeklyRate: moneyField(req.body.weeklyRate),
      monthlyRate: moneyField(req.body.monthlyRate),
      hourlyRate: resolvedMode === "hourly" ? hourlyRate : null,
      minimumBillableMinutes: resolvedMode === "hourly" && minimumHours != null && minimumHours > 0 ? Math.round(minimumHours * 60) : null,
      linearRate: parseFloat(req.body.linearRate) || 0,
      estimatedDuration: Number.isInteger(parseInt(estimatedDuration, 10)) ? parseInt(estimatedDuration, 10) : null,
      p4pPercentage: parsedP4p,
      isActive: isActive !== false,
      pricingMode: resolvedMode,
      pricingMatrix: storedPricingMatrix(resolvedMode, pricingMatrix, priceRounding, linkedZoneTypeId || null),
      linkedZoneTypeId: (storedLinkedZoneTypeIds(linkedZoneTypeId, linkedZoneTypeIds, pricingMatrix)[0] ?? linkedZoneTypeId) || null,
      linkedZoneTypeIds: storedLinkedZoneTypeIds(linkedZoneTypeId, linkedZoneTypeIds, pricingMatrix),
      offSeasonStart: parsedStart,
      offSeasonEnd: parsedEnd,
      fieldRequirements: normalizeFieldRequirements(fieldRequirements),
    })
    .returning();
  service = inserted;
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (isMissingColumnError(error) || code === "42P01") {
      res.status(503).json({ error: "Service storage is not ready yet. Reload and try again." });
      return;
    }
    if (code === "22P02" || code === "23502") {
      res.status(400).json({ error: "Check the price, P4P rate, pricing tiers, and off-season dates, then save again." });
      return;
    }
    throw error;
  }
  if (!service) { res.status(500).json({ error: "The service could not be saved." }); return; }

  try { await syncServiceMatrix(tenantId, service.id, service.pricingMode, service.pricingMatrix); }
  catch (error) { req.log?.error?.({ err: error }, "Service saved; matrix tiers were not copied"); }
  res.status(201).json({ ...service, fieldRequirements: normalizeFieldRequirements(service.fieldRequirements), createdAt: service.createdAt.toISOString(), updatedAt: service.updatedAt.toISOString() });
});

// PATCH /services/:id — office roles only
router.patch("/services/:id", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  if (!await requireOfficeRole(req, res, tenantId)) return;

  const id = parseInt(req.params.id, 10);
  const { name, description, category, basePrice, estimatedDuration, p4pPercentage, isActive,
           pricingMode, pricingMatrix, priceRounding, linkedZoneTypeId, linkedZoneTypeIds, offSeasonStart, offSeasonEnd, fieldRequirements } = req.body;

  const updates: Partial<typeof servicesTable.$inferInsert> = {};
  if (name !== undefined) updates.name = name;
  if (description !== undefined) updates.description = description || null;
  if (category !== undefined) updates.category = category || null;
  if (basePrice !== undefined) updates.basePrice = parseFloat(basePrice) || 0;
  if (req.body.weeklyRate !== undefined) updates.weeklyRate = moneyField(req.body.weeklyRate);
  if (req.body.monthlyRate !== undefined) updates.monthlyRate = moneyField(req.body.monthlyRate);
  if (req.body.linearRate !== undefined) updates.linearRate = parseFloat(req.body.linearRate) || 0;
  if (estimatedDuration !== undefined) {
    const minutes = parseInt(estimatedDuration, 10);
    updates.estimatedDuration = Number.isInteger(minutes) ? minutes : null;
  }
  if (p4pPercentage !== undefined) updates.p4pPercentage = p4pPercentage !== "" && p4pPercentage != null ? parseFloat(p4pPercentage) : null;
  if (isActive !== undefined) updates.isActive = Boolean(isActive);
  if (pricingMode !== undefined) {
    const resolvedMode = ["flat", "per_sqft", "per_linear_ft", "area_and_linear", "matrix", "hourly"].includes(pricingMode)
      ? pricingMode
      : "flat";
    updates.pricingMode = resolvedMode;
    updates.pricingMatrix = storedPricingMatrix(resolvedMode, pricingMatrix, priceRounding, linkedZoneTypeId || null);
  } else if (pricingMatrix !== undefined) {
    updates.pricingMatrix = storedPricingMatrix("matrix", pricingMatrix, priceRounding, linkedZoneTypeId || null);
  }
  if (req.body.hourlyRate !== undefined) {
    const rate = req.body.hourlyRate === "" || req.body.hourlyRate == null ? null : parseFloat(req.body.hourlyRate);
    updates.hourlyRate = rate;
    if ((updates.pricingMode ?? undefined) === "hourly" || req.body.pricingMode === "hourly") updates.basePrice = rate ?? 0;
  }
  if (req.body.minimumBillableHours !== undefined) {
    const hours = req.body.minimumBillableHours === "" || req.body.minimumBillableHours == null ? null : parseFloat(req.body.minimumBillableHours);
    updates.minimumBillableMinutes = hours != null && hours > 0 ? Math.round(hours * 60) : null;
  }
  if ((updates.pricingMode === "hourly" || req.body.pricingMode === "hourly") && !(Number(updates.hourlyRate ?? req.body.hourlyRate) > 0)) {
    res.status(400).json({ error: "Enter an hourly rate greater than zero" });
    return;
  }
  if (linkedZoneTypeId !== undefined || linkedZoneTypeIds !== undefined || pricingMatrix !== undefined) {
    const ids = storedLinkedZoneTypeIds(linkedZoneTypeId, linkedZoneTypeIds, pricingMatrix ?? updates.pricingMatrix);
    updates.linkedZoneTypeIds = ids;
    updates.linkedZoneTypeId = ids[0] ?? (linkedZoneTypeId || null);
  }
  if (fieldRequirements !== undefined) updates.fieldRequirements = normalizeFieldRequirements(fieldRequirements);

  // Off-season: validate and update together
  if (offSeasonStart !== undefined || offSeasonEnd !== undefined) {
    const mmddRe = /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
    const parsedStart = offSeasonStart || null;
    const parsedEnd = offSeasonEnd || null;
    if ((parsedStart === null) !== (parsedEnd === null)) {
      res.status(400).json({ error: "offSeasonStart and offSeasonEnd must both be set or both be empty" });
      return;
    }
    if (parsedStart && !mmddRe.test(parsedStart)) {
      res.status(400).json({ error: "offSeasonStart must be MM-DD format" });
      return;
    }
    if (parsedEnd && !mmddRe.test(parsedEnd)) {
      res.status(400).json({ error: "offSeasonEnd must be MM-DD format" });
      return;
    }
    updates.offSeasonStart = parsedStart;
    updates.offSeasonEnd = parsedEnd;
  }

  let updated;
  try {
    [updated] = await db
      .update(servicesTable)
      .set(updates)
      .where(and(eq(servicesTable.id, id), eq(servicesTable.tenantId, tenantId)))
      .returning();
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (isMissingColumnError(error) || code === "42P01") {
      res.status(503).json({ error: "Service storage is not ready yet. Reload and try again." });
      return;
    }
    if (code === "22P02" || code === "23502") {
      res.status(400).json({ error: "Check the price, P4P rate, pricing tiers, and off-season dates, then save again." });
      return;
    }
    throw error;
  }

  if (!updated) { res.status(404).json({ error: "Service not found" }); return; }
  if (updates.pricingMode !== undefined || updates.pricingMatrix !== undefined) {
    try { await syncServiceMatrix(tenantId, updated.id, updated.pricingMode, updated.pricingMatrix); }
    catch (error) { req.log?.error?.({ err: error }, "Service saved; matrix tiers were not copied"); }
  }
  res.json({ ...updated, fieldRequirements: normalizeFieldRequirements(updated.fieldRequirements), createdAt: updated.createdAt.toISOString(), updatedAt: updated.updatedAt.toISOString() });
});

// DELETE /services/:id — office roles only
router.delete("/services/:id", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  if (!await requireOfficeRole(req, res, tenantId)) return;

  const id = parseInt(req.params.id, 10);
  await db.delete(servicesTable).where(and(eq(servicesTable.id, id), eq(servicesTable.tenantId, tenantId)));
  res.status(204).send();
});

async function adoptServiceCategoryNames(tenantId: number): Promise<void> {
  await db.execute(sql`
    INSERT INTO service_categories (tenant_id, name)
    SELECT ${tenantId}, incoming.name
    FROM (
      SELECT DISTINCT ON (lower(btrim(category))) btrim(category) AS name
      FROM services
      WHERE tenant_id = ${tenantId}
        AND category IS NOT NULL
        AND btrim(category) <> ''
      ORDER BY lower(btrim(category)), btrim(category)
    ) incoming
    WHERE NOT EXISTS (
      SELECT 1 FROM service_categories existing
      WHERE existing.tenant_id = ${tenantId}
        AND lower(existing.name) = lower(incoming.name)
    )
  `);
}

function categoryStorageError(error: unknown, res: import("express").Response): boolean {
  const code = (error as { code?: string })?.code;
  if (isMissingColumnError(error) || code === "42P01") {
    res.status(503).json({ error: "Service categories are not ready yet. Reload and try again." });
    return true;
  }
  return false;
}

router.get("/settings/service-categories", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  try {
    try { await adoptServiceCategoryNames(tenantId); }
    catch (error) {
      const code = (error as { code?: string })?.code;
      if (code !== "23505" && !categoryStorageError(error, res)) throw error;
      if (code !== "23505") return;
    }
    const rows = await db.execute(sql`SELECT id, name, created_at AS "createdAt" FROM service_categories WHERE tenant_id=${tenantId} ORDER BY name`);
    res.json({ categories: rows.rows });
  } catch (error) {
    if (categoryStorageError(error, res)) return;
    throw error;
  }
});

async function createServiceCategory(req: import("express").Request, res: import("express").Response): Promise<void> {
  const tenantId = getTenantId(req);
  if (!await requireOfficeRole(req, res, tenantId)) return;
  const name = String(req.body?.name ?? "").trim();
  if (!name || name.length > 80) { res.status(400).json({ error: "Enter a category name up to 80 characters" }); return; }
  try {
    const existing = await db.execute(sql`SELECT id, name FROM service_categories WHERE tenant_id=${tenantId} AND lower(name)=lower(${name}) LIMIT 1`);
    if (existing.rows.length) { res.status(200).json(existing.rows[0]); return; }
    const inserted = await db.execute(sql`INSERT INTO service_categories (tenant_id, name) VALUES (${tenantId}, ${name}) RETURNING id, name`);
    res.status(201).json(inserted.rows[0]);
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (isMissingColumnError(error) || code === "42P01") {
      res.status(503).json({ error: "Service categories are not ready yet. Reload and try again." });
      return;
    }
    if (code === "23505") {
      const existing = await db.execute(sql`SELECT id, name FROM service_categories WHERE tenant_id=${tenantId} AND lower(name)=lower(${name}) LIMIT 1`);
      if (existing.rows.length) { res.status(200).json(existing.rows[0]); return; }
    }
    throw error;
  }
}

router.post("/settings/service-categories", createServiceCategory);
router.post("/service-categories", createServiceCategory);

router.patch("/settings/service-categories/:id", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  if (!await requireOfficeRole(req, res, tenantId)) return;
  const id = parseInt(req.params.id, 10);
  const name = String(req.body?.name ?? "").trim();
  if (!Number.isInteger(id)) { res.status(404).json({ error: "Category not found" }); return; }
  if (!name || name.length > 80) { res.status(400).json({ error: "Enter a category name up to 80 characters" }); return; }
  try {
    const current = await db.execute(sql`SELECT name FROM service_categories WHERE id=${id} AND tenant_id=${tenantId}`);
    if (!current.rows.length) { res.status(404).json({ error: "Category not found" }); return; }
    const previous = String(current.rows[0].name);
    if (previous === name) { res.json({ id, name }); return; }
    const duplicate = await db.execute(sql`SELECT id FROM service_categories WHERE tenant_id=${tenantId} AND lower(name)=lower(${name}) AND id<>${id} LIMIT 1`);
    if (duplicate.rows.length) { res.status(409).json({ error: "A category with that name already exists" }); return; }
    await db.transaction(async tx => {
      await tx.execute(sql`UPDATE service_categories SET name=${name} WHERE id=${id} AND tenant_id=${tenantId}`);
      await tx.execute(sql`UPDATE services SET category=${name} WHERE tenant_id=${tenantId} AND lower(btrim(category))=lower(${previous})`);
    });
    res.json({ id, name });
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (code === "23505") { res.status(409).json({ error: "A category with that name already exists" }); return; }
    if (categoryStorageError(error, res)) return;
    throw error;
  }
});

router.delete("/settings/service-categories/:id", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  if (!await requireOfficeRole(req, res, tenantId)) return;
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) { res.status(404).json({ error: "Category not found" }); return; }
  const current = await db.execute(sql`SELECT name FROM service_categories WHERE id=${id} AND tenant_id=${tenantId}`);
  if (!current.rows.length) { res.status(404).json({ error: "Category not found" }); return; }
  const previous = String(current.rows[0].name);
  await db.transaction(async tx => {
    await tx.execute(sql`UPDATE services SET category=NULL WHERE tenant_id=${tenantId} AND lower(btrim(category))=lower(${previous})`);
    await tx.execute(sql`DELETE FROM service_categories WHERE id=${id} AND tenant_id=${tenantId}`);
  });
  res.status(204).send();
});

export default router;
