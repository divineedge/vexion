/**
 * Measurement-based service pricing resolver — frontend copy.
 */

export type PricingBasis = "area" | "linear" | "both";
export type TierCalculationMode = "flat" | "per_unit_above_base";
export type PriceRounding = "none" | "nearest_1" | "nearest_5" | "nearest_10";

export interface PricingTier {
  minSqft: number;
  /** null = open-ended "above minSqft" tier. The last tier is always open-ended. */
  maxSqft: number | null;
  /** Flat price, or the base that covers up to this tier's minimum. */
  price: number;
  /** flat = one price for the range. per_unit_above_base = base plus a rate past the minimum. */
  calculationMode?: TierCalculationMode;
  /** Dollars charged for each unit above the tier minimum. */
  unitRate?: number;
  /** Per-sqft rate for older open-ended tiers; takes precedence over price when calculationMode is absent. */
  perSqftRate?: number;
  /** Per-linear-foot rate used when the tier prices both area and perimeter. */
  perLinearFtRate?: number;
  /** Which captured metric this tier evaluates. Absent tiers stay area-based. */
  basis?: PricingBasis;
  /** Estimated job duration in minutes for this sqft range (optional, overrides service-level estimatedDuration) */
  estimatedMinutes?: number;
  /** Applied to this tier's calculated amount. */
  priceRounding?: PriceRounding;
}

/** One zone measurement a matrix service can price. */
export interface MatrixSection {
  zoneTypeId?: string | null;
  label?: string;
  basis?: PricingBasis;
  /** When true, an area zone's saved perimeter is priced. Linear-only zones always use length. */
  includePerimeter?: boolean;
  /** Dollars per measured unit when this section has no tiers. */
  unitRate?: number;
  /** Dollars per linear foot when an area section also includes perimeter. */
  perimeterRate?: number;
  tiers?: PricingTier[];
}

export interface PricingMatrixDocument {
  priceRounding?: PriceRounding;
  sections?: MatrixSection[];
  tiers?: PricingTier[];
}

export interface ZoneTypeRef {
  id: string;
  name: string;
  mode?: "area" | "linear" | "both";
}

export interface MeasurementComponent {
  label: string;
  zoneTypeId: string | null;
  basis: PricingBasis;
  areaSqft: number;
  lengthFt: number;
  quantity: number;
  unit: "sqft" | "linear_ft" | "both";
  amount: number;
  includePerimeter: boolean;
}

export interface ServicePriceBreakdown {
  components: MeasurementComponent[];
  subtotal: number;
  total: number;
  rounding: PriceRounding;
  measured: boolean;
}

const ROUNDING = new Set<PriceRounding>(["none", "nearest_1", "nearest_5", "nearest_10"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function readPriceRounding(value: unknown): PriceRounding {
  if (isRecord(value) && ROUNDING.has(value.priceRounding as PriceRounding)) {
    return value.priceRounding as PriceRounding;
  }
  const tiers = readPricingTiers(value);
  return tiers.find(tier => tier.priceRounding && ROUNDING.has(tier.priceRounding))?.priceRounding ?? "none";
}

export function readPricingTiers(value: unknown): PricingTier[] {
  if (Array.isArray(value)) return value as PricingTier[];
  if (isRecord(value) && Array.isArray(value.sections)) {
    const rounding = ROUNDING.has(value.priceRounding as PriceRounding) ? value.priceRounding as PriceRounding : undefined;
    return (value.sections as MatrixSection[]).flatMap(section =>
      (section.tiers ?? []).map(tier => ({
        ...tier,
        basis: tier.basis ?? section.basis,
        priceRounding: tier.priceRounding ?? rounding,
      })),
    );
  }
  if (isRecord(value) && Array.isArray(value.tiers)) {
    const doc = value as { tiers: PricingTier[]; priceRounding?: PriceRounding };
    return doc.tiers.map(tier => ({ ...tier, priceRounding: tier.priceRounding ?? doc.priceRounding }));
  }
  return [];
}

export function readPricingSections(value: unknown, linkedZoneTypeId?: string | null): MatrixSection[] {
  if (isRecord(value) && Array.isArray(value.sections) && value.sections.length > 0) {
    return (value.sections as MatrixSection[]).map(section => normalizeSection(section, linkedZoneTypeId));
  }
  const tiers = readPricingTiers(value);
  if (tiers.length === 0) return [];
  const basis = tiers.find(tier => tier.basis)?.basis ?? "area";
  return [{
    zoneTypeId: linkedZoneTypeId ?? null,
    basis,
    includePerimeter: basis === "both" || basis === "linear",
    tiers,
  }];
}

export function usesMatrixSections(value: unknown): boolean {
  return isRecord(value) && Array.isArray(value.sections) && value.sections.length > 0;
}

export function linkedZoneTypeIdsFromService(service: MeasuredService | null | undefined): string[] {
  const fromList = Array.isArray(service?.linkedZoneTypeIds)
    ? service!.linkedZoneTypeIds!.filter((id): id is string => typeof id === "string" && id.length > 0)
    : [];
  if (fromList.length > 0) return [...new Set(fromList)];
  const fromSections = readPricingSections(service?.pricingMatrix, service?.linkedZoneTypeId)
    .map(section => section.zoneTypeId)
    .filter((id): id is string => typeof id === "string" && id.length > 0);
  if (fromSections.length > 0) return [...new Set(fromSections)];
  return service?.linkedZoneTypeId ? [service.linkedZoneTypeId] : [];
}

function normalizeSection(section: MatrixSection, linkedZoneTypeId?: string | null): MatrixSection {
  const basis: PricingBasis = section.basis === "linear" || section.basis === "both" ? section.basis : "area";
  return {
    zoneTypeId: section.zoneTypeId || linkedZoneTypeId || null,
    label: section.label,
    basis,
    includePerimeter: section.includePerimeter === true || basis === "linear" || basis === "both",
    unitRate: section.unitRate,
    perimeterRate: section.perimeterRate,
    tiers: Array.isArray(section.tiers) ? section.tiers : [],
  };
}

export function roundMatrixPrice(amount: number, rounding: PriceRounding | null | undefined): number {
  if (!Number.isFinite(amount)) return 0;
  let rounded = amount;
  if (rounding === "nearest_1") rounded = Math.round(amount);
  else if (rounding === "nearest_5") rounded = Math.round(amount / 5) * 5;
  else if (rounding === "nearest_10") rounded = Math.round(amount / 10) * 10;
  return Math.round((rounded + Number.EPSILON) * 100) / 100;
}

function matchPricingTier(sorted: PricingTier[], quantity: number): PricingTier | null {
  let matched: PricingTier | null = null;
  for (const tier of sorted) {
    if (quantity >= tier.minSqft && (tier.maxSqft === null || quantity <= tier.maxSqft)) matched = tier;
  }
  if (matched) return matched;
  const last = sorted[sorted.length - 1];
  if (last && quantity >= last.minSqft) return last;
  return null;
}

function tierAmount(tier: PricingTier, basis: PricingBasis, quantity: number, area: number, length: number, linearRate: number): number {
  const extraLinear = basis === "both" ? (tier.perLinearFtRate ?? linearRate) * length : 0;
  if (tier.calculationMode === "per_unit_above_base") {
    const rate = tier.unitRate ?? tier.perSqftRate ?? 0;
    const above = Math.max(0, quantity - tier.minSqft) * rate;
    return roundMatrixPrice(tier.price + above + extraLinear, tier.priceRounding);
  }
  if (tier.calculationMode === "flat") return roundMatrixPrice(tier.price + extraLinear, tier.priceRounding);
  if (basis === "both") {
    const areaCharge = tier.perSqftRate != null && tier.perSqftRate > 0 ? tier.perSqftRate * area : tier.price;
    return roundMatrixPrice(areaCharge + extraLinear, tier.priceRounding);
  }
  if (basis === "linear") {
    if (tier.perLinearFtRate != null && tier.perLinearFtRate > 0) return roundMatrixPrice(tier.perLinearFtRate * length, tier.priceRounding);
    if (tier.maxSqft === null && tier.perSqftRate != null && tier.perSqftRate > 0) return roundMatrixPrice(tier.perSqftRate * length, tier.priceRounding);
    return roundMatrixPrice(tier.price, tier.priceRounding);
  }
  if (tier.maxSqft === null && tier.perSqftRate != null && tier.perSqftRate > 0) return roundMatrixPrice(tier.perSqftRate * area, tier.priceRounding);
  return roundMatrixPrice(tier.price, tier.priceRounding);
}

function tierAmountUnrounded(tier: PricingTier, basis: PricingBasis, quantity: number, area: number, length: number, linearRate: number): number {
  return tierAmount({ ...tier, priceRounding: "none" }, basis, quantity, area, length, linearRate);
}

/**
 * Resolve the price for a service given its pricing config and property measurements.
 *
 * - pricingMode 'flat' → returns basePrice unchanged.
 * - pricingMode 'per_sqft' → returns basePrice × areaSqft.
 * - pricingMode 'per_linear_ft' → returns basePrice × lengthFt.
 * - pricingMode 'area_and_linear' → basePrice × area plus linearRate × perimeter.
 * - pricingMode 'matrix' → finds the matching tier.
 *   basis 'linear' matches perimeter feet. basis 'both' adds the linear rate
 *   to the area charge. Absent basis stays area-based.
 * - No matching tier → falls back to basePrice.
 */
export function resolveServicePrice(
  pricingMode: string,
  basePrice: number,
  pricingMatrix: PricingTier[] | PricingMatrixDocument | { tiers?: PricingTier[]; priceRounding?: PriceRounding } | null | undefined,
  areaSqft: number | null | undefined,
  lengthFt: number | null | undefined = 0,
  linearRate: number | null | undefined = 0,
): number {
  const area = areaSqft ?? 0;
  const length = lengthFt ?? 0;
  if (pricingMode === "per_sqft") return basePrice * area;
  if (pricingMode === "per_linear_ft") return basePrice * length;
  if (pricingMode === "area_and_linear") return basePrice * area + (linearRate ?? 0) * length;
  if (usesMatrixSections(pricingMatrix)) {
    const sections = readPricingSections(pricingMatrix);
    if (sections.length === 1) {
      return priceSectionAmount(sections[0], area, length, linearRate ?? 0, "none");
    }
  }
  const tiers = readPricingTiers(pricingMatrix);
  if (pricingMode !== "matrix" || tiers.length === 0) return basePrice;
  const basis: PricingBasis = tiers.find((tier) => tier.basis)?.basis ?? "area";
  const quantity = basis === "linear" ? length : area;
  const sorted = [...tiers].sort((a, b) => a.minSqft - b.minSqft);
  const matched = matchPricingTier(sorted, quantity);
  if (!matched) return basePrice;
  return tierAmount(matched, basis, quantity, area, length, linearRate ?? 0);
}

export interface MeasurementChargeLine {
  description: string;
  qty: number;
  unitPrice: number;
  total: number;
  pricingComponents?: MeasurementComponent[];
}

/** Line items a quote or estimate can show for one measured service. */
export function measurementChargeLines(
  name: string,
  pricingMode: string,
  basePrice: number,
  linearRate: number,
  pricingMatrix: PricingTier[] | PricingMatrixDocument | null | undefined,
  areaSqft: number,
  lengthFt: number,
): MeasurementChargeLine[] {
  if (pricingMode === "area_and_linear") {
    const lines: MeasurementChargeLine[] = [];
    if (areaSqft > 0) {
      lines.push({
        description: `${name} (${Math.round(areaSqft).toLocaleString()} sq ft)`,
        qty: areaSqft,
        unitPrice: basePrice,
        total: basePrice * areaSqft,
      });
    }
    if (lengthFt > 0) {
      lines.push({
        description: `${name} (${Math.round(lengthFt).toLocaleString()} linear ft)`,
        qty: lengthFt,
        unitPrice: linearRate,
        total: linearRate * lengthFt,
      });
    }
    return lines;
  }
  const total = resolveServicePrice(pricingMode, basePrice, pricingMatrix, areaSqft, lengthFt, linearRate);
  const basis = readPricingTiers(pricingMatrix).find((tier) => tier.basis)?.basis;
  const metric = pricingMode === "per_linear_ft" || basis === "linear"
    ? `${Math.round(lengthFt).toLocaleString()} linear ft`
    : pricingMode === "per_sqft" || basis === "area" || !basis
      ? `${Math.round(areaSqft).toLocaleString()} sq ft`
      : `${Math.round(areaSqft).toLocaleString()} sq ft + ${Math.round(lengthFt).toLocaleString()} linear ft`;
  const qty = pricingMode === "per_sqft" ? areaSqft : pricingMode === "per_linear_ft" ? lengthFt : 1;
  const unitPrice = qty > 0 && pricingMode !== "matrix" && pricingMode !== "flat" ? basePrice : total;
  return [{
    description: pricingMode === "flat" ? name : `${name} (${metric})`,
    qty: qty > 0 ? qty : 1,
    unitPrice,
    total,
  }];
}

/** Customer-facing job or quote line: one price, with internal component measurements attached. */
export function customerChargeLine(name: string, breakdown: ServicePriceBreakdown): MeasurementChargeLine {
  return {
    description: name,
    qty: 1,
    unitPrice: breakdown.total,
    total: breakdown.total,
    pricingComponents: breakdown.components,
  };
}

/**
 * Resolve the estimated duration (minutes) for a service given its pricing config and area.
 * Falls back to the service-level estimatedDuration when tiers don't specify one.
 */
export function resolveServiceDuration(
  pricingMode: string,
  estimatedDuration: number | null | undefined,
  pricingMatrix: PricingTier[] | PricingMatrixDocument | null | undefined,
  areaSqft: number | null | undefined,
): number | null {
  const durationTiers = readPricingTiers(pricingMatrix);
  if (pricingMode === 'matrix' && durationTiers.length > 0) {
    const area = areaSqft ?? 0;
    const sorted = [...durationTiers].sort((a, b) => a.minSqft - b.minSqft);
    for (const tier of sorted) {
      if (area >= tier.minSqft && (tier.maxSqft === null || area <= tier.maxSqft)) {
        if (tier.estimatedMinutes != null && tier.estimatedMinutes > 0) {
          return tier.estimatedMinutes;
        }
      }
    }
  }
  return estimatedDuration ?? null;
}

export interface MeasuredProperty {
  measurementPolygons?: unknown;
  serviceableAreaSqft?: number | null;
  perimeterLinearFeet?: number | null;
  zoneTypes?: ZoneTypeRef[];
}

export interface MeasuredService {
  pricingMode?: string | null;
  basePrice?: number | null;
  linearRate?: number | null;
  pricingMatrix?: unknown;
  linkedZoneTypeId?: string | null;
  linkedZoneTypeIds?: string[] | null;
}

interface ZoneMeasure {
  areaSqft: number;
  lengthFt: number;
  found: boolean;
}

function polygonZoneId(
  polygon: { zoneTypeId?: string; label?: string },
  zoneTypes: ZoneTypeRef[] | undefined,
): string | undefined {
  if (polygon.zoneTypeId) return polygon.zoneTypeId;
  if (!polygon.label || !zoneTypes) return undefined;
  return zoneTypes.find(zone => zone.name === polygon.label)?.id;
}

function collectZoneMeasure(
  property: MeasuredProperty | null | undefined,
  zoneTypeId: string | null,
  includePerimeter: boolean,
  basis: PricingBasis,
): ZoneMeasure {
  const polygons = Array.isArray(property?.measurementPolygons) ? property.measurementPolygons : [];
  const zoneTypes = property?.zoneTypes;
  let area = 0;
  let length = 0;
  let foundArea = false;
  let foundLength = false;
  for (const raw of polygons) {
    if (!raw || typeof raw !== "object") continue;
    const zone = raw as {
      enabled?: boolean;
      zoneTypeId?: string;
      label?: string;
      mode?: string;
      areaSqft?: number;
      lengthFt?: number;
      area_sqft?: number;
      perimeter_linear_feet?: number;
    };
    if (zone.enabled === false) continue;
    const id = polygonZoneId(zone, zoneTypes);
    if (zoneTypeId && id !== zoneTypeId && zone.zoneTypeId !== zoneTypeId) continue;
    const mode = zone.mode ?? "area";
    const areaValue = Number(zone.area_sqft ?? zone.areaSqft ?? 0);
    const lengthValue = Number(zone.perimeter_linear_feet ?? zone.lengthFt ?? 0);
    if (mode !== "linear" && Number.isFinite(areaValue) && areaValue > 0) {
      area += areaValue;
      foundArea = true;
    }
    const takeLength = mode !== "area" || includePerimeter || basis === "linear" || basis === "both";
    if (takeLength && Number.isFinite(lengthValue) && lengthValue > 0) {
      length += lengthValue;
      foundLength = true;
    }
  }
  if (!zoneTypeId && basis !== "linear" && !foundArea && typeof property?.serviceableAreaSqft === "number") {
    area = property.serviceableAreaSqft;
    foundArea = area > 0;
  }
  if (!zoneTypeId && (basis === "linear" || includePerimeter) && !foundLength && typeof property?.perimeterLinearFeet === "number") {
    length = property.perimeterLinearFeet;
    foundLength = length > 0;
  }
  if (!zoneTypeId && basis === "both") {
    if (!foundArea && typeof property?.serviceableAreaSqft === "number") {
      area = property.serviceableAreaSqft;
      foundArea = area > 0;
    }
    if (!foundLength && typeof property?.perimeterLinearFeet === "number") {
      length = property.perimeterLinearFeet;
      foundLength = length > 0;
    }
  }
  return { areaSqft: area, lengthFt: length, found: foundArea || foundLength };
}

function priceSectionAmount(
  section: MatrixSection,
  area: number,
  length: number,
  linearRate: number,
  rounding: PriceRounding | "defer",
): number {
  const basis: PricingBasis = section.basis === "linear" || section.basis === "both" ? section.basis : "area";
  const quantity = basis === "linear" ? length : area;
  const applyRound = (amount: number, tierRounding?: PriceRounding) =>
    rounding === "defer" ? roundMatrixPrice(amount, "none") : roundMatrixPrice(amount, tierRounding ?? rounding);
  const tiers = section.tiers ?? [];
  if (tiers.length > 0) {
    const sorted = [...tiers].sort((a, b) => a.minSqft - b.minSqft);
    const matched = matchPricingTier(sorted, quantity);
    if (!matched) return 0;
    const raw = rounding === "defer"
      ? tierAmountUnrounded(matched, basis, quantity, area, length, linearRate)
      : tierAmount(matched, basis, quantity, area, length, linearRate);
    let amount = raw;
    if (basis === "area" && section.includePerimeter) {
      amount += (section.perimeterRate ?? section.unitRate ?? linearRate) * length;
    }
    return rounding === "defer" ? roundMatrixPrice(amount, "none") : applyRound(amount, matched.priceRounding);
  }
  let amount = 0;
  if (basis === "linear") amount = (section.unitRate ?? 0) * length;
  else if (basis === "both") amount = (section.unitRate ?? 0) * area + (section.perimeterRate ?? linearRate) * length;
  else {
    amount = (section.unitRate ?? 0) * area;
    if (section.includePerimeter) amount += (section.perimeterRate ?? linearRate) * length;
  }
  return applyRound(amount);
}

function componentUnit(basis: PricingBasis, includePerimeter: boolean): MeasurementComponent["unit"] {
  if (basis === "both" || (basis === "area" && includePerimeter)) return "both";
  if (basis === "linear") return "linear_ft";
  return "sqft";
}

/** Area and perimeter used to price one service on one property. */
export function propertyServiceMeasurements(property: MeasuredProperty | null | undefined, service: MeasuredService | null | undefined): { areaSqft: number; lengthFt: number } {
  const sections = readPricingSections(service?.pricingMatrix, service?.linkedZoneTypeId);
  if (usesMatrixSections(service?.pricingMatrix) && sections.length > 0) {
    let area = 0;
    let length = 0;
    for (const section of sections) {
      const measured = collectZoneMeasure(property, section.zoneTypeId ?? null, section.includePerimeter === true, section.basis ?? "area");
      area += measured.areaSqft;
      length += measured.lengthFt;
    }
    return { areaSqft: area, lengthFt: length };
  }
  const polygons = Array.isArray(property?.measurementPolygons) ? property.measurementPolygons : [];
  const tiers = readPricingTiers(service?.pricingMatrix);
  const basis = tiers.find(tier => tier.basis)?.basis
    ?? (service?.pricingMode === "per_linear_ft" ? "linear" : "area");
  const linked = service?.linkedZoneTypeId || null;
  let area = 0;
  let length = 0;
  let foundArea = false;
  let foundLength = false;
  for (const raw of polygons) {
    if (!raw || typeof raw !== "object") continue;
    const zone = raw as { enabled?: boolean; zoneTypeId?: string; label?: string; mode?: string; areaSqft?: number; lengthFt?: number; area_sqft?: number; perimeter_linear_feet?: number };
    if (zone.enabled === false) continue;
    const id = polygonZoneId(zone, property?.zoneTypes);
    if (linked && id !== linked && zone.zoneTypeId !== linked) continue;
    const mode = zone.mode ?? "area";
    const areaValue = Number(zone.area_sqft ?? zone.areaSqft ?? 0);
    const lengthValue = Number(zone.perimeter_linear_feet ?? zone.lengthFt ?? 0);
    if (mode !== "linear" && Number.isFinite(areaValue) && areaValue > 0) {
      area += areaValue;
      foundArea = true;
    }
    if (mode !== "area" && Number.isFinite(lengthValue) && lengthValue > 0) {
      length += lengthValue;
      foundLength = true;
    }
  }
  if (!linked && basis !== "linear" && !foundArea && typeof property?.serviceableAreaSqft === "number") area = property.serviceableAreaSqft;
  if (!linked && basis === "linear" && !foundLength && typeof property?.perimeterLinearFeet === "number") length = property.perimeterLinearFeet;
  if (!linked && basis === "both") {
    if (!foundArea && typeof property?.serviceableAreaSqft === "number") area = property.serviceableAreaSqft;
    if (!foundLength && typeof property?.perimeterLinearFeet === "number") length = property.perimeterLinearFeet;
  }
  return { areaSqft: area, lengthFt: length };
}

export function servicePriceBreakdown(service: MeasuredService, property: MeasuredProperty | null | undefined): ServicePriceBreakdown {
  const rounding = readPriceRounding(service.pricingMatrix);
  const mode = service.pricingMode ?? "flat";
  if (mode !== "matrix" || !usesMatrixSections(service.pricingMatrix)) {
    const measured = propertyServiceMeasurements(property, service);
    const total = resolveServicePrice(mode, service.basePrice ?? 0, readPricingTiers(service.pricingMatrix), measured.areaSqft, measured.lengthFt, service.linearRate ?? 0);
    const basis = readPricingTiers(service.pricingMatrix).find(tier => tier.basis)?.basis
      ?? (mode === "per_linear_ft" ? "linear" : "area");
    return {
      components: [{
        label: "Measurement",
        zoneTypeId: service.linkedZoneTypeId ?? null,
        basis,
        areaSqft: measured.areaSqft,
        lengthFt: measured.lengthFt,
        quantity: basis === "linear" ? measured.lengthFt : measured.areaSqft,
        unit: basis === "linear" ? "linear_ft" : basis === "both" ? "both" : "sqft",
        amount: total,
        includePerimeter: basis === "both" || basis === "linear",
      }],
      subtotal: total,
      total,
      rounding,
      measured: measured.areaSqft > 0 || measured.lengthFt > 0,
    };
  }

  const sections = readPricingSections(service.pricingMatrix, service.linkedZoneTypeId);
  const components: MeasurementComponent[] = [];
  let measured = false;
  for (const section of sections) {
    const zone = collectZoneMeasure(property, section.zoneTypeId ?? null, section.includePerimeter === true, section.basis ?? "area");
    if (zone.found) measured = true;
    const amount = priceSectionAmount(section, zone.areaSqft, zone.lengthFt, service.linearRate ?? 0, "defer");
    const basis = section.basis ?? "area";
    components.push({
      label: section.label || (basis === "linear" ? "Linear footage" : "Area"),
      zoneTypeId: section.zoneTypeId ?? null,
      basis,
      areaSqft: zone.areaSqft,
      lengthFt: zone.lengthFt,
      quantity: basis === "linear" ? zone.lengthFt : zone.areaSqft,
      unit: componentUnit(basis, section.includePerimeter === true),
      amount,
      includePerimeter: section.includePerimeter === true,
    });
  }
  const subtotal = components.reduce((sum, component) => sum + component.amount, 0);
  const total = roundMatrixPrice(subtotal, rounding);
  return { components, subtotal, total, rounding, measured };
}

export function servicePriceForProperty(service: MeasuredService, property: MeasuredProperty | null | undefined): number {
  if ((service.pricingMode ?? "flat") === "matrix" && usesMatrixSections(service.pricingMatrix)) {
    return servicePriceBreakdown(service, property).total;
  }
  const { areaSqft, lengthFt } = propertyServiceMeasurements(property, service);
  return resolveServicePrice(service.pricingMode ?? "flat", service.basePrice ?? 0, readPricingTiers(service.pricingMatrix), areaSqft, lengthFt, service.linearRate ?? 0);
}

/** Catalog base until a property measurement can select a matrix tier. */
export function catalogPriceForProperty(service: MeasuredService, property: MeasuredProperty | null | undefined): number {
  const base = service.basePrice ?? 0;
  if (!property) return base;
  if ((service.pricingMode ?? "flat") === "matrix" && usesMatrixSections(service.pricingMatrix)) {
    const breakdown = servicePriceBreakdown(service, property);
    if (!breakdown.measured) return base;
    return breakdown.total;
  }
  const measured = propertyServiceMeasurements(property, service);
  if ((service.pricingMode ?? "flat") === "matrix" && measured.areaSqft <= 0 && measured.lengthFt <= 0) return base;
  return servicePriceForProperty(service, property);
}

/** Sentence shown when a service line is priced from the same matrix as an estimate or job. */
export function matrixPricingNote(service: MeasuredService, property: MeasuredProperty | null | undefined): string | null {
  if (service.pricingMode !== "matrix") return null;
  const price = catalogPriceForProperty(service, property);
  const money = `$${price.toFixed(2)}`;
  if (!property) return `Matrix pricing. Choose a property and this line uses that property's measurement, the same as an estimate or job. Catalog base is ${money} until then.`;
  if (usesMatrixSections(service.pricingMatrix)) {
    const breakdown = servicePriceBreakdown(service, property);
    if (!breakdown.measured) return `Matrix pricing. This property has no measurement yet, so the catalog base price ${money} is used.`;
    const parts = breakdown.components
      .filter(component => component.quantity > 0 || component.lengthFt > 0 || component.areaSqft > 0)
      .map(component => {
        if (component.basis === "linear") return `${Math.round(component.lengthFt).toLocaleString()} linear ft`;
        if (component.includePerimeter) return `${Math.round(component.areaSqft).toLocaleString()} sq ft + ${Math.round(component.lengthFt).toLocaleString()} linear ft`;
        return `${Math.round(component.areaSqft).toLocaleString()} sq ft`;
      });
    return `Matrix pricing · ${parts.join(" · ")} · ${money}`;
  }
  const measured = propertyServiceMeasurements(property, service);
  if (measured.areaSqft <= 0 && measured.lengthFt <= 0) return `Matrix pricing. This property has no measurement yet, so the catalog base price ${money} is used.`;
  const tiers = readPricingTiers(service.pricingMatrix);
  const basis: PricingBasis = tiers.find(tier => tier.basis)?.basis ?? "area";
  const quantity = basis === "linear" ? measured.lengthFt : measured.areaSqft;
  const unit = basis === "linear" ? "linear ft" : "sq ft";
  const sorted = [...tiers].sort((a, b) => a.minSqft - b.minSqft);
  const matched = matchPricingTier(sorted, quantity);
  if (!matched) return `Matrix pricing. No tier matches ${Math.round(quantity).toLocaleString()} ${unit}. Catalog base ${money} is used.`;
  const max = matched.maxSqft == null ? "above" : Math.round(matched.maxSqft).toLocaleString();
  return `Matrix pricing · ${Math.round(matched.minSqft).toLocaleString()}–${max} ${unit} · ${money}`;
}
