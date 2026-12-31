import { and, eq, inArray } from "drizzle-orm";
import { catalogPriceForProperty, type MeasuredProperty, type MeasuredService } from "./pricingMatrix";

type LineRecord = Record<string, unknown>;

function isRecord(value: unknown): value is LineRecord {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Drop intro/terms blocks. They are not billable lines. */
export function billableTemplateLines(raw: unknown): LineRecord[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(item => isRecord(item) && item.type !== "text_block");
}

/** True when the caller sent a real line, not a blank placeholder. */
export function callerSuppliedLines(raw: unknown): boolean {
  return billableTemplateLines(raw).some(row => {
    const description = typeof row.description === "string" ? row.description.trim() : "";
    return !!description || !!row.serviceId || !!row.inventoryItemId || !!row.catalogId || !!row.planTemplateId
      || row.kind === "custom" || row.kind === "kit";
  });
}

function addOnDollars(line: LineRecord): number {
  const extras = Array.isArray(line.bundledServices)
    ? line.bundledServices.reduce((sum, extra) => sum + (isRecord(extra) ? Number(extra.unitPrice) || 0 : 0), 0)
    : 0;
  const parts = Array.isArray(line.bundledParts)
    ? line.bundledParts.reduce((sum, part) => sum + (isRecord(part) ? (Number(part.quantity) || 0) * (Number(part.unitPrice) || 0) : 0), 0)
    : 0;
  const charges = Array.isArray(line.bundledCharges)
    ? line.bundledCharges.reduce((sum, charge) => sum + (isRecord(charge) ? (Number(charge.quantity) || 0) * (Number(charge.unitPrice) || 0) : 0), 0)
    : 0;
  return extras + parts + charges;
}

/**
 * Rewrite a service line's unit price from the property measurement.
 * Kits, parts, plans, pass-through lines, job lines, and typed prices stay as sent.
 */
export function priceCatalogLine<T extends LineRecord>(line: T, service: (MeasuredService & { id: number }) | undefined, property: MeasuredProperty | null): T {
  if (line.jobId) return line;
  if (line.priceOverridden === true) return line;
  const kind = line.kind;
  if (kind === "custom" || kind === "part" || kind === "kit" || kind === "plan") return line;
  const serviceId = typeof line.serviceId === "number" ? line.serviceId : null;
  if (!serviceId || !service || service.id !== serviceId) return line;
  const unitPrice = Math.round((catalogPriceForProperty(service, property) + addOnDollars(line)) * 100) / 100;
  const quantity = Number(line.quantity ?? line.qty ?? 1);
  return {
    ...line,
    unitPrice,
    ...(Number.isFinite(quantity) ? { total: Math.round(quantity * unitPrice * 100) / 100 } : {}),
  };
}

/** Apply matrix and measured prices for service lines. Does not change job lines. */
export async function applyCatalogPrices<T extends LineRecord>(
  tenantId: number,
  items: T[],
  propertyIdFor: (item: T) => number | null,
): Promise<T[]> {
  const serviceIds = new Set<number>();
  const propertyIds = new Set<number>();
  for (const item of items) {
    if (item.jobId || item.priceOverridden === true) continue;
    const kind = item.kind;
    if (kind === "custom" || kind === "part" || kind === "kit" || kind === "plan") continue;
    if (typeof item.serviceId === "number" && item.serviceId > 0) serviceIds.add(item.serviceId);
    const propertyId = propertyIdFor(item);
    if (typeof propertyId === "number" && propertyId > 0) propertyIds.add(propertyId);
  }
  if (serviceIds.size === 0) return items;
  const { db, propertiesTable, servicesTable } = await import("@workspace/db");
  const services = await db.select({
    id: servicesTable.id,
    pricingMode: servicesTable.pricingMode,
    basePrice: servicesTable.basePrice,
    linearRate: servicesTable.linearRate,
    pricingMatrix: servicesTable.pricingMatrix,
    linkedZoneTypeId: servicesTable.linkedZoneTypeId,
    linkedZoneTypeIds: servicesTable.linkedZoneTypeIds,
  }).from(servicesTable).where(and(eq(servicesTable.tenantId, tenantId), inArray(servicesTable.id, [...serviceIds])));
  const properties = propertyIds.size
    ? await db.select({
      id: propertiesTable.id,
      measurementPolygons: propertiesTable.measurementPolygons,
      serviceableAreaSqft: propertiesTable.serviceableAreaSqft,
      perimeterLinearFeet: propertiesTable.perimeterLinearFeet,
    }).from(propertiesTable).where(and(eq(propertiesTable.tenantId, tenantId), inArray(propertiesTable.id, [...propertyIds])))
    : [];
  const serviceById = new Map(services.map(service => [service.id, service]));
  const propertyById = new Map(properties.map(property => [property.id, property]));
  return items.map(item => {
    const propertyId = propertyIdFor(item);
    const service = typeof item.serviceId === "number" ? serviceById.get(item.serviceId) : undefined;
    const property = typeof propertyId === "number" ? propertyById.get(propertyId) ?? null : null;
    return priceCatalogLine(item, service, property);
  });
}
