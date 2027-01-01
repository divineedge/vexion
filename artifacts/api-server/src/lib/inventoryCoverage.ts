/**
 * Coverage and application-rate math for fertilizer, seed, and chemical products.
 * 1 gallon = 128 fluid ounces. 16 weight ounces = 1 pound. Bare "oz" stays a fluid ounce.
 * Weight never converts to volume.
 */
import { areaInSquareFeet, convertStockAmount, parseAreaUnit, parseLengthUnit, parseStockUnit, roundStock } from "./chemicalInventory";

export type CoverageFields = {
  purchaseSize: number | null;
  purchaseUnit: string | null;
  usageUnit: string | null;
  coverageAmount: number | null;
  coverageUnit: string | null;
  applicationRate: number | null;
  applicationRateUnit: string | null;
  applicationRateArea: number | null;
  applicationRateAreaUnit: string | null;
};

export type LawnSize = {
  sqft: number;
  source: "lawn measurements" | "serviceable area" | "property size";
};

export type CoverageEstimate = {
  lawnSqft: number;
  lawnSource: LawnSize["source"];
  neededUsage: number | null;
  usageUnit: string | null;
  neededPurchase: number | null;
  purchaseUnit: string | null;
  treatedSqft: number | null;
  remainingSqft: number | null;
  reorder: boolean;
  reorderReason: string | null;
};

const COVERED_CATEGORIES = new Set(["fertilizer", "seed", "chemical", "chemicals"]);

export function isCoverageCategory(category: string | null | undefined): boolean {
  const key = (category ?? "").trim().toLowerCase();
  return COVERED_CATEGORIES.has(key) || key.includes("fertilizer") || key.includes("seed") || key.includes("chemical");
}

function positive(value: unknown): number | null {
  const amount = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isFinite(amount) && amount > 0 ? amount : null;
}

function unitText(value: unknown, max = 40): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) return null;
  return trimmed;
}

export function readCoverageFields(input: Record<string, unknown>, existing?: Partial<CoverageFields>): CoverageFields {
  const purchaseSize = Object.prototype.hasOwnProperty.call(input, "purchaseSize")
    ? positive(input.purchaseSize)
    : existing?.purchaseSize ?? null;
  const purchaseUnit = Object.prototype.hasOwnProperty.call(input, "purchaseUnit")
    ? unitText(input.purchaseUnit)
    : existing?.purchaseUnit ?? null;
  const usageUnit = Object.prototype.hasOwnProperty.call(input, "usageUnit")
    ? unitText(input.usageUnit)
    : existing?.usageUnit ?? null;
  const coverageAmount = Object.prototype.hasOwnProperty.call(input, "coverageAmount")
    ? positive(input.coverageAmount)
    : existing?.coverageAmount ?? null;
  const coverageUnit = Object.prototype.hasOwnProperty.call(input, "coverageUnit")
    ? unitText(input.coverageUnit) ?? (coverageAmount ? "sqft" : null)
    : existing?.coverageUnit ?? null;
  const applicationRate = Object.prototype.hasOwnProperty.call(input, "applicationRate")
    ? positive(input.applicationRate)
    : existing?.applicationRate ?? null;
  const applicationRateUnit = Object.prototype.hasOwnProperty.call(input, "applicationRateUnit")
    ? unitText(input.applicationRateUnit)
    : existing?.applicationRateUnit ?? null;
  const applicationRateArea = Object.prototype.hasOwnProperty.call(input, "applicationRateArea")
    ? positive(input.applicationRateArea)
    : existing?.applicationRateArea ?? (applicationRate ? 1000 : null);
  const applicationRateAreaUnit = Object.prototype.hasOwnProperty.call(input, "applicationRateAreaUnit")
    ? unitText(input.applicationRateAreaUnit) ?? (applicationRate ? "sqft" : null)
    : existing?.applicationRateAreaUnit ?? null;
  return {
    purchaseSize,
    purchaseUnit,
    usageUnit,
    coverageAmount,
    coverageUnit,
    applicationRate,
    applicationRateUnit,
    applicationRateArea,
    applicationRateAreaUnit,
  };
}

export function presentCoverage(row: Partial<CoverageFields> & { unit?: string | null }): CoverageFields & { usageUnit: string | null } {
  return {
    purchaseSize: row.purchaseSize ?? null,
    purchaseUnit: row.purchaseUnit ?? null,
    usageUnit: row.usageUnit ?? row.unit ?? null,
    coverageAmount: row.coverageAmount ?? null,
    coverageUnit: row.coverageUnit ?? null,
    applicationRate: row.applicationRate ?? null,
    applicationRateUnit: row.applicationRateUnit ?? null,
    applicationRateArea: row.applicationRateArea ?? null,
    applicationRateAreaUnit: row.applicationRateAreaUnit ?? null,
  };
}

function polygonArea(raw: unknown): { label: string; sqft: number; enabled: boolean } | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const sqft = Number(row.areaSqft ?? row.area_sqft ?? 0);
  if (!Number.isFinite(sqft) || sqft <= 0) return null;
  const label = typeof row.label === "string" ? row.label : typeof row.zoneType === "string" ? row.zoneType : "";
  return { label, sqft, enabled: row.enabled !== false };
}

/** Lawn size from quoting measurements first, then serviceable area, then property size. */
export function lawnSizeFromProperty(property: {
  measurementPolygons?: unknown;
  serviceableAreaSqft?: number | null;
  size?: number | null;
  sizeUnit?: string | null;
}): LawnSize | null {
  const polygons = Array.isArray(property.measurementPolygons) ? property.measurementPolygons : [];
  const lawn = polygons.map(polygonArea).filter((row): row is NonNullable<typeof row> => !!row && row.enabled && /lawn/i.test(row.label));
  if (lawn.length > 0) {
    return { sqft: roundStock(lawn.reduce((sum, row) => sum + row.sqft, 0)), source: "lawn measurements" };
  }
  const measured = polygons.map(polygonArea).filter((row): row is NonNullable<typeof row> => !!row && row.enabled);
  if (measured.length > 0) {
    return { sqft: roundStock(measured.reduce((sum, row) => sum + row.sqft, 0)), source: "lawn measurements" };
  }
  if (property.serviceableAreaSqft != null && property.serviceableAreaSqft > 0) {
    return { sqft: roundStock(property.serviceableAreaSqft), source: "serviceable area" };
  }
  if (property.size != null && property.size > 0) {
    const area = areaInSquareFeet(property.size, property.sizeUnit || "sqft");
    if (area.ok) return { sqft: area.sqft, source: "property size" };
  }
  return null;
}

function toUsage(amount: number, fromUnit: string, usageUnit: string): { ok: true; amount: number } | { ok: false; message: string } {
  if (fromUnit.trim().toLowerCase() === usageUnit.trim().toLowerCase()) return { ok: true, amount: roundStock(amount) };
  const converted = convertStockAmount(amount, fromUnit, usageUnit);
  if (!converted.ok) return converted;
  return { ok: true, amount: converted.amount };
}

function purchaseInUsage(fields: CoverageFields): { ok: true; amount: number; unit: string } | { ok: false; message: string } | null {
  if (!(fields.purchaseSize && fields.purchaseSize > 0) || !fields.purchaseUnit) return null;
  const usage = fields.usageUnit || fields.purchaseUnit;
  const converted = toUsage(fields.purchaseSize, fields.purchaseUnit, usage);
  if (!converted.ok) return converted;
  return { ok: true, amount: converted.amount, unit: usage };
}

function ratePerSqft(fields: CoverageFields): { ok: true; amount: number; unit: string } | { ok: false; message: string } | null {
  if (!(fields.applicationRate && fields.applicationRate > 0) || !fields.applicationRateUnit) return null;
  const areaAmount = fields.applicationRateArea && fields.applicationRateArea > 0 ? fields.applicationRateArea : 1000;
  const area = areaInSquareFeet(areaAmount, fields.applicationRateAreaUnit || "sqft");
  if (!area.ok) return area;
  return { ok: true, amount: fields.applicationRate / area.sqft, unit: fields.applicationRateUnit };
}

function coverageSqft(fields: CoverageFields): number | null {
  if (!(fields.coverageAmount && fields.coverageAmount > 0)) return null;
  const area = areaInSquareFeet(fields.coverageAmount, fields.coverageUnit || "sqft");
  return area.ok ? area.sqft : null;
}

export function estimateCoverage(input: {
  lawn: LawnSize;
  fields: CoverageFields;
  onHand: number;
  stockUnit: string | null;
  reorderPoint?: number | null;
  usedAmount?: number | null;
  usedUnit?: string | null;
}): { ok: true; estimate: CoverageEstimate } | { ok: false; message: string } {
  const usageUnit = input.fields.usageUnit || input.stockUnit || input.fields.purchaseUnit;
  const rate = ratePerSqft(input.fields);
  if (rate && !rate.ok) return rate;
  const coverage = coverageSqft(input.fields);
  const purchase = purchaseInUsage(input.fields);
  if (purchase && !purchase.ok) return purchase;

  let neededUsage: number | null = null;
  let neededPurchase: number | null = null;
  if (rate && rate.ok) {
    if (usageUnit) {
      const converted = toUsage(rate.amount * input.lawn.sqft, rate.unit, usageUnit);
      if (!converted.ok) return converted;
      neededUsage = converted.amount;
    } else {
      neededUsage = roundStock(rate.amount * input.lawn.sqft);
    }
    if (purchase && purchase.ok && neededUsage != null) neededPurchase = roundStock(neededUsage / purchase.amount);
    else if (coverage) neededPurchase = roundStock(input.lawn.sqft / coverage);
  } else if (coverage) {
    neededPurchase = roundStock(input.lawn.sqft / coverage);
    if (purchase && purchase.ok) neededUsage = roundStock(neededPurchase * purchase.amount);
  }

  let treatedSqft: number | null = null;
  if (input.usedAmount != null && input.usedAmount > 0) {
    if (rate && rate.ok && input.usedUnit) {
      const used = usageUnit ? toUsage(input.usedAmount, input.usedUnit, rate.unit) : { ok: true as const, amount: input.usedAmount };
      if (!used.ok) return used;
      treatedSqft = roundStock(used.amount / rate.amount);
    } else if (coverage) {
      treatedSqft = roundStock(input.usedAmount * coverage);
    }
  }

  let remainingSqft: number | null = null;
  const stockUnit = input.stockUnit || usageUnit;
  if (input.onHand > 0 && stockUnit) {
    if (rate && rate.ok) {
      const stock = toUsage(input.onHand, stockUnit, rate.unit);
      if (stock.ok) remainingSqft = roundStock(stock.amount / rate.amount);
    } else if (coverage && purchase && purchase.ok) {
      const stock = toUsage(input.onHand, stockUnit, purchase.unit);
      if (stock.ok) remainingSqft = roundStock((stock.amount / purchase.amount) * coverage);
    } else if (coverage && (!parseStockUnit(stockUnit) || stockUnit === "each")) {
      remainingSqft = roundStock(input.onHand * coverage);
    }
  } else if (input.onHand > 0 && coverage) {
    remainingSqft = roundStock(input.onHand * coverage);
  }

  const belowPoint = input.reorderPoint != null && input.onHand <= input.reorderPoint;
  const shortForLawn = remainingSqft != null && remainingSqft + 1e-6 < input.lawn.sqft;
  const reorder = belowPoint || shortForLawn;
  const reorderReason = shortForLawn
    ? `On-hand stock covers ${remainingSqft} sq ft, less than this lawn.`
    : belowPoint
      ? "On-hand quantity is at or below the reorder point."
      : null;

  return {
    ok: true,
    estimate: {
      lawnSqft: input.lawn.sqft,
      lawnSource: input.lawn.source,
      neededUsage,
      usageUnit: usageUnit ?? (rate && rate.ok ? rate.unit : null),
      neededPurchase,
      purchaseUnit: input.fields.purchaseUnit,
      treatedSqft,
      remainingSqft,
      reorder,
      reorderReason,
    },
  };
}

const COUNT_UNITS = new Set(["each", "ea", "count", "counts"]);
const PACK_UNITS = new Set(["pack", "packs", "pk"]);

/** Pipe sold by the foot, and parts counted as each or count, are valid inventory units. */
export function isCountUnit(raw: string | null | undefined): boolean {
  return COUNT_UNITS.has((raw ?? "").trim().toLowerCase());
}

/** Parts bought in packs, such as a 5-pack of fittings sold individually. */
export function isPackUnit(raw: string | null | undefined): boolean {
  return PACK_UNITS.has((raw ?? "").trim().toLowerCase());
}

export function isLengthUnit(raw: string | null | undefined): boolean {
  return parseLengthUnit(raw) != null;
}

export function isInventoryMeasureUnit(raw: string | null | undefined): boolean {
  if (!raw?.trim()) return false;
  return !!parseStockUnit(raw) || isLengthUnit(raw) || isCountUnit(raw) || isPackUnit(raw);
}

export function unitsCompatible(fromUnit: string, toUnit: string): boolean {
  if (fromUnit.trim().toLowerCase() === toUnit.trim().toLowerCase()) return true;
  const from = parseStockUnit(fromUnit);
  const to = parseStockUnit(toUnit);
  if (from && to) return from.family === to.family;
  const fromLength = parseLengthUnit(fromUnit);
  const toLength = parseLengthUnit(toUnit);
  if (fromLength && toLength) return true;
  if (isCountUnit(fromUnit) && isCountUnit(toUnit)) return true;
  if (isPackUnit(fromUnit) && (isPackUnit(toUnit) || isCountUnit(toUnit))) return true;
  if (isPackUnit(toUnit) && isCountUnit(fromUnit)) return true;
  return false;
}

export function coverageFieldError(fields: CoverageFields): string | null {
  if (fields.purchaseUnit && !isInventoryMeasureUnit(fields.purchaseUnit)) {
    return "Purchase unit must be a volume, weight, length, count, or pack, such as gal, lb, ft, each, count, or pack.";
  }
  if (fields.usageUnit && !isInventoryMeasureUnit(fields.usageUnit)) {
    return "Usage unit must be wt oz, fl oz, lb, gal, L, ft, each, count, or pack.";
  }
  if (fields.purchaseUnit && fields.usageUnit && !unitsCompatible(fields.purchaseUnit, fields.usageUnit)
    && (parseStockUnit(fields.purchaseUnit) || parseStockUnit(fields.usageUnit) || isLengthUnit(fields.purchaseUnit) || isLengthUnit(fields.usageUnit) || isCountUnit(fields.purchaseUnit) || isCountUnit(fields.usageUnit) || isPackUnit(fields.purchaseUnit) || isPackUnit(fields.usageUnit))) {
    return "Pounds and weight ounces cannot be converted to gallons or fluid ounces.";
  }
  if (fields.coverageUnit && !parseAreaUnit(fields.coverageUnit)) return "Coverage unit must be an area, such as sq ft.";
  if (fields.applicationRateUnit && !parseStockUnit(fields.applicationRateUnit)) {
    return "Application rate unit must be wt oz, fl oz, lb, gal, or L.";
  }
  if (fields.applicationRateAreaUnit && !parseAreaUnit(fields.applicationRateAreaUnit)) {
    return "Application rate area must be an area, such as sq ft.";
  }
  if (fields.applicationRateUnit && fields.usageUnit && parseStockUnit(fields.usageUnit) && !unitsCompatible(fields.applicationRateUnit, fields.usageUnit)) {
    return "Pounds and weight ounces cannot be converted to gallons or fluid ounces.";
  }
  return null;
}
