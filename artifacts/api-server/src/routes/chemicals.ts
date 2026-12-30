import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { db, chemicalProductsTable, chemicalMixturesTable, chemicalMixtureItemsTable, chemicalApplicationsTable, jobsTable, propertiesTable, tenantsTable, usersTable, mediaAttachmentsTable, servicesTable, inventoryItemsTable, inventoryPartSizesTable, vendorsTable } from "@workspace/db";
import { chemicalUnitCode, inventoryStockUnit } from "../lib/chemicalInventory";
import { presentCoverage } from "../lib/inventoryCoverage";
import { coverageOfficeFields } from "../lib/inventoryCoverageAi";
import { ChemicalStockError, commitChemicalUse, deleteChemicalUse } from "../lib/chemicalUse";
import { ObjectStorageService } from "../lib/objectStorage";
import { eq, and, gte, lte, desc, inArray } from "drizzle-orm";
import { productConsumed } from "../lib/tankMix";
import { getTenantId, getUserId } from "../lib/tenantHelper";
import { normalizeChemicalRecordRequirements, parseStrictChemicalAppliedAt, validateChemicalRecordRequirements, validateSuppliedChemicalApplicationFields } from "../lib/chemicalRequirements";
import { coerceChemicalRecordConfig, validateConfiguredChemicalRecord } from "../lib/chemicalRecordConfig";

const router: IRouter = Router();

function mixItemsFromBody(items: unknown) {
  if (!Array.isArray(items)) return [];
  const rows: { productId: number; ratioAmount: number; ratioUnit: string; rateBasis: "per_gallon" | "per_1000_sqft"; ratePer1000: number | null }[] = [];
  for (const raw of items) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const productId = Number(item.productId);
    const rateBasis = item.rateBasis === "per_1000_sqft" ? "per_1000_sqft" : "per_gallon";
    const rate = Number(item.rateAmount ?? item.ratioAmount);
    if (!Number.isInteger(productId) || productId <= 0 || !Number.isFinite(rate) || rate < 0) continue;
    rows.push({
      productId,
      ratioAmount: rateBasis === "per_gallon" ? rate : (Number.isFinite(Number(item.ratioAmount)) ? Number(item.ratioAmount) : rate),
      ratioUnit: typeof item.ratioUnit === "string" && item.ratioUnit.trim() ? item.ratioUnit.trim() : "oz",
      rateBasis,
      ratePer1000: rateBasis === "per_1000_sqft" ? rate : null,
    });
  }
  return rows;
}

function positiveOrNull(value: unknown): number | null {
  if (value == null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}
import { chemicalReadingForChoice, sourceLabel } from "../lib/applicationWeather";
import { connectedApps, readWeatherSettings } from "../lib/weatherSettings";
import { outsideWeatherAccess } from "../lib/weatherSource";
import { resolveWeatherTown } from "../lib/weatherLocations";

router.get("/jobs/:id/chemical-weather", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  res.setHeader("Cache-Control", "no-store");
  const [row] = await db.select({ lat: propertiesTable.lat, lng: propertiesTable.lng })
    .from(jobsTable).innerJoin(propertiesTable, and(eq(propertiesTable.id, jobsTable.propertyId), eq(propertiesTable.tenantId, tenantId)))
    .where(and(eq(jobsTable.id, Number(req.params.id)), eq(jobsTable.tenantId, tenantId)));
  if (row?.lat == null || row.lng == null) {
    res.status(422).json({ error: "Set the job property's map location to load current weather, or enter observed conditions manually." }); return;
  }
  try {
    const settings = await readWeatherSettings(tenantId);
    const towns = [];
    for (const location of settings?.locations ?? []) {
      try { towns.push(await resolveWeatherTown(location.query, settings?.state)); } catch { /* skip unresolved towns */ }
    }
    const reading = await chemicalReadingForChoice({
      choice: settings?.source ?? "estimated",
      outsideAccess: await outsideWeatherAccess(),
      property: { lat: row.lat, lng: row.lng },
      towns,
      apps: connectedApps(settings?.apps ?? []),
    });
    res.json(reading);
  } catch (err) {
    res.status(503).json({ error: err instanceof Error ? err.message : "Weather is unavailable. Enter observed conditions manually." });
  }
});

// ─── Auth helpers ──────────────────────────────────────────────────────────────

async function getUserRole(tenantId: number, userId: number): Promise<string | null> {
  const [user] = await db
    .select({ role: usersTable.role })
    .from(usersTable)
    .where(and(eq(usersTable.id, userId), eq(usersTable.tenantId, tenantId)));
  return user?.role ?? null;
}

/** Only admin/office may mutate products and mixtures; technicians can only add applications */
async function requireOfficeRole(req: Request, res: Response, next: NextFunction): Promise<void> {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  const role = await getUserRole(tenantId, userId);
  if (!role || role === "technician") {
    res.status(403).json({ error: "Admin or office role required" });
    return;
  }
  next();
}

// ─── Rate calculation helpers ─────────────────────────────────────────────────

/**
 * Compute application rate per acre and per 1000 sqft from volume applied and property size.
 * propertySizeSqft = null means rates cannot be calculated.
 */
async function readInventoryLink(tenantId: number, raw: unknown): Promise<{ ok: true; id: number | null | undefined } | { ok: false; error: string }> {
  if (raw === undefined) return { ok: true, id: undefined };
  if (raw === null || raw === "") return { ok: true, id: null };
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) return { ok: false, error: "Choose an inventory chemical" };
  const [item] = await db.select({ id: inventoryItemsTable.id }).from(inventoryItemsTable)
    .where(and(eq(inventoryItemsTable.id, id), eq(inventoryItemsTable.tenantId, tenantId)));
  if (!item) return { ok: false, error: "Inventory item not found" };
  return { ok: true, id: item.id };
}

async function inventoryLinkMap(tenantId: number, ids: Array<number | null | undefined>) {
  const unique = [...new Set(ids.filter((id): id is number => typeof id === "number" && Number.isInteger(id) && id > 0))];
  const rows = unique.length
    ? await db.select({
      id: inventoryItemsTable.id,
      name: inventoryItemsTable.name,
      quantity: inventoryItemsTable.quantity,
      unit: inventoryItemsTable.unit,
      sizeName: inventoryPartSizesTable.name,
    }).from(inventoryItemsTable)
      .leftJoin(inventoryPartSizesTable, eq(inventoryItemsTable.sizeId, inventoryPartSizesTable.id))
      .where(and(eq(inventoryItemsTable.tenantId, tenantId), inArray(inventoryItemsTable.id, unique)))
    : [];
  return new Map(rows.map(row => [row.id, {
    name: row.name,
    quantity: row.quantity,
    unit: chemicalUnitCode(row.sizeName) ?? inventoryStockUnit(row.sizeName, row.unit) ?? row.unit,
  }]));
}

function presentProduct(
  row: typeof chemicalProductsTable.$inferSelect,
  link?: { name: string; quantity: number; unit: string },
) {
  return {
    ...row,
    inventoryItemId: row.inventoryItemId ?? null,
    inventoryItemName: link?.name ?? null,
    inventoryQuantity: link?.quantity ?? null,
    inventoryUnit: link?.unit ?? null,
    ...presentCoverage({ ...row, unit: row.usageUnit ?? row.unit }),
    taxInclusiveUnitCost: row.unitCost ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function presentApplication(app: typeof chemicalApplicationsTable.$inferSelect) {
  return {
    ...app,
    appliedAt: app.appliedAt.toISOString(),
    createdAt: app.createdAt.toISOString(),
    updatedAt: app.updatedAt.toISOString(),
    clockInAt: app.clockInAt ? app.clockInAt.toISOString() : null,
    clockOutAt: app.clockOutAt ? app.clockOutAt.toISOString() : null,
    rainfastUntil: app.rainfastUntil ? app.rainfastUntil.toISOString() : null,
    reentryUntil: app.reentryUntil ? app.reentryUntil.toISOString() : null,
    breakdown: (app.breakdown as unknown[]) ?? [],
  };
}

function computeRates(volumeApplied: number, propertySizeSqft: number | null) {
  if (!propertySizeSqft || propertySizeSqft <= 0) return { ratePerAcre: null, ratePer1000Sqft: null };
  const ratePer1000Sqft = (volumeApplied / propertySizeSqft) * 1000;
  const ratePerAcre = ratePer1000Sqft * 43.56;
  return { ratePerAcre: Math.round(ratePerAcre * 1000) / 1000, ratePer1000Sqft: Math.round(ratePer1000Sqft * 1000) / 1000 };
}

// ─── Chemical Products CRUD ────────────────────────────────────────────────────

router.get("/chemical-products", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const rows = await db
    .select()
    .from(chemicalProductsTable)
    .where(eq(chemicalProductsTable.tenantId, tenantId))
    .orderBy(chemicalProductsTable.name);
  const links = await inventoryLinkMap(tenantId, rows.map(row => row.inventoryItemId));
  res.json(rows.map(row => presentProduct(row, row.inventoryItemId ? links.get(row.inventoryItemId) : undefined)));
});

router.post("/chemical-products", requireOfficeRole, async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const { name, epaRegNumber, activeIngredients, signalWord, rei, phi, labelSdsUrl, unit, rainfastHours, safetyNotes } = req.body;
  if (!name) { res.status(400).json({ error: "name is required" }); return; }
  const link = await readInventoryLink(tenantId, req.body.inventoryItemId);
  if (!link.ok) { res.status(400).json({ error: link.error }); return; }
  const coverage = coverageOfficeFields({ ...req.body, usageUnit: req.body.usageUnit ?? unit ?? "oz" });
  if (!coverage.ok) { res.status(400).json({ error: coverage.error }); return; }
  const vendorId = req.body.vendorId == null || req.body.vendorId === "" ? null : Number(req.body.vendorId);
  if (vendorId != null) {
    const [vendor] = await db.select({ id: vendorsTable.id }).from(vendorsTable).where(and(eq(vendorsTable.id, vendorId), eq(vendorsTable.tenantId, tenantId))).limit(1);
    if (!vendor) { res.status(400).json({ error: "Vendor not found" }); return; }
  }
  const unitCostRaw = req.body.taxInclusiveUnitCost ?? req.body.unitCost;
  const unitCost = unitCostRaw == null || unitCostRaw === "" ? null : Number(unitCostRaw);
  if (unitCost != null && (!Number.isFinite(unitCost) || unitCost < 0)) { res.status(400).json({ error: "unitCost must be >= 0" }); return; }
  const [row] = await db.insert(chemicalProductsTable).values({
    tenantId,
    name,
    epaRegNumber: epaRegNumber ?? null,
    activeIngredients: activeIngredients ?? null,
    signalWord: signalWord ?? null,
    rei: rei ? parseInt(rei, 10) : null,
    phi: phi ? parseInt(phi, 10) : null,
    labelSdsUrl: labelSdsUrl ?? null,
    unit: coverage.fields.usageUnit ?? unit ?? "oz",
    rainfastHours: rainfastHours != null ? parseFloat(rainfastHours) : null,
    safetyNotes: typeof safetyNotes === "string" ? safetyNotes.trim() || null : null,
    inventoryItemId: link.id ?? null,
    category: typeof req.body.category === "string" ? req.body.category.trim() || null : null,
    vendorId,
    unitCost,
    purchaseSize: coverage.fields.purchaseSize,
    purchaseUnit: coverage.fields.purchaseUnit,
    usageUnit: coverage.fields.usageUnit,
    coverageAmount: coverage.fields.coverageAmount,
    coverageUnit: coverage.fields.coverageUnit,
    applicationRate: coverage.fields.applicationRate,
    applicationRateUnit: coverage.fields.applicationRateUnit,
    applicationRateArea: coverage.fields.applicationRateArea,
    applicationRateAreaUnit: coverage.fields.applicationRateAreaUnit,
  }).returning();
  const links = await inventoryLinkMap(tenantId, [row.inventoryItemId]);
  res.status(201).json(presentProduct(row, row.inventoryItemId ? links.get(row.inventoryItemId) : undefined));
});

router.patch("/chemical-products/:id", requireOfficeRole, async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const id = parseInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id, 10);
  const { name, epaRegNumber, activeIngredients, signalWord, rei, phi, labelSdsUrl, unit, isActive, rainfastHours, safetyNotes } = req.body;
  const link = await readInventoryLink(tenantId, req.body.inventoryItemId);
  if (!link.ok) { res.status(400).json({ error: link.error }); return; }
  const coverage = coverageOfficeFields({ ...req.body, usageUnit: req.body.usageUnit ?? unit });
  if (!coverage.ok) { res.status(400).json({ error: coverage.error }); return; }
  const vendorId = req.body.vendorId === undefined ? undefined : (req.body.vendorId == null || req.body.vendorId === "" ? null : Number(req.body.vendorId));
  if (vendorId) {
    const [vendor] = await db.select({ id: vendorsTable.id }).from(vendorsTable).where(and(eq(vendorsTable.id, vendorId), eq(vendorsTable.tenantId, tenantId))).limit(1);
    if (!vendor) { res.status(400).json({ error: "Vendor not found" }); return; }
  }
  const unitCostRaw = req.body.taxInclusiveUnitCost ?? req.body.unitCost;
  const [row] = await db.update(chemicalProductsTable).set({
    ...(name && { name }),
    ...(epaRegNumber !== undefined && { epaRegNumber }),
    ...(activeIngredients !== undefined && { activeIngredients }),
    ...(signalWord !== undefined && { signalWord }),
    ...(rei !== undefined && { rei: rei ? parseInt(rei, 10) : null }),
    ...(phi !== undefined && { phi: phi ? parseInt(phi, 10) : null }),
    ...(labelSdsUrl !== undefined && { labelSdsUrl }),
    ...(coverage.fields.usageUnit ? { unit: coverage.fields.usageUnit, usageUnit: coverage.fields.usageUnit } : unit ? { unit } : {}),
    ...(isActive !== undefined && { isActive }),
    ...(rainfastHours !== undefined && { rainfastHours: rainfastHours != null ? parseFloat(rainfastHours) : null }),
    ...(safetyNotes !== undefined && { safetyNotes: typeof safetyNotes === "string" ? safetyNotes.trim() || null : null }),
    ...(link.id !== undefined && { inventoryItemId: link.id }),
    ...(req.body.category !== undefined && { category: typeof req.body.category === "string" ? req.body.category.trim() || null : null }),
    ...(vendorId !== undefined && { vendorId }),
    ...(unitCostRaw !== undefined && { unitCost: unitCostRaw == null || unitCostRaw === "" ? null : Number(unitCostRaw) }),
    ...(req.body.purchaseSize !== undefined && { purchaseSize: coverage.fields.purchaseSize }),
    ...(req.body.purchaseUnit !== undefined && { purchaseUnit: coverage.fields.purchaseUnit }),
    ...(req.body.coverageAmount !== undefined && { coverageAmount: coverage.fields.coverageAmount, coverageUnit: coverage.fields.coverageUnit }),
    ...(req.body.applicationRate !== undefined && {
      applicationRate: coverage.fields.applicationRate,
      applicationRateUnit: coverage.fields.applicationRateUnit,
      applicationRateArea: coverage.fields.applicationRateArea,
      applicationRateAreaUnit: coverage.fields.applicationRateAreaUnit,
    }),
  }).where(and(eq(chemicalProductsTable.id, id), eq(chemicalProductsTable.tenantId, tenantId))).returning();
  if (!row) { res.status(404).json({ error: "Not found" }); return; }
  const links = await inventoryLinkMap(tenantId, [row.inventoryItemId]);
  res.json(presentProduct(row, row.inventoryItemId ? links.get(row.inventoryItemId) : undefined));
});

router.delete("/chemical-products/:id", requireOfficeRole, async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const id = parseInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id, 10);
  const documents = await db.transaction(async tx => {
    // FK failures roll back without touching documents.
    const deleted = await tx.delete(chemicalProductsTable).where(and(eq(chemicalProductsTable.id, id), eq(chemicalProductsTable.tenantId, tenantId))).returning({ id: chemicalProductsTable.id });
    if (!deleted.length) return [];
    return tx.delete(mediaAttachmentsTable).where(and(
      eq(mediaAttachmentsTable.tenantId, tenantId), eq(mediaAttachmentsTable.entityId, id),
      inArray(mediaAttachmentsTable.entityType, ["chemical_sds", "chemical_msds"]),
    )).returning({ fileKey: mediaAttachmentsTable.fileKey });
  });
  const storage = new ObjectStorageService();
  for (const document of documents) {
    try { await storage.deleteObjectEntity(document.fileKey); }
    catch (error) { req.log.error({ err: error, fileKey: document.fileKey }, "Deleted chemical product document cleanup failed"); }
  }
  res.sendStatus(204);
});

// ─── Chemical Mixtures CRUD ────────────────────────────────────────────────────

router.get("/chemical-mixtures", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const mixtures = await db
    .select()
    .from(chemicalMixturesTable)
    .where(eq(chemicalMixturesTable.tenantId, tenantId))
    .orderBy(chemicalMixturesTable.name);

  // Fetch all items for this tenant's mixtures in one query, scoped by mixture ownership
  const mixtureIds = mixtures.map(m => m.id);
  const items = mixtureIds.length
    ? await db
        .select({ item: chemicalMixtureItemsTable, productName: chemicalProductsTable.name, productUnit: chemicalProductsTable.unit, activeIngredients: chemicalProductsTable.activeIngredients })
        .from(chemicalMixtureItemsTable)
        .leftJoin(chemicalProductsTable, and(
          eq(chemicalMixtureItemsTable.productId, chemicalProductsTable.id),
          eq(chemicalProductsTable.tenantId, tenantId),
        ))
        .where(inArray(chemicalMixtureItemsTable.mixtureId, mixtureIds))
    : [];

  const itemsByMixture = items.reduce<Record<number, typeof items>>((acc, r) => {
    const mid = r.item.mixtureId;
    if (!acc[mid]) acc[mid] = [];
    acc[mid].push(r);
    return acc;
  }, {});

  res.json(mixtures.map(m => ({
    ...m,
    createdAt: m.createdAt.toISOString(),
    updatedAt: m.updatedAt.toISOString(),
    items: (itemsByMixture[m.id] ?? []).map(r => ({
      id: r.item.id,
      mixtureId: r.item.mixtureId,
      productId: r.item.productId,
      productName: r.productName ?? null,
      productUnit: r.productUnit ?? null,
      activeIngredients: r.activeIngredients ?? null,
      ratioAmount: r.item.ratioAmount,
      ratioUnit: r.item.ratioUnit,
      rateBasis: r.item.rateBasis,
      ratePer1000: r.item.ratePer1000,
    })),
  })));
});

router.post("/chemical-mixtures", requireOfficeRole, async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const { name, description, items } = req.body;
  if (!name) { res.status(400).json({ error: "name is required" }); return; }
  const mixItems = mixItemsFromBody(items);
  const requestedProductIds = [...new Set(mixItems.map(item => item.productId))];
  if (requestedProductIds.length) {
    const ownedProducts = await db
      .select({ id: chemicalProductsTable.id })
      .from(chemicalProductsTable)
      .where(and(inArray(chemicalProductsTable.id, requestedProductIds), eq(chemicalProductsTable.tenantId, tenantId)));
    if (ownedProducts.length !== requestedProductIds.length) {
      res.status(403).json({ error: "One or more products do not belong to your account" });
      return;
    }
  }

  const [mixture] = await db.transaction(async tx => {
    const [created] = await tx.insert(chemicalMixturesTable).values({
      tenantId,
      name,
      description: description ?? null,
      tankCapacityGallons: positiveOrNull(req.body?.tankCapacityGallons),
      coverageSqft: positiveOrNull(req.body?.coverageSqft),
    }).returning();
    if (mixItems.length) {
      await tx.insert(chemicalMixtureItemsTable).values(mixItems.map(item => ({ mixtureId: created.id, ...item })));
    }
    return [created];
  });

  // Return with items (join scoped to tenant's products)
  const savedItems = await db
    .select({ item: chemicalMixtureItemsTable, productName: chemicalProductsTable.name, activeIngredients: chemicalProductsTable.activeIngredients })
    .from(chemicalMixtureItemsTable)
    .leftJoin(chemicalProductsTable, and(
      eq(chemicalMixtureItemsTable.productId, chemicalProductsTable.id),
      eq(chemicalProductsTable.tenantId, tenantId),
    ))
    .where(eq(chemicalMixtureItemsTable.mixtureId, mixture.id));

  res.status(201).json({
    ...mixture,
    createdAt: mixture.createdAt.toISOString(),
    updatedAt: mixture.updatedAt.toISOString(),
    items: savedItems.map(r => ({
      id: r.item.id,
      mixtureId: r.item.mixtureId,
      productId: r.item.productId,
      productName: r.productName ?? null,
      activeIngredients: r.activeIngredients ?? null,
      ratioAmount: r.item.ratioAmount,
      ratioUnit: r.item.ratioUnit,
      rateBasis: r.item.rateBasis,
      ratePer1000: r.item.ratePer1000,
    })),
  });
});

router.patch("/chemical-mixtures/:id", requireOfficeRole, async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const id = parseInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id, 10);
  const { name, description, isActive, items } = req.body;

  const mixItems = Array.isArray(items) ? mixItemsFromBody(items) : null;
  if (mixItems?.length) {
    const requestedProductIds = [...new Set(mixItems.map(item => item.productId))];
    const ownedProducts = await db
      .select({ id: chemicalProductsTable.id })
      .from(chemicalProductsTable)
      .where(and(inArray(chemicalProductsTable.id, requestedProductIds), eq(chemicalProductsTable.tenantId, tenantId)));
    if (ownedProducts.length !== requestedProductIds.length) {
      res.status(403).json({ error: "One or more products do not belong to your account" });
      return;
    }
  }
  const [mixture] = await db.transaction(async tx => {
    const [updated] = await tx.update(chemicalMixturesTable).set({
      ...(name && { name }),
      ...(description !== undefined && { description }),
      ...(isActive !== undefined && { isActive }),
      ...(req.body?.tankCapacityGallons !== undefined && { tankCapacityGallons: positiveOrNull(req.body.tankCapacityGallons) }),
      ...(req.body?.coverageSqft !== undefined && { coverageSqft: positiveOrNull(req.body.coverageSqft) }),
    }).where(and(eq(chemicalMixturesTable.id, id), eq(chemicalMixturesTable.tenantId, tenantId))).returning();
    if (!updated) return [];
    if (mixItems) {
      await tx.delete(chemicalMixtureItemsTable).where(eq(chemicalMixtureItemsTable.mixtureId, id));
      if (mixItems.length) await tx.insert(chemicalMixtureItemsTable).values(mixItems.map(item => ({ mixtureId: id, ...item })));
    }
    return [updated];
  });
  if (!mixture) { res.status(404).json({ error: "Not found" }); return; }

  // Return with items (join scoped to tenant's products)
  const savedItems = await db
    .select({ item: chemicalMixtureItemsTable, productName: chemicalProductsTable.name, activeIngredients: chemicalProductsTable.activeIngredients })
    .from(chemicalMixtureItemsTable)
    .leftJoin(chemicalProductsTable, and(
      eq(chemicalMixtureItemsTable.productId, chemicalProductsTable.id),
      eq(chemicalProductsTable.tenantId, tenantId),
    ))
    .where(eq(chemicalMixtureItemsTable.mixtureId, id));

  res.json({
    ...mixture,
    createdAt: mixture.createdAt.toISOString(),
    updatedAt: mixture.updatedAt.toISOString(),
    items: savedItems.map(r => ({
      id: r.item.id,
      mixtureId: r.item.mixtureId,
      productId: r.item.productId,
      productName: r.productName ?? null,
      activeIngredients: r.activeIngredients ?? null,
      ratioAmount: r.item.ratioAmount,
      ratioUnit: r.item.ratioUnit,
      rateBasis: r.item.rateBasis,
      ratePer1000: r.item.ratePer1000,
    })),
  });
});

router.delete("/chemical-mixtures/:id", requireOfficeRole, async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const id = parseInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id, 10);

  // Verify ownership before touching any rows
  const [mixture] = await db.select({ id: chemicalMixturesTable.id })
    .from(chemicalMixturesTable)
    .where(and(eq(chemicalMixturesTable.id, id), eq(chemicalMixturesTable.tenantId, tenantId)));
  if (!mixture) { res.status(404).json({ error: "Not found" }); return; }

  // Safe to delete — ownership confirmed
  await db.delete(chemicalMixtureItemsTable).where(eq(chemicalMixtureItemsTable.mixtureId, id));
  await db.delete(chemicalMixturesTable).where(and(eq(chemicalMixturesTable.id, id), eq(chemicalMixturesTable.tenantId, tenantId)));
  res.sendStatus(204);
});

// ─── Chemical Applications ─────────────────────────────────────────────────────

router.get("/chemical-applications", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const { startDate, endDate, propertyId, applicatorId, jobId } = req.query as Record<string, string>;

  const rows = await db
    .select({
      app: chemicalApplicationsTable,
      jobTitle: jobsTable.title,
      propertyAddress: propertiesTable.address,
    })
    .from(chemicalApplicationsTable)
    .leftJoin(jobsTable, eq(chemicalApplicationsTable.jobId, jobsTable.id))
    .leftJoin(propertiesTable, eq(jobsTable.propertyId, propertiesTable.id))
    .where(and(
      eq(chemicalApplicationsTable.tenantId, tenantId),
      startDate ? gte(chemicalApplicationsTable.appliedAt, new Date(startDate)) : undefined,
      endDate ? lte(chemicalApplicationsTable.appliedAt, new Date(endDate)) : undefined,
      propertyId ? eq(jobsTable.propertyId, parseInt(propertyId, 10)) : undefined,
      applicatorId ? eq(chemicalApplicationsTable.applicatorId, parseInt(applicatorId, 10)) : undefined,
      jobId ? eq(chemicalApplicationsTable.jobId, parseInt(jobId, 10)) : undefined,
    ) as ReturnType<typeof and>)
    .orderBy(desc(chemicalApplicationsTable.appliedAt));

  res.json(rows.map(r => ({
    ...r.app,
    appliedAt: r.app.appliedAt.toISOString(),
    createdAt: r.app.createdAt.toISOString(),
    updatedAt: r.app.updatedAt.toISOString(),
    breakdown: (r.app.breakdown as unknown[]) ?? [],
    jobTitle: r.jobTitle ?? null,
    propertyAddress: r.propertyAddress ?? null,
  })));
});

router.get("/jobs/:id/chemical-applications", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const jobId = parseInt(req.params.id, 10);

  // Verify job belongs to tenant
  const [job] = await db.select().from(jobsTable).where(and(eq(jobsTable.id, jobId), eq(jobsTable.tenantId, tenantId)));
  if (!job) { res.status(404).json({ error: "Not found" }); return; }

  const rows = await db
    .select()
    .from(chemicalApplicationsTable)
    .where(and(eq(chemicalApplicationsTable.jobId, jobId), eq(chemicalApplicationsTable.tenantId, tenantId)))
    .orderBy(desc(chemicalApplicationsTable.appliedAt));

  res.json(rows.map(r => ({
    ...r,
    appliedAt: r.appliedAt.toISOString(),
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    breakdown: (r.breakdown as unknown[]) ?? [],
  })));
});

async function writeJobChemicalApplication(req: Request, res: Response, jobId: number, existingId: number | null): Promise<void> {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);

  // Verify job belongs to tenant and fetch property size
  const [jobRow] = await db
    .select({ job: jobsTable, size: propertiesTable.size, sizeUnit: propertiesTable.sizeUnit })
    .from(jobsTable)
    .leftJoin(propertiesTable, eq(jobsTable.propertyId, propertiesTable.id))
    .where(and(eq(jobsTable.id, jobId), eq(jobsTable.tenantId, tenantId)));
  if (!jobRow) { res.status(404).json({ error: "Job not found" }); return; }
  const lineServices=((jobRow.job.lineItems??[]) as Array<{serviceId?:number}>).map(item=>item.serviceId).filter((id):id is number=>Number.isSafeInteger(id));
  const available=[...new Set([jobRow.job.serviceId,...lineServices].filter((id):id is number=>id!=null))];
  let applicationServiceId:number|null=req.body.serviceId!=null?Number(req.body.serviceId):(available.length===1?available[0]:null);
  if((available.length>1&&applicationServiceId==null)||(applicationServiceId!=null&&!available.includes(applicationServiceId))){
    res.status(400).json({error:"Choose the service on this visit that this chemical application was used for."});return;
  }
  const [applicationService]=applicationServiceId?await db.select({name:servicesTable.name}).from(servicesTable).where(and(eq(servicesTable.id,applicationServiceId),eq(servicesTable.tenantId,tenantId))):[];

  const {
    mixtureId, productId, volumeApplied, volumeUnit,
    treatedArea, areaUnit, treatedZoneName,
    targetPest, applicationMethod, windSpeed, windDirection, temperature,
    appliedAt, applicatorName, applicatorLicenseNumber, notes,
    humidity, precipitationChance, rainStatus, dilutionRate, customFieldValues, clockInAt, clockOutAt,
  } = req.body;

  const parsedVolume = Number(volumeApplied);
  const hasMixture = mixtureId !== undefined && mixtureId !== null && mixtureId !== "";
  const hasProduct = productId !== undefined && productId !== null && productId !== "";
  const parsedMixtureId = hasMixture && /^\d+$/.test(String(mixtureId)) ? Number(mixtureId) : NaN;
  const parsedProductId = hasProduct && /^\d+$/.test(String(productId)) ? Number(productId) : NaN;
  const parsedAppliedAt = parseStrictChemicalAppliedAt(appliedAt);

  if (!Number.isFinite(parsedVolume) || parsedVolume <= 0) {
    res.status(400).json({ error: "Volume applied must be a positive number", fields: { volumeApplied: "Enter a positive amount" } });
    return;
  }
  if (hasMixture && (!Number.isInteger(parsedMixtureId) || parsedMixtureId <= 0)) {
    res.status(400).json({ error: "Mixture must be a positive integer", fields: { productOrMixture: "Select a valid mixture" } });
    return;
  }
  if (hasProduct && (!Number.isInteger(parsedProductId) || parsedProductId <= 0)) {
    res.status(400).json({ error: "Product must be a positive integer", fields: { productOrMixture: "Select a valid product" } });
    return;
  }
  if (!hasMixture && !hasProduct || hasMixture && hasProduct) {
    res.status(400).json({ error: "Select exactly one mixture or product", fields: { productOrMixture: "Select exactly one mixture or product" } });
    return;
  }
  if (typeof volumeUnit !== "string" || !volumeUnit.trim()) {
    res.status(400).json({ error: "Volume unit is required", fields: { volumeUnit: "Select a volume unit" } });
    return;
  }
  if (!parsedAppliedAt || Number.isNaN(parsedAppliedAt.getTime())) {
    res.status(400).json({ error: "Applied date and time are required", fields: { appliedAt: "Enter a valid application date and time" } });
    return;
  }
  const suppliedFieldErrors = validateSuppliedChemicalApplicationFields(req.body);
  if (Object.keys(suppliedFieldErrors).length > 0) {
    res.status(400).json({ error: "Correct the invalid chemical record fields", fields: suppliedFieldErrors });
    return;
  }

  // Determine applicator name
  let resolvedApplicatorName = applicatorName ?? null;
  if (!resolvedApplicatorName) {
    const [u] = await db.select({ name: usersTable.name }).from(usersTable).where(and(eq(usersTable.id, userId), eq(usersTable.tenantId, tenantId)));
    resolvedApplicatorName = u?.name ?? null;
  }

  const [tenant] = await db
    .select({ chemicalRecordRequirements: tenantsTable.chemicalRecordRequirements, chemicalRecordConfig: tenantsTable.chemicalRecordConfig })
    .from(tenantsTable)
    .where(eq(tenantsTable.id, tenantId));
  const weatherSettings = await readWeatherSettings(tenantId);
  const choice = weatherSettings?.source ?? "estimated";
  const connectedNames = connectedApps(weatherSettings?.apps ?? []).map(app => app.id === "ambient" ? "Ambient Weather" : app.id === "wunderground" ? "Weather Underground" : app.id === "tempest" ? "WeatherFlow Tempest" : app.id === "ecowitt" ? "Ecowitt" : app.id === "davis" ? "Davis WeatherLink" : app.id);
  const requestedSource = typeof req.body.weatherSource === "string" ? req.body.weatherSource.trim() : "";
  const fallbackSource = sourceLabel(choice, connectedNames);
  const weatherSource = (
    choice === "stations" && connectedNames.length > 0 && connectedNames.some(name => requestedSource.startsWith(name))
    || choice === "stations" && connectedNames.length === 0 && (requestedSource === "Average estimated weather" || requestedSource.includes("Open-Meteo"))
    || choice === "combined" && (requestedSource === "Combined stations" || requestedSource === "Average estimated weather")
    || choice === "estimated" && requestedSource.includes("Open-Meteo")
  ) ? requestedSource.slice(0, 200) : fallbackSource;
  const requirements = normalizeChemicalRecordRequirements(tenant?.chemicalRecordRequirements);
  const recordConfig = coerceChemicalRecordConfig(tenant?.chemicalRecordConfig, tenant?.chemicalRecordRequirements);
  const requirementErrors = {
    ...validateChemicalRecordRequirements({ ...req.body, applicatorName: resolvedApplicatorName }, requirements),
    ...validateConfiguredChemicalRecord({ ...req.body, applicatorName: resolvedApplicatorName, productName: hasProduct || hasMixture ? "selected" : "" }, recordConfig),
  };
  if (Object.keys(requirementErrors).length > 0) {
    res.status(400).json({ error: "Complete all required chemical record fields", fields: requirementErrors });
    return;
  }

  // Compute area in sqft for rate calculation.
  // Prefer the technician-entered treatedArea over the property's stored size.
  let propertySizeSqft: number | null = null;
  if (treatedArea && parseFloat(treatedArea) > 0) {
    const unit = areaUnit ?? "sqft";
    propertySizeSqft = unit === "acres" ? parseFloat(treatedArea) * 43560 : parseFloat(treatedArea);
  } else if (jobRow.size) {
    propertySizeSqft = jobRow.sizeUnit === "acres" ? jobRow.size * 43560 : jobRow.size;
  }

  // Build breakdown
  let breakdown: object[] = [];
  let mixtureName: string | null = null;
  let productName: string | null = null;

  if (mixtureId) {
    const [mixture] = await db.select().from(chemicalMixturesTable)
      .where(and(eq(chemicalMixturesTable.id, parsedMixtureId), eq(chemicalMixturesTable.tenantId, tenantId)));
    if (!mixture) { res.status(404).json({ error: "Mixture not found" }); return; }
    mixtureName = mixture.name;

    const items = await db
      .select({ item: chemicalMixtureItemsTable, product: chemicalProductsTable })
      .from(chemicalMixtureItemsTable)
      .leftJoin(chemicalProductsTable, and(
        eq(chemicalMixtureItemsTable.productId, chemicalProductsTable.id),
        eq(chemicalProductsTable.tenantId, tenantId),
      ))
      .where(eq(chemicalMixtureItemsTable.mixtureId, parsedMixtureId));

    breakdown = items.map(({ item, product }) => {
      const amountApplied = productConsumed({
        productId: item.productId,
        rateBasis: item.rateBasis === "per_1000_sqft" ? "per_1000_sqft" : "per_gallon",
        rate: item.rateBasis === "per_1000_sqft" ? Number(item.ratePer1000 ?? item.ratioAmount) : item.ratioAmount,
        ratioUnit: item.ratioUnit,
      }, {
        gallonsSprayed: parsedVolume,
        areaSqft: propertySizeSqft,
        tankCapacityGallons: mixture.tankCapacityGallons,
        coverageSqft: mixture.coverageSqft,
      });
      const rates = computeRates(amountApplied, propertySizeSqft);
      return {
        productId: item.productId,
        productName: product?.name ?? null,
        activeIngredients: product?.activeIngredients ?? null,
        epaRegNumber: product?.epaRegNumber ?? null,
        amountApplied,
        unit: item.ratioUnit,
        ratePerAcre: rates.ratePerAcre,
        ratePer1000Sqft: rates.ratePer1000Sqft,
      };
    });
  } else if (productId) {
    const [product] = await db.select().from(chemicalProductsTable)
      .where(and(eq(chemicalProductsTable.id, parsedProductId), eq(chemicalProductsTable.tenantId, tenantId)));
    if (!product) { res.status(404).json({ error: "Product not found" }); return; }
    productName = product.name;

    const rates = computeRates(parsedVolume, propertySizeSqft);
    breakdown = [{
      productId: product.id,
      productName: product.name,
      activeIngredients: product.activeIngredients ?? null,
      epaRegNumber: product.epaRegNumber ?? null,
      amountApplied: parsedVolume,
      unit: volumeUnit ?? "gal",
      ratePerAcre: rates.ratePerAcre,
      ratePer1000Sqft: rates.ratePer1000Sqft,
    }];
  }

  const draft = {
    tenantId,
    serviceId:applicationServiceId,
    serviceName:applicationService?.name??null,
    jobId,
    applicatorId: userId,
    applicatorName: typeof resolvedApplicatorName === "string" ? resolvedApplicatorName.trim() : null,
    applicatorLicenseNumber: typeof applicatorLicenseNumber === "string" ? applicatorLicenseNumber.trim() : null,
    mixtureId: hasMixture ? parsedMixtureId : null,
    productId: hasProduct ? parsedProductId : null,
    mixtureName,
    productName,
    volumeApplied: parsedVolume,
    volumeUnit: volumeUnit.trim(),
    treatedArea: treatedArea ? parseFloat(treatedArea) : null,
    areaUnit: treatedArea ? (typeof areaUnit === "string" ? areaUnit.trim() : "sqft") : null,
    treatedZoneName: typeof treatedZoneName === "string" ? treatedZoneName.trim() : null,
    targetPest: typeof targetPest === "string" ? targetPest.trim() : null,
    applicationMethod: typeof applicationMethod === "string" ? applicationMethod.trim() : null,
    windSpeed: windSpeed ? parseFloat(windSpeed) : null,
    windDirection: typeof windDirection === "string" ? windDirection.trim() : null,
    temperature: temperature ? parseFloat(temperature) : null,
    humidity: humidity != null && humidity !== "" ? parseFloat(humidity) : null,
    precipitationChance: precipitationChance != null && precipitationChance !== "" ? parseFloat(precipitationChance) : null,
    rainStatus: rainStatus === "rain" || rainStatus === "dry" ? rainStatus : null,
    dilutionRate: typeof dilutionRate === "string" ? dilutionRate.trim() || null : null,
    customFieldValues: customFieldValues && typeof customFieldValues === "object" ? customFieldValues : {},
    clockInAt: typeof clockInAt === "string" && clockInAt ? new Date(clockInAt) : null,
    clockOutAt: typeof clockOutAt === "string" && clockOutAt ? new Date(clockOutAt) : null,
    appliedAt: parsedAppliedAt,
    breakdown,
    notes: typeof notes === "string" ? notes.trim() : null,
    weatherSource,
  };
  try {
    const app = await commitChemicalUse(tenantId, draft, existingId);
    res.status(existingId == null ? 201 : 200).json(presentApplication(app));
  } catch (error) {
    if (error instanceof ChemicalStockError) {
      res.status(error.status).json({ error: error.message });
      return;
    }
    throw error;
  }
}

router.post("/jobs/:id/chemical-applications", async (req, res): Promise<void> => {
  const jobId = parseInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id, 10);
  await writeJobChemicalApplication(req, res, jobId, null);
});

// ─── Chemical Applications CSV Export ─────────────────────────────────────────

router.get("/chemical-applications/export", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const { startDate, endDate, applicatorId } = req.query as Record<string, string>;

  const rows = await db
    .select({
      app: chemicalApplicationsTable,
      jobTitle: jobsTable.title,
      propertyAddress: propertiesTable.address,
    })
    .from(chemicalApplicationsTable)
    .leftJoin(jobsTable, eq(chemicalApplicationsTable.jobId, jobsTable.id))
    .leftJoin(propertiesTable, eq(jobsTable.propertyId, propertiesTable.id))
    .where(and(
      eq(chemicalApplicationsTable.tenantId, tenantId),
      startDate ? gte(chemicalApplicationsTable.appliedAt, new Date(startDate)) : undefined,
      endDate ? lte(chemicalApplicationsTable.appliedAt, new Date(endDate)) : undefined,
      applicatorId ? eq(chemicalApplicationsTable.applicatorId, parseInt(applicatorId, 10)) : undefined,
    ) as ReturnType<typeof and>)
    .orderBy(desc(chemicalApplicationsTable.appliedAt));

  // CSV helpers
  const esc = (v: unknown): string => {
    if (v == null) return '';
    const s = String(v);
    if (s.includes(',') || s.includes('"') || s.includes('\n')) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };

  type BreakdownItem = {
    productName?: string | null;
    epaRegNumber?: string | null;
    activeIngredients?: string | null;
    amountApplied?: number | null;
    unit?: string | null;
    ratePerAcre?: number | null;
    ratePer1000Sqft?: number | null;
  };

  const headers = [
    'Application ID', 'Applied At', 'Job', 'Property Address',
    'Mixture / Product', 'Volume Applied', 'Volume Unit',
    'Treated Area', 'Area Unit', 'Treated Zone',
    'Target Pest', 'Application Method',
    'Wind Speed (mph)', 'Wind Direction', 'Temperature (°F)',
    'Applicator Name', 'Applicator License #', 'Notes',
    'Breakdown (Product | EPA Reg # | Active Ingredients | Amount Applied | Rate/Acre | Rate/1000sqft)',
  ];

  const dataRows = rows.map(r => {
    const app = r.app;
    const jobLabel = app.jobId == null
      ? 'job deleted'
      : (r.jobTitle ?? `Job #${app.jobId}`);

    const breakdown = (app.breakdown as BreakdownItem[] | null) ?? [];
    const breakdownStr = breakdown.map(b =>
      [b.productName, b.epaRegNumber, b.activeIngredients,
       b.amountApplied != null ? `${b.amountApplied} ${b.unit ?? ''}`.trim() : '',
       b.ratePerAcre != null ? `${b.ratePerAcre}/ac` : '',
       b.ratePer1000Sqft != null ? `${b.ratePer1000Sqft}/1ksqft` : '',
      ].map(v => v ?? '').join(' | ')
    ).join('; ');

    return [
      app.id,
      app.appliedAt.toISOString(),
      jobLabel,
      r.propertyAddress ?? '',
      app.mixtureName ?? app.productName ?? '',
      app.volumeApplied,
      app.volumeUnit,
      app.treatedArea ?? '',
      app.areaUnit ?? '',
      app.treatedZoneName ?? '',
      app.targetPest ?? '',
      app.applicationMethod ?? '',
      app.windSpeed ?? '',
      app.windDirection ?? '',
      app.temperature ?? '',
      app.applicatorName ?? '',
      app.applicatorLicenseNumber ?? '',
      app.notes ?? '',
      breakdownStr,
    ].map(esc).join(',');
  });

  const csv = [headers.map(esc).join(','), ...dataRows].join('\r\n');

  const filename = `chemical-applications-${new Date().toISOString().slice(0, 10)}.csv`;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send('\uFEFF' + csv); // BOM for Excel compatibility
});

router.patch("/chemical-applications/:id", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const id = parseInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id, 10);
  const [existing] = await db.select({ id: chemicalApplicationsTable.id, jobId: chemicalApplicationsTable.jobId })
    .from(chemicalApplicationsTable)
    .where(and(eq(chemicalApplicationsTable.id, id), eq(chemicalApplicationsTable.tenantId, tenantId)));
  if (!existing?.jobId) { res.status(404).json({ error: "Application not found" }); return; }
  await writeJobChemicalApplication(req, res, existing.jobId, id);
});

router.delete("/chemical-applications/:id", requireOfficeRole, async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const id = parseInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id, 10);
  try {
    const removed = await deleteChemicalUse(tenantId, id);
    if (!removed) { res.status(404).json({ error: "Application not found" }); return; }
    res.sendStatus(204);
  } catch (error) {
    if (error instanceof ChemicalStockError) {
      res.status(error.status).json({ error: error.message });
      return;
    }
    throw error;
  }
});

export default router;
