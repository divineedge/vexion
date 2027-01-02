import { withSoftwareCapacity,assertSoftwareCapacity } from "../lib/experienceCore";
import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { db, propertiesTable, customersTable, propertyOwnershipHistoryTable, propertyServiceLogsTable, activityLogTable, jobsTable, estimatesTable, tenantsTable, usersTable, quotesTable, customerPlansTable, jobRequestsTable, websiteIntakeSubmissionsTable, servicesTable, visitsTable, invoicesTable, blueprintsTable } from "@workspace/db";
import { eq, and, sql, desc, isNull, isNotNull, or } from "drizzle-orm";
import { completedServiceLogDrafts } from "../lib/propertyTransfer";
import { propertyReuseDecision } from "../lib/propertyArchive";
import { addressMatchesProperty, matchingImportedPropertyId, uniqueListedServiceProperties } from "../lib/listedProperties";
import { propertyDirectorySearch } from "../lib/directoryCrossSearch";
import { findPropertyAddressMatch, propertyExistsBody } from "../lib/propertyMatch";
import { getTenantId, getUserId } from "../lib/tenantHelper";
import { isAdminRole } from "../lib/roles";
import { isMissingColumnError } from "../lib/settingsFallback";
import { attachSettingsTags, reconcileCustomerTags } from "../lib/customerTags";
import { loadTagLibrary } from "../lib/customerTagAttach";
import { resolveStaffSession } from "./auth";
import {
  importUpload,
  handleExportRequest,
  handleImportPreview,
  handleImportCommit,
  requireString,
  optionalString,
  optionalNumber,
  registerImportExportConfig,
  type ImportExportEntityConfig,
} from "../lib/importExport";

const router: IRouter = Router();

async function requireVerifiedStaff(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (req.headers["x-portal-token"]) {
    res.status(403).json({ error: "This endpoint is not available to portal users" });
    return;
  }
  const session = await resolveStaffSession(req);
  if (!session) {
    res.status(401).json({ error: "Valid staff session required" });
    return;
  }
  const [user] = await db.select({ id: usersTable.id }).from(usersTable).where(and(
    eq(usersTable.id, session.userId),
    eq(usersTable.tenantId, session.tenantId),
    eq(usersTable.isActive, true),
  )).limit(1);
  if (!user) {
    res.status(401).json({ error: "Staff account is inactive or not found" });
    return;
  }
  res.locals["staffTenantId"] = session.tenantId;
  next();
}

// ---------------------------------------------------------------------------
// Bulk import / export
// ---------------------------------------------------------------------------

const propertiesImportExportConfig: ImportExportEntityConfig = {
  entityKey: "properties",
  fields: [
    { key: "customerEmail", header: "Customer Email", required: true, hint: "Looked up against existing customers" },
    { key: "address", header: "Address", hint: "Physical address, or use the selected customer-address fallback" },
    { key: "nickname", header: "Nickname", hint: "Optional short name. The street address is still required." },
    { key: "city", header: "City" },
    { key: "state", header: "State" },
    { key: "zip", header: "Zip" },
    { key: "type", header: "Type" },
    { key: "size", header: "Size" },
    { key: "sizeUnit", header: "Size Unit", hint: "sqft or acres" },
    { key: "notes", header: "Notes" },
  ],
  exportColumns: [
    { key: "id", header: "ID" },
    { key: "customerName", header: "Customer Name" },
    { key: "customerEmail", header: "Customer Email" },
    { key: "address", header: "Address" },
    { key: "nickname", header: "Nickname" },
    { key: "city", header: "City" },
    { key: "state", header: "State" },
    { key: "zip", header: "Zip" },
    { key: "type", header: "Type" },
    { key: "size", header: "Size" },
    { key: "sizeUnit", header: "Size Unit" },
    { key: "notes", header: "Notes" },
    { key: "createdAt", header: "Created At" },
  ],
  buildExportRows: async (tenantId, query) => {
    let where = eq(propertiesTable.tenantId, tenantId) as ReturnType<typeof eq>;
    if (query.customerId) where = and(where, eq(propertiesTable.customerId, parseInt(query.customerId, 10))) as typeof where;
    if (query.q) where = and(where, propertyDirectorySearch(query.q, tenantId)) as typeof where;

    const rows = await db
      .select({ property: propertiesTable, customerName: customersTable.name, customerEmail: customersTable.email })
      .from(propertiesTable)
      .leftJoin(customersTable, and(
        eq(propertiesTable.customerId, customersTable.id),
        eq(customersTable.tenantId, tenantId),
      ))
      .where(where)
      .orderBy(propertiesTable.createdAt);

    return rows.map((r) => ({
      id: r.property.id,
      customerName: r.customerName ?? "",
      customerEmail: r.customerEmail ?? "",
      address: r.property.address,
      nickname: r.property.nickname ?? "",
      city: r.property.city ?? "",
      state: r.property.state ?? "",
      zip: r.property.zip ?? "",
      type: r.property.type ?? "",
      size: r.property.size ?? "",
      sizeUnit: r.property.sizeUnit ?? "",
      notes: r.property.notes ?? "",
      createdAt: r.property.createdAt.toISOString(),
    }));
  },
  parseRow: async (tenantId, raw) => {
    const errors: string[] = [];
    const customerEmail = requireString(raw.customerEmail, "Customer Email", errors);
    let address = optionalString(raw.address);
    if (errors.length > 0 || !customerEmail) return { ok: false, errors };

    const [customer] = await db
      .select({ id: customersTable.id, billingAddress:customersTable.billingAddress, billingCity:customersTable.billingCity,
        billingState:customersTable.billingState,billingZip:customersTable.billingZip,physicalAddress:customersTable.physicalAddress,
        physicalCity:customersTable.physicalCity,physicalState:customersTable.physicalState,physicalZip:customersTable.physicalZip })
      .from(customersTable)
      .where(and(eq(customersTable.tenantId, tenantId), sql`lower(${customersTable.email}) = lower(${customerEmail})`))
      .limit(1);
    if (!customer) return { ok: false, errors: [`No customer found with email "${customerEmail}"`] };
    let fromCustomer = false;
    if (!address && customer.physicalAddress) {address=customer.physicalAddress;fromCustomer=true;}
    if (!address && raw.__propertyAddressSource==="mailing_if_missing") {
      const [existingProperty]=await db.select({id:propertiesTable.id}).from(propertiesTable).where(and(eq(propertiesTable.tenantId,tenantId),eq(propertiesTable.customerId,customer.id))).limit(1);
      if (existingProperty) return {ok:false,errors:["Customer already has a property; supply its physical address instead of creating one from mailing details"]};
      address=customer.billingAddress??undefined;fromCustomer=true;
    }
    if (!address || /\bP\.?\s*O\.?\s*(?:BOX|B)\b/i.test(address)) return {ok:false,errors:["A physical service address is required. Mailing fallback must be selected explicitly and cannot use a PO box"]};

    const size = optionalNumber(raw.size, "Size", errors);
    if (errors.length > 0) return { ok: false, errors };

    return {
      ok: true,
      values: {
        customerId: customer.id,
        address,
        city: optionalString(raw.city) ?? (fromCustomer ? customer.physicalAddress ? customer.physicalCity : customer.billingCity : null),
        state: optionalString(raw.state) ?? (fromCustomer ? customer.physicalAddress ? customer.physicalState : customer.billingState : null),
        zip: optionalString(raw.zip) ?? (fromCustomer ? customer.physicalAddress ? customer.physicalZip : customer.billingZip : null),
        type: optionalString(raw.type) ?? null,
        nickname: optionalString(raw.nickname) ?? null,
        size: size ?? null,
        sizeUnit: optionalString(raw.sizeUnit) ?? "sqft",
        notes: optionalString(raw.notes) ?? null,
      },
    };
  },
  findExisting: async (tenantId, values) => {
    const customerId = values.customerId as number;
    const address = values.address as string;
    if (!customerId || !address) return null;
    const rows = await db.select({
      id: propertiesTable.id,
      customerId: propertiesTable.customerId,
      address: propertiesTable.address,
      city: propertiesTable.city,
      state: propertiesTable.state,
      zip: propertiesTable.zip,
      isArchived: propertiesTable.isArchived,
      archivedAt: propertiesTable.archivedAt,
    }).from(propertiesTable).where(and(
      eq(propertiesTable.tenantId, tenantId),
      eq(propertiesTable.customerId, customerId),
    ));
    return matchingImportedPropertyId(rows, {
      address,
      city: (values.city as string | null) ?? null,
      state: (values.state as string | null) ?? null,
      zip: (values.zip as string | null) ?? null,
    });
  },
  insert: async (tenantId, values) => {
    const match = await findPropertyAddressMatch(tenantId, {
      address: values.address as string,
      city: (values.city as string | null) ?? null,
      state: (values.state as string | null) ?? null,
      zip: (values.zip as string | null) ?? null,
    });
    if (match) {
      throw new Error(match.isArchived
        ? "This address matches an archived property. Restore that record instead of importing a new one."
        : "This address is already a property for another customer. Transfer it instead of importing a second one.");
    }
    const [row] = await withSoftwareCapacity(tenantId, "properties", async tx => tx.insert(propertiesTable).values({
      tenantId,
      ...values,
      isArchived: false,
    } as typeof propertiesTable.$inferInsert).returning({ id: propertiesTable.id }));
    return row.id;
  },
  update: async (tenantId, id, values) => {
    const next = { ...(values as Record<string, unknown>) };
    for (const key of ["city", "state", "zip"] as const) {
      if (next[key] == null || next[key] === "") delete next[key];
    }
    await db.update(propertiesTable).set(next as Partial<typeof propertiesTable.$inferInsert>)
      .where(and(eq(propertiesTable.id, id), eq(propertiesTable.tenantId, tenantId)));
  },
  getById: async (tenantId, id) => {
    const [row] = await db.select().from(propertiesTable).where(and(eq(propertiesTable.id, id), eq(propertiesTable.tenantId, tenantId))).limit(1);
    if (!row) return null;
    const { id: _id, tenantId: _t, createdAt: _c, ...rest } = row;
    return rest;
  },
  deleteById: async (tenantId, id) => {
    await db.delete(propertiesTable).where(and(eq(propertiesTable.id, id), eq(propertiesTable.tenantId, tenantId)));
  },
  getDependents: async (tenantId, id) => {
    const [jobRow] = await db.select({ count: sql<number>`count(*)` }).from(jobsTable).where(and(eq(jobsTable.tenantId, tenantId), eq(jobsTable.propertyId, id)));
    const [estRow] = await db.select({ count: sql<number>`count(*)` }).from(estimatesTable).where(and(eq(estimatesTable.tenantId, tenantId), eq(estimatesTable.propertyId, id)));
    const jobCount = Number(jobRow?.count ?? 0);
    const estCount = Number(estRow?.count ?? 0);
    const parts: string[] = [];
    if (jobCount > 0) parts.push(`${jobCount} job${jobCount === 1 ? "" : "s"}`);
    if (estCount > 0) parts.push(`${estCount} estimate${estCount === 1 ? "" : "s"}`);
    return parts.length > 0 ? `still has ${parts.join(", ")} — delete those first, then undo this import again` : null;
  },
};
registerImportExportConfig(propertiesImportExportConfig);

router.get("/properties/export", async (req, res): Promise<void> => {
  await handleExportRequest(req, res, getTenantId(req), propertiesImportExportConfig);
});

router.post("/properties/import/preview", importUpload.single("file"), async (req, res): Promise<void> => {
  await handleImportPreview(req, res, getTenantId(req), propertiesImportExportConfig);
});

router.post("/properties/import/commit", importUpload.single("file"), async (req, res): Promise<void> => {
  await handleImportCommit(req, res, getTenantId(req), propertiesImportExportConfig);
});

// ---------------------------------------------------------------------------
// Geocoding helper
// ---------------------------------------------------------------------------

interface GeocodeResult {
  lat: number;
  lng: number;
}

export async function geocodeAddress(address: string, city?: string | null, state?: string | null, zip?: string | null): Promise<GeocodeResult | null> {
  const fullAddress = [address, city, state, zip].filter(Boolean).join(", ");

  const googleMapsApiKey = process.env.VITE_GOOGLE_MAPS_API_KEY;
  if (googleMapsApiKey) {
    try {
      const googleUrl = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(fullAddress)}&key=${encodeURIComponent(googleMapsApiKey)}`;
      const response = await fetch(googleUrl);
      const payload = await response.json() as {
        status?: string;
        results?: Array<{ geometry?: { location?: { lat?: number; lng?: number } } }>;
      };
      const location = payload.results?.[0]?.geometry?.location;
      if (
        payload.status === "OK"
        && typeof location?.lat === "number"
        && typeof location.lng === "number"
      ) {
        return { lat: location.lat, lng: location.lng };
      }
    } catch {
      // Fall through to Nominatim so geocoding still works if Google is unavailable.
    }
  }

  try {
    const nominatimUrl = `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(fullAddress)}`;
    const response = await fetch(nominatimUrl, {
      headers: { "User-Agent": "DivineEdgeOS/1.0" },
    });
    const results = await response.json() as Array<{ lat: string; lon: string }>;
    if (!results || results.length === 0) return null;

    const result = results[0];
    const lat = parseFloat(result.lat);
    const lng = parseFloat(result.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    return { lat, lng };
  } catch {
    return null;
  }
}

type AddressSuggestion = {
  address: string;
  city: string | null;
  state: string | null;
  zip: string | null;
  lat: number;
  lng: number;
  label: string;
  distanceMiles: number | null;
  source: "business" | "google" | "photon" | "nominatim";
};

const businessCenterCache = new Map<number, { address: string; center: GeocodeResult | null; expiresAt: number }>();
const BUSINESS_CENTER_CACHE_MS = 5 * 60 * 1000;

function distanceMiles(a: GeocodeResult, b: GeocodeResult): number {
  const radians = Math.PI / 180;
  const dLat = (b.lat - a.lat) * radians;
  const dLng = (b.lng - a.lng) * radians;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * radians) * Math.cos(b.lat * radians) * Math.sin(dLng / 2) ** 2;
  return 3958.8 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

async function getBusinessCenter(tenantId: number): Promise<GeocodeResult | null> {
  const [tenant] = await db.select({
    businessAddress: tenantsTable.businessAddress,
    businessCity: tenantsTable.businessCity,
    businessState: tenantsTable.businessState,
    businessZip: tenantsTable.businessZip,
    businessLat: tenantsTable.businessLat,
    businessLng: tenantsTable.businessLng,
  })
    .from(tenantsTable).where(eq(tenantsTable.id, tenantId)).limit(1);
  const address = [
    tenant?.businessAddress,
    tenant?.businessCity,
    tenant?.businessState,
    tenant?.businessZip,
  ].filter(Boolean).join(", ").trim();
  if (!address) return null;
  if (tenant?.businessLat != null && tenant.businessLng != null) {
    const center = { lat: tenant.businessLat, lng: tenant.businessLng };
    businessCenterCache.set(tenantId, { address, center, expiresAt: Date.now() + BUSINESS_CENTER_CACHE_MS });
    return center;
  }
  const cached = businessCenterCache.get(tenantId);
  if (cached && cached.address === address && cached.expiresAt > Date.now()) return cached.center;
  const center = await geocodeAddress(address);
  businessCenterCache.set(tenantId, { address, center, expiresAt: Date.now() + BUSINESS_CENTER_CACHE_MS });
  return center;
}

function photonSuggestion(feature: { properties?: Record<string, unknown>; geometry?: { coordinates?: unknown[] } }): AddressSuggestion | null {
  const coords = feature.geometry?.coordinates;
  const p = feature.properties ?? {};
  const lng = Number(coords?.[0]);
  const lat = Number(coords?.[1]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || String(p.countrycode ?? "").toLowerCase() !== "us") return null;
  const street = [p.housenumber, p.street].filter((part): part is string => typeof part === "string" && Boolean(part)).join(" ");
  const address = street || (typeof p.name === "string" ? p.name : "");
  if (!address) return null;
  const city = typeof (p.city ?? p.locality ?? p.district) === "string" ? String(p.city ?? p.locality ?? p.district) : null;
  const state = typeof p.state === "string" ? p.state : null;
  const zip = typeof p.postcode === "string" ? p.postcode : null;
  const label = [address, city, state, zip].filter(Boolean).join(", ");
  return { address, city, state, zip, lat, lng, label, distanceMiles: null, source: "photon" };
}

function nominatimSuggestion(result: {
  lat?: string;
  lon?: string;
  display_name?: string;
  address?: Record<string, string>;
}): AddressSuggestion | null {
  const lat = Number(result.lat);
  const lng = Number(result.lon);
  const p = result.address ?? {};
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || (p.country_code && p.country_code.toLowerCase() !== "us")) return null;
  const road = p.road ?? p.pedestrian ?? p.residential ?? "";
  const address = [p.house_number, road].filter(Boolean).join(" ") || p.building || p.amenity || "";
  if (!address) return null;
  const city = p.city ?? p.town ?? p.village ?? p.hamlet ?? p.municipality ?? null;
  const state = p.state ?? null;
  const zip = p.postcode ?? null;
  return {
    address,
    city,
    state,
    zip,
    lat,
    lng,
    label: result.display_name ?? [address, city, state, zip].filter(Boolean).join(", "),
    distanceMiles: null,
    source: "nominatim",
  };
}

// Auth is applied to this router by the API server's authenticated route mount.
router.get("/address-suggestions", requireVerifiedStaff, async (req, res): Promise<void> => {
  const tenantId = res.locals["staffTenantId"] as number;
  const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
  if (q.length < 2) {
    res.status(400).json({ error: "q must be at least 2 characters" });
    return;
  }

  const center = await getBusinessCenter(tenantId);
  const googleKey = process.env.VITE_GOOGLE_MAPS_API_KEY;
  const suggestions: AddressSuggestion[] = [];
  const businessAddress = businessCenterCache.get(tenantId)?.address;
  if (center && businessAddress && businessAddress.toLowerCase().includes(q.toLowerCase())) {
    const parts = businessAddress.split(",").map(part => part.trim());
    const stateZip = parts[2] ?? "";
    suggestions.push({
      address: parts[0] || businessAddress,
      city: parts[1] ?? null,
      state: stateZip.split(/\s+/)[0] || null,
      zip: stateZip.match(/\b\d{5}(?:-\d{4})?\b/)?.[0] ?? null,
      lat: center.lat,
      lng: center.lng,
      label: businessAddress,
      distanceMiles: 0,
      source: "business",
    });
  }

  let hasUsableGoogleResults = false;
  if (googleKey) {
    try {
      // Google's legacy autocomplete API caps location-radius bias at 50 km.
      // The old 200-mile strict-bound request was invalid/overly restrictive and
      // caused valid local predictions to disappear. Bias locally here, then
      // enforce the product's 200-mile service-area rule after coordinates resolve.
      const locationBias = center
        ? `&location=${center.lat},${center.lng}&radius=50000`
        : "";
      const url = `https://maps.googleapis.com/maps/api/place/autocomplete/json?input=${encodeURIComponent(q)}&components=country:us&types=address${locationBias}&key=${encodeURIComponent(googleKey)}`;
      const payload = await (await fetch(url)).json() as {
        status?: string;
        predictions?: Array<{ description?: string; place_id?: string }>;
      };
      if (payload.status === "OK") {
        for (const prediction of (payload.predictions ?? []).slice(0, 8)) {
          if (!prediction.description || !prediction.place_id) continue;
          const detailsUrl = `https://maps.googleapis.com/maps/api/place/details/json?place_id=${encodeURIComponent(prediction.place_id)}&fields=address_component,formatted_address,geometry&key=${encodeURIComponent(googleKey)}`;
          const detailsPayload = await (await fetch(detailsUrl)).json() as {
            status?: string;
            result?: {
              formatted_address?: string;
              address_components?: Array<{ long_name: string; short_name: string; types: string[] }>;
              geometry?: { location?: { lat?: number; lng?: number } };
            };
          };
          const result = detailsPayload.result;
          const lat = result?.geometry?.location?.lat;
          const lng = result?.geometry?.location?.lng;
          if (detailsPayload.status !== "OK" || !result || typeof lat !== "number" || typeof lng !== "number") continue;
          const comps = result.address_components ?? [];
          const get = (type: string) => comps.find(component => component.types.includes(type))?.long_name ?? "";
          const getShort = (type: string) => comps.find(component => component.types.includes(type))?.short_name ?? "";
          const street = [get("street_number"), get("route")].filter(Boolean).join(" ");
          if (!street) continue;
          suggestions.push({
            address: street,
            city: get("locality") || get("postal_town") || get("sublocality_level_1") || null,
            state: getShort("administrative_area_level_1") || null,
            zip: get("postal_code") || null,
            lat,
            lng,
            label: result.formatted_address ?? prediction.description,
            distanceMiles: null,
            source: "google",
          });
        }
        hasUsableGoogleResults = suggestions.some(item => item.source === "google");
      }
    } catch {
      // Photon below remains available if Google autocomplete is unavailable.
    }
  }

  if (!hasUsableGoogleResults) try {
    const photonBias = center ? `&lat=${center.lat}&lon=${center.lng}` : "";
    const photonUrl = `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=20&lang=en${photonBias}`;
    const payload = await (await fetch(photonUrl, { headers: { "User-Agent": "DivineEdgeOS/1.0" } })).json() as { features?: Array<{ properties?: Record<string, unknown>; geometry?: { coordinates?: unknown[] } }> };
    suggestions.push(...(payload.features ?? []).map(photonSuggestion).filter((item): item is AddressSuggestion => item !== null));
  } catch {
    // Return usable Google results rather than silently discarding them.
  }

  if (!hasUsableGoogleResults) try {
    const viewbox = center
      ? (() => {
          const latDelta = 200 / 69;
          const lngDelta = 200 / (69 * Math.max(0.2, Math.cos(center.lat * Math.PI / 180)));
          return `&viewbox=${center.lng - lngDelta},${center.lat + latDelta},${center.lng + lngDelta},${center.lat - latDelta}&bounded=1`;
        })()
      : "";
    const nominatimUrl = `https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&countrycodes=us&limit=10&q=${encodeURIComponent(q)}${viewbox}`;
    const payload = await (await fetch(nominatimUrl, {
      headers: { "User-Agent": "DivineEdgeOS/1.0", "Accept-Language": "en" },
    })).json() as Array<{ lat?: string; lon?: string; display_name?: string; address?: Record<string, string> }>;
    suggestions.push(...payload.map(nominatimSuggestion).filter((item): item is AddressSuggestion => item !== null));
  } catch {
    // Existing providers may still have usable results.
  }

  const unique = new Map<string, AddressSuggestion>();
  for (const suggestion of suggestions) {
    const distance = center ? distanceMiles(center, suggestion) : null;
    if (distance !== null && distance > 200) continue;
    const normalized = { ...suggestion, distanceMiles: distance };
    unique.set(`${normalized.address}|${normalized.city ?? ""}|${normalized.state ?? ""}|${normalized.zip ?? ""}`.toLowerCase(), normalized);
  }
  const items = [...unique.values()]
    .sort((a, b) => {
      const sourcePriority = { business: 0, google: 1, photon: 2, nominatim: 3 };
      const sourceDifference = sourcePriority[a.source] - sourcePriority[b.source];
      if (sourceDifference !== 0) return sourceDifference;
      return (a.distanceMiles ?? Number.MAX_SAFE_INTEGER) - (b.distanceMiles ?? Number.MAX_SAFE_INTEGER);
    })
    .slice(0, 10);
  res.json({ items, radiusApplied: center !== null, center });
});

function isAutomaticSuggestedBoundary(zone: unknown): boolean {
  if (!zone || typeof zone !== "object") return false;
  const candidate = zone as { id?: unknown; label?: unknown };
  return candidate.id === "boundary" || candidate.label === "Suggested Boundary";
}

function withoutAutomaticSuggestedBoundary(zones: unknown): unknown[] {
  return Array.isArray(zones) ? zones.filter((zone) => !isAutomaticSuggestedBoundary(zone)) : [];
}

function formatProperty(p: typeof propertiesTable.$inferSelect, customerName?: string | null, tagLibrary?: string[]) {
  const storedTags = p.tags ?? [];
  return {
    ...p,
    measurementPolygons: withoutAutomaticSuggestedBoundary(p.measurementPolygons),
    serviceableAreaSqft: p.serviceableAreaSqft ?? null,
    perimeterLinearFeet: p.perimeterLinearFeet ?? null,
    customerName: customerName ?? null,
    tags: tagLibrary ? attachSettingsTags(storedTags, tagLibrary) : storedTags,
    isArchived: p.isArchived || p.archivedAt != null,
    archivedAt: p.archivedAt?.toISOString() ?? null,
    createdAt: p.createdAt.toISOString(),
  };
}

async function tagsForStorage(tenantId: number, incoming: unknown, preserved: string[] = []): Promise<string[]> {
  const libraryNames = await loadTagLibrary(tenantId);
  const reconciled = reconcileCustomerTags({
    incoming: incoming === undefined || incoming === null ? [] : incoming,
    libraryNames,
    preserved,
  });
  if (!reconciled.ok) {
    const error = new Error(reconciled.error) as Error & { status: number };
    error.status = 400;
    throw error;
  }
  return reconciled.tags;
}

// GET /properties/check — find existing properties matching an address (duplicate detection)
router.get("/properties/check", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const { address, city, state, zip, match } = req.query as Record<string, string>;

  if (!address || address.trim().length < 4) {
    res.json([]);
    return;
  }

  const rows = await db
    .select({
      property: propertiesTable,
      customerName: customersTable.name,
    })
    .from(propertiesTable)
    .leftJoin(customersTable, and(
      eq(propertiesTable.customerId, customersTable.id),
      eq(customersTable.tenantId, tenantId),
    ))
    .where(eq(propertiesTable.tenantId, tenantId))
    .orderBy(propertiesTable.createdAt);

  const incoming = { address: address.trim(), city: city ?? null, state: state ?? null, zip: zip ?? null };
  const exact = rows.filter(row => addressMatchesProperty(row.property, incoming));
  const needle = address.trim().toLowerCase();
  const loose = match === "exact" ? [] : rows.filter(row =>
    row.property.address.toLowerCase().includes(needle)
    || (row.property.nickname ?? "").toLowerCase().includes(needle));
  const seen = new Set<number>();
  const combined = [...exact, ...loose].filter(row => {
    if (seen.has(row.property.id)) return false;
    seen.add(row.property.id);
    return true;
  });

  res.json(combined.map(r => ({
    ...formatProperty(r.property, r.customerName),
    customerId: r.property.customerId,
    hasMeasurements: (r.property.serviceableAreaSqft ?? 0) > 0
      || (r.property.perimeterLinearFeet ?? 0) > 0
      || (Array.isArray(r.property.measurementPolygons) && r.property.measurementPolygons.length > 0),
  })));
});

router.get("/properties", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const { customerId, q, includeArchived, archivedOnly } = req.query as Record<string, string>;

  const archived = or(eq(propertiesTable.isArchived, true), isNotNull(propertiesTable.archivedAt));
  const active = and(eq(propertiesTable.isArchived, false), isNull(propertiesTable.archivedAt));
  let baseWhere = archivedOnly === "true"
    ? and(eq(propertiesTable.tenantId, tenantId), archived)
    : includeArchived === "true"
      ? eq(propertiesTable.tenantId, tenantId)
      : and(eq(propertiesTable.tenantId, tenantId), active);
  if (customerId) {
    const cid = parseInt(customerId, 10);
    baseWhere = and(baseWhere, eq(propertiesTable.customerId, cid)) as typeof baseWhere;
  }
  if (q) {
    baseWhere = and(baseWhere, propertyDirectorySearch(q, tenantId)) as typeof baseWhere;
  }

  const rows = await db
    .select({
      property: propertiesTable,
      customerName: customersTable.name,
    })
    .from(propertiesTable)
    .leftJoin(customersTable, and(
      eq(propertiesTable.customerId, customersTable.id),
      eq(customersTable.tenantId, tenantId),
    ))
    .where(baseWhere)
    .orderBy(
      desc(sql`(SELECT count(*) FROM jobs usage_jobs WHERE usage_jobs.property_id = ${propertiesTable.id} AND usage_jobs.tenant_id = ${tenantId} AND usage_jobs.archived_at IS NULL)`),
      desc(sql`(SELECT max(usage_jobs.scheduled_at) FROM jobs usage_jobs WHERE usage_jobs.property_id = ${propertiesTable.id} AND usage_jobs.tenant_id = ${tenantId} AND usage_jobs.archived_at IS NULL)`),
      propertiesTable.createdAt,
    );

  const tagLibrary = await loadTagLibrary(tenantId);
  res.json(uniqueListedServiceProperties(rows.map(r => formatProperty(r.property, r.customerName, tagLibrary))));
});

router.post("/properties", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const { customerId, address, city, state, zip, lat, lng, notes, type, size, sizeUnit, nickname } = req.body;
  if (!customerId || !address) {
    res.status(400).json({ error: "customerId and address are required" });
    return;
  }
  const parsedCustomerId = Number(customerId);
  if (!Number.isInteger(parsedCustomerId) || parsedCustomerId <= 0) {
    res.status(400).json({ error: "customerId must be a positive integer" });
    return;
  }
  const [customer] = await db.select({ id: customersTable.id, name: customersTable.name }).from(customersTable)
    .where(and(eq(customersTable.id, parsedCustomerId), eq(customersTable.tenantId, tenantId), isNull(customersTable.archivedAt)))
    .limit(1);
  if (!customer) {
    res.status(404).json({ error: "Active customer not found" });
    return;
  }

  const candidates = await db.select({
    id: propertiesTable.id,
    customerId: propertiesTable.customerId,
    address: propertiesTable.address,
    city: propertiesTable.city,
    state: propertiesTable.state,
    zip: propertiesTable.zip,
    isArchived: propertiesTable.isArchived,
    archivedAt: propertiesTable.archivedAt,
  }).from(propertiesTable).where(eq(propertiesTable.tenantId, tenantId));
  const reuse = propertyReuseDecision(candidates, {
    address,
    city: city ?? null,
    state: state ?? null,
    zip: zip ?? null,
  }, parsedCustomerId);
  if (reuse.action === "transfer" || reuse.action === "restore") {
    const match = await findPropertyAddressMatch(tenantId, { address, city: city ?? null, state: state ?? null, zip: zip ?? null });
    const chosenId = match?.id ?? reuse.propertyId;
    const [hit] = await db.select({ property: propertiesTable, customerName: customersTable.name }).from(propertiesTable)
      .leftJoin(customersTable, and(eq(customersTable.id, propertiesTable.customerId), eq(customersTable.tenantId, tenantId)))
      .where(and(eq(propertiesTable.id, chosenId), eq(propertiesTable.tenantId, tenantId)))
      .limit(1);
    if (!hit) { res.status(404).json({ error: "Not found" }); return; }
    const body = propertyExistsBody({
      id: hit.property.id,
      customerId: hit.property.customerId,
      customerName: hit.customerName ?? null,
      address: hit.property.address,
      city: hit.property.city,
      state: hit.property.state,
      zip: hit.property.zip,
      nickname: hit.property.nickname,
      isArchived: hit.property.isArchived || hit.property.archivedAt != null,
      archivedAt: hit.property.archivedAt,
      hasMeasurements: (hit.property.serviceableAreaSqft ?? 0) > 0 || (hit.property.perimeterLinearFeet ?? 0) > 0 || (Array.isArray(hit.property.measurementPolygons) && hit.property.measurementPolygons.length > 0),
      measurementPolygons: hit.property.measurementPolygons,
      serviceableAreaSqft: hit.property.serviceableAreaSqft,
      perimeterLinearFeet: hit.property.perimeterLinearFeet,
      notes: hit.property.notes,
    }, reuse.action === "restore" ? "restore" : "transfer");
    res.status(409).json(body);
    return;
  }
  if (reuse.action !== "create") {
    const [existing] = await db.select().from(propertiesTable)
      .where(and(eq(propertiesTable.id, reuse.propertyId), eq(propertiesTable.tenantId, tenantId)))
      .limit(1);
    if (!existing) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    res.status(200).json({ ...formatProperty(existing, customer.name), reused: "existing", geocodeStatus: "skipped" });
    return;
  }

  // Auto-geocode when lat/lng not explicitly provided
  const latLngExplicitPost = lat !== undefined && lng !== undefined;
  let resolvedLat: number | null = lat ?? null;
  let resolvedLng: number | null = lng ?? null;
  let geocodeStatus: "ok" | "failed" | "skipped" = "skipped";

  if (latLngExplicitPost) {
    geocodeStatus = "skipped";
  } else {
    const geo = await geocodeAddress(address, city, state, zip);
    if (geo) {
      resolvedLat = geo.lat;
      resolvedLng = geo.lng;
      geocodeStatus = "ok";
    } else {
      geocodeStatus = "failed";
    }
  }

  const [property] = await withSoftwareCapacity(tenantId,"properties",async tx=>tx.insert(propertiesTable).values({
    tenantId,
    customerId: parsedCustomerId,
    address,
    city: city ?? null,
    state: state ?? null,
    zip: zip ?? null,
    lat: resolvedLat,
    lng: resolvedLng,
    notes: notes ?? null,
    nickname: typeof nickname === "string" && nickname.trim() ? nickname.trim().slice(0, 80) : null,
    type: type ?? null,
    size: size != null ? parseFloat(size) : null,
    sizeUnit: sizeUnit ?? null,
  }).returning());

  res.status(201).json({ ...formatProperty(property), geocodeStatus });
});

router.get("/properties/:id", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(rawId, 10);

  const [[row], lastJobRows, lastLogRows, reviewRows] = await Promise.all([
    db
      .select({ property: propertiesTable, customerName: customersTable.name, customerPhone: customersTable.phone, customerEmail: customersTable.email })
      .from(propertiesTable)
      .leftJoin(customersTable, and(
        eq(propertiesTable.customerId, customersTable.id),
        eq(customersTable.tenantId, tenantId),
      ))
      .where(and(eq(propertiesTable.id, id), eq(propertiesTable.tenantId, tenantId))),
    db
      .select({ completedAt: jobsTable.completedAt })
      .from(jobsTable)
      .where(and(eq(jobsTable.propertyId, id), eq(jobsTable.tenantId, tenantId), eq(jobsTable.status, 'completed')))
      .orderBy(desc(jobsTable.completedAt))
      .limit(1),
    db
      .select({ performedAt: propertyServiceLogsTable.performedAt })
      .from(propertyServiceLogsTable)
      .where(and(eq(propertyServiceLogsTable.propertyId, id), eq(propertyServiceLogsTable.tenantId, tenantId)))
      .orderBy(desc(propertyServiceLogsTable.performedAt))
      .limit(1),
    db
      .select({ message: activityLogTable.message, createdAt: activityLogTable.createdAt })
      .from(activityLogTable)
      .where(and(
        eq(activityLogTable.tenantId, tenantId),
        eq(activityLogTable.entityId, id),
        eq(activityLogTable.type, "measurement_size_review"),
      ))
      .orderBy(desc(activityLogTable.createdAt))
      .limit(1),
  ]);

  if (!row) { res.status(404).json({ error: "Not found" }); return; }
  const jobDate = lastJobRows[0]?.completedAt ?? null;
  const logDate = lastLogRows[0]?.performedAt ?? null;
  const lastServicedAt = [jobDate, logDate].filter((value): value is Date => value instanceof Date).sort((a, b) => b.getTime() - a.getTime())[0]?.toISOString() ?? null;
  const latestReview = reviewRows[0];
  const opinion = latestReview ? parseMeasurementSizeOpinion(latestReview.message) : null;
  const tagLibrary = await loadTagLibrary(tenantId);
  res.json({
    ...formatProperty(row.property, row.customerName, tagLibrary),
    lastServicedAt,
    customerPhone: row.customerPhone ?? null,
    customerEmail: row.customerEmail ?? null,
    measurementSizeReview: opinion && latestReview ? {
      opinion,
      message: latestReview.message,
      createdAt: latestReview.createdAt.toISOString(),
    } : null,
  });
});

router.patch("/properties/:id", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(rawId, 10);

  const { address, city, state, zip, lat, lng, notes, type, measurementPolygons, serviceableAreaSqft, size, sizeUnit, tags, archivedAt, isArchived, nickname } = req.body;
  if (nickname !== undefined && nickname !== null && (typeof nickname !== "string" || nickname.trim().length > 80)) {
    res.status(400).json({ error: "Nickname must be 80 characters or fewer" });
    return;
  }
  let nextTags: string[] | undefined;
  if (tags !== undefined) {
    const [existing] = await db.select({ tags: propertiesTable.tags }).from(propertiesTable)
      .where(and(eq(propertiesTable.id, id), eq(propertiesTable.tenantId, tenantId)))
      .limit(1);
    if (!existing) { res.status(404).json({ error: "Not found" }); return; }
    try {
      nextTags = await tagsForStorage(tenantId, tags, existing.tags ?? []);
    } catch (error) {
      if (error instanceof Error && (error as Error & { status?: number }).status === 400) {
        res.status(400).json({ error: error.message });
        return;
      }
      throw error;
    }
  }
  const archiveRequested = archivedAt !== undefined || isArchived !== undefined;

  if (archiveRequested) {
    const userId = getUserId(req);
    if (!(await isAdminRole(tenantId, userId))) {
      res.status(403).json({ error: "Restricted to owner/office/department manager roles" });
      return;
    }
    if (archivedAt !== undefined && archivedAt !== null && (
      typeof archivedAt !== "string"
      || !/^\d{4}-\d{2}-\d{2}T/.test(archivedAt)
      || Number.isNaN(Date.parse(archivedAt))
    )) {
      res.status(400).json({ error: "archivedAt must be an ISO timestamp string or null" });
      return;
    }
    if (isArchived !== undefined && typeof isArchived !== "boolean") {
      res.status(400).json({ error: "isArchived must be true or false" });
      return;
    }
  }
  const nextArchived = isArchived === true || (isArchived !== false && archivedAt != null);
  const archivePatch = !archiveRequested ? {} : nextArchived
    ? { isArchived: true, archivedAt: archivedAt ? new Date(archivedAt) : new Date() }
    : { isArchived: false, archivedAt: null };

  // Auto-geocode when address fields change and lat/lng not explicitly provided
  const addressChanged = address !== undefined || city !== undefined || state !== undefined || zip !== undefined;
  const latLngExplicit = lat !== undefined || lng !== undefined;

  let resolvedLat: number | undefined = lat;
  let resolvedLng: number | undefined = lng;
  let resolvedPolygons: unknown[] | undefined = measurementPolygons;
  let geocodeStatus: "ok" | "failed" | "skipped" | undefined;

  if (latLngExplicit) {
    geocodeStatus = "skipped";
  } else if (addressChanged) {
    // Fetch current property to build full address string
    const [current] = await db.select().from(propertiesTable)
      .where(and(eq(propertiesTable.id, id), eq(propertiesTable.tenantId, tenantId)));
    if (!current) { res.status(404).json({ error: "Not found" }); return; }

    const effectiveAddress = address ?? current.address;
    const effectiveCity = city !== undefined ? city : current.city;
    const effectiveState = state !== undefined ? state : current.state;
    const effectiveZip = zip !== undefined ? zip : current.zip;

    const geo = await geocodeAddress(effectiveAddress, effectiveCity, effectiveState, effectiveZip);
    if (geo) {
      resolvedLat = geo.lat;
      resolvedLng = geo.lng;
      geocodeStatus = "ok";
    } else {
      geocodeStatus = "failed";
    }
  }

  const [updated] = await db.transaction(async tx=>{
    if(archiveRequested && !nextArchived){
      const [existing]=await tx.select({archivedAt:propertiesTable.archivedAt,isArchived:propertiesTable.isArchived}).from(propertiesTable).where(and(eq(propertiesTable.id,id),eq(propertiesTable.tenantId,tenantId))).for("update");
      if(existing?.archivedAt || existing?.isArchived)await assertSoftwareCapacity(tx,tenantId,"properties");
    }
    return tx.update(propertiesTable)
    .set({
      ...(address && { address }),
      ...(city !== undefined && { city }),
      ...(state !== undefined && { state }),
      ...(zip !== undefined && { zip }),
      ...(resolvedLat !== undefined && { lat: resolvedLat }),
      ...(resolvedLng !== undefined && { lng: resolvedLng }),
      // A saved pin is the geofence center too. One write keeps a later reload
      // from putting the pin back on the previous point.
      ...(resolvedLat !== undefined && resolvedLng !== undefined && {
        geofenceLat: resolvedLat,
        geofenceLng: resolvedLng,
      }),
      ...(notes !== undefined && { notes }),
      ...(nickname !== undefined && { nickname: typeof nickname === "string" && nickname.trim() ? nickname.trim() : null }),
      ...(type !== undefined && { type }),
      ...(resolvedPolygons !== undefined && { measurementPolygons: resolvedPolygons }),
      ...(serviceableAreaSqft !== undefined && { serviceableAreaSqft }),
      ...(size !== undefined && { size }),
      ...(sizeUnit !== undefined && { sizeUnit }),
      ...(nextTags !== undefined && { tags: nextTags }),
      ...archivePatch,
    })
    .where(and(eq(propertiesTable.id, id), eq(propertiesTable.tenantId, tenantId)))
    .returning();
  });

  if (!updated) { res.status(404).json({ error: "Not found" }); return; }

  if (addressChanged) {
    try {
      await db.update(customersTable).set({
        billingAddress: updated.address,
        billingCity: updated.city,
        billingState: updated.state,
        billingZip: updated.zip,
      }).where(and(
        eq(customersTable.tenantId, tenantId),
        eq(customersTable.id, updated.customerId),
        eq(customersTable.billingPropertyId, updated.id),
      ));
    } catch (error) {
      let current: unknown = error;
      let missing = false;
      for (let depth = 0; current && depth < 6; depth += 1) {
        if (isMissingColumnError(current)) { missing = true; break; }
        current = typeof current === "object" && "cause" in current ? current.cause : undefined;
      }
      if (!missing) throw error;
    }
  }

  const [row] = await db.select({ customerName: customersTable.name }).from(customersTable)
    .where(and(eq(customersTable.id, updated.customerId), eq(customersTable.tenantId, tenantId)));
  const tagLibrary = await loadTagLibrary(tenantId);
  res.json({ ...formatProperty(updated, row?.customerName, tagLibrary), ...(geocodeStatus ? { geocodeStatus } : {}) });
});

// PATCH /properties/:id/measurements — save measurement polygons
router.patch("/properties/:id/measurements", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(rawId, 10);

  const { measurementPolygons, serviceableAreaSqft, perimeterLinearFeet } = req.body;
  const [updated] = await db.update(propertiesTable)
    .set({
      ...(measurementPolygons !== undefined && { measurementPolygons }),
      ...(serviceableAreaSqft !== undefined && { serviceableAreaSqft }),
      ...(perimeterLinearFeet !== undefined && { perimeterLinearFeet }),
    })
    .where(and(eq(propertiesTable.id, id), eq(propertiesTable.tenantId, tenantId)))
    .returning();

  if (!updated) { res.status(404).json({ error: "Not found" }); return; }
  const [row] = await db.select({ customerName: customersTable.name }).from(customersTable)
    .where(and(eq(customersTable.id, updated.customerId), eq(customersTable.tenantId, tenantId)));
  res.json(formatProperty(updated, row?.customerName));
});

// GET /properties/:id/geocode — geocode address and return lat/lng
router.get("/properties/:id/geocode", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(rawId, 10);

  const [property] = await db.select().from(propertiesTable)
    .where(and(eq(propertiesTable.id, id), eq(propertiesTable.tenantId, tenantId)));
  if (!property) { res.status(404).json({ error: "Not found" }); return; }

  const geo = await geocodeAddress(property.address, property.city, property.state, property.zip);
  if (!geo) {
    res.status(404).json({ error: "Address not found" });
    return;
  }

  res.json({ lat: geo.lat, lng: geo.lng });
});

router.delete("/properties/:id", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(rawId, 10);
  const userId = getUserId(req);
  if (!(await isAdminRole(tenantId, userId))) {
    res.status(403).json({ error: "Restricted to owner/office/department manager roles" });
    return;
  }
  const [[{ jobCount }], [{ estimateCount }]] = await Promise.all([
    db.select({ jobCount: sql<number>`count(*)::int` }).from(jobsTable)
      .where(and(eq(jobsTable.tenantId, tenantId), eq(jobsTable.propertyId, id))),
    db.select({ estimateCount: sql<number>`count(*)::int` }).from(estimatesTable)
      .where(and(eq(estimatesTable.tenantId, tenantId), eq(estimatesTable.propertyId, id))),
  ]);
  if (jobCount > 0 || estimateCount > 0) {
    res.status(409).json({ error: "Cannot permanently delete property because related jobs or estimates still exist." });
    return;
  }
  try {
    await db.delete(propertiesTable).where(and(eq(propertiesTable.id, id), eq(propertiesTable.tenantId, tenantId)));
  } catch (error: unknown) {
    if ((error as { code?: string }).code === "23503") {
      res.status(409).json({ error: "Cannot permanently delete property because related records still exist." });
      return;
    }
    throw error;
  }
  res.sendStatus(204);
});

router.patch("/properties/:id/geofence", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(rawId, 10);
  const { lat, lng, radius } = req.body;

  const [updated] = await db.update(propertiesTable)
    .set({
      geofenceLat: lat,
      geofenceLng: lng,
      ...(typeof lat === "number" && typeof lng === "number" ? { lat, lng } : {}),
      ...(radius && { geofenceRadius: radius }),
    })
    .where(and(eq(propertiesTable.id, id), eq(propertiesTable.tenantId, tenantId)))
    .returning();

  if (!updated) { res.status(404).json({ error: "Not found" }); return; }

  const [row] = await db.select({ customerName: customersTable.name }).from(customersTable)
    .where(and(eq(customersTable.id, updated.customerId), eq(customersTable.tenantId, tenantId)));
  res.json(formatProperty(updated, row?.customerName));
});

// Bring an archived property back onto the customer who still owns it.
// Measurements, notes, jobs, and the property id stay untouched.
async function restoreArchivedProperty(input: {
  tenantId: number;
  userId: number;
  propertyId: number;
  customerId: number;
}) {
  return db.transaction(async (tx) => {
    const [property] = await tx.select().from(propertiesTable)
      .where(and(eq(propertiesTable.id, input.propertyId), eq(propertiesTable.tenantId, input.tenantId)))
      .for("update");
    if (!property) return { ok: false as const, status: 404 as const, error: "Property not found" };
    if (property.customerId !== input.customerId) {
      return { ok: false as const, status: 409 as const, error: "Property is archived under another customer" };
    }
    if (!(property.isArchived || property.archivedAt)) return { ok: true as const, property };
    await assertSoftwareCapacity(tx, input.tenantId, "properties");
    const [updated] = await tx.update(propertiesTable)
      .set({ isArchived: false, archivedAt: null })
      .where(and(eq(propertiesTable.id, input.propertyId), eq(propertiesTable.tenantId, input.tenantId)))
      .returning();
    if (!updated) return { ok: false as const, status: 404 as const, error: "Property not found" };
    await tx.insert(activityLogTable).values({
      tenantId: input.tenantId,
      userId: input.userId,
      type: "property_restored",
      message: `Property "${updated.address}" restored. Measurements, notes, jobs, and service history stayed on this property.`,
      entityId: updated.id,
    });
    return { ok: true as const, property: updated };
  });
}

// Move the property row and every record scoped to it. The same property id is kept.
// Invoices and the previous customer's own messages stay on that customer.
export async function movePropertyToCustomer(input: {
  tenantId: number;
  userId: number;
  propertyId: number;
  newCustomerId: number;
  newCustomerName: string;
  notes?: string | null;
}) {
  return db.transaction(async (tx) => movePropertyWithin(tx, input));
}

export async function movePropertyWithin(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], input: {
  tenantId: number;
  userId: number;
  propertyId: number;
  newCustomerId: number;
  newCustomerName: string;
  notes?: string | null;
}) {
  const { tenantId, userId, propertyId: id, newCustomerId: newCustId, newCustomerName, notes } = input;
    const [property] = await tx.select().from(propertiesTable)
      .where(and(eq(propertiesTable.id, id), eq(propertiesTable.tenantId, tenantId)))
      .for("update");
    if (!property) return { ok: false as const, status: 404 as const, error: "Property not found" };
    if (newCustId === property.customerId) return { ok: false as const, status: 400 as const, error: "Property already belongs to that customer" };
    if (property.isArchived || property.archivedAt) await assertSoftwareCapacity(tx, tenantId, "properties");

    const previousCustomerId = property.customerId;
    const jobsOnProperty = and(eq(jobsTable.tenantId, tenantId), eq(jobsTable.propertyId, id));
    const jobs = await tx.select({
      id: jobsTable.id,
      status: jobsTable.status,
      completedAt: jobsTable.completedAt,
      scheduledAt: jobsTable.scheduledAt,
      serviceId: jobsTable.serviceId,
      serviceName: servicesTable.name,
      title: jobsTable.title,
    }).from(jobsTable)
      .leftJoin(servicesTable, eq(jobsTable.serviceId, servicesTable.id))
      .where(jobsOnProperty);
    const logs = completedServiceLogDrafts(jobs);

    const recordedLogs = logs.length === 0 ? [] : await tx.insert(propertyServiceLogsTable).values(logs.map(log => ({
      tenantId,
      propertyId: id,
      serviceId: log.serviceId,
      serviceName: log.serviceName,
      performedAt: log.performedAt,
      sourceJobId: log.sourceJobId,
    }))).onConflictDoNothing().returning({ id: propertyServiceLogsTable.id });

    const movedJobs = await tx.update(jobsTable)
      .set({ customerId: newCustId })
      .where(and(eq(jobsTable.tenantId, tenantId), eq(jobsTable.propertyId, id)))
      .returning({ id: jobsTable.id });
    const movedEstimates = await tx.update(estimatesTable)
      .set({ customerId: newCustId })
      .where(and(eq(estimatesTable.tenantId, tenantId), eq(estimatesTable.propertyId, id)))
      .returning({ id: estimatesTable.id });
    const movedVisits = await tx.update(visitsTable)
      .set({ customerId: newCustId })
      .where(and(eq(visitsTable.tenantId, tenantId), eq(visitsTable.propertyId, id)))
      .returning({ id: visitsTable.id });
    const movedRequests = await tx.update(jobRequestsTable)
      .set({ customerId: newCustId })
      .where(and(eq(jobRequestsTable.tenantId, tenantId), eq(jobRequestsTable.propertyId, id)))
      .returning({ id: jobRequestsTable.id });
    const movedPlans = await tx.update(customerPlansTable)
      .set({ customerId: newCustId })
      .where(and(eq(customerPlansTable.tenantId, tenantId), eq(customerPlansTable.propertyId, id)))
      .returning({ id: customerPlansTable.id });
    const movedIntake = await tx.update(websiteIntakeSubmissionsTable)
      .set({ customerId: newCustId })
      .where(and(eq(websiteIntakeSubmissionsTable.tenantId, tenantId), eq(websiteIntakeSubmissionsTable.propertyId, id)))
      .returning({ id: websiteIntakeSubmissionsTable.id });
    await tx.update(quotesTable)
      .set({ detachedCustomerId: null })
      .where(and(eq(quotesTable.tenantId, tenantId), eq(quotesTable.propertyId, id), isNotNull(quotesTable.detachedCustomerId)));
    const keptQuotes = await tx.select({ id: quotesTable.id }).from(quotesTable)
      .where(and(eq(quotesTable.tenantId, tenantId), eq(quotesTable.propertyId, id)));
    const keptBlueprints = await tx.select({ id: blueprintsTable.id }).from(blueprintsTable)
      .where(and(eq(blueprintsTable.tenantId, tenantId), eq(blueprintsTable.propertyId, id)));

    // Invoices are the original customer's bills. Leave customerId, jobId, and planId as they are.
    const [invoiceCount] = await tx.select({ invoicesKept: sql<number>`count(*)::int` }).from(invoicesTable)
      .where(and(
        eq(invoicesTable.tenantId, tenantId),
        eq(invoicesTable.customerId, previousCustomerId),
        sql`(
          ${invoicesTable.jobId} in (select id from jobs where tenant_id = ${tenantId} and property_id = ${id})
          or ${invoicesTable.planId} in (select id from customer_plans where tenant_id = ${tenantId} and property_id = ${id})
          or ${invoicesTable.id} in (select invoice_id from jobs where tenant_id = ${tenantId} and property_id = ${id} and invoice_id is not null)
        )`,
      ));

    await tx.insert(propertyOwnershipHistoryTable).values({
      tenantId,
      propertyId: id,
      previousCustomerId,
      newCustomerId: newCustId,
      transferredByUserId: userId,
      notes: notes ?? null,
    });

    const [updated] = await tx.update(propertiesTable)
      .set({ customerId: newCustId, isArchived: false, archivedAt: null })
      .where(and(eq(propertiesTable.id, id), eq(propertiesTable.tenantId, tenantId)))
      .returning();
    if (!updated) throw new Error("Property disappeared during transfer");

    await tx.insert(activityLogTable).values({
      tenantId, userId,
      type: "property_transferred",
      message: `Property "${updated.address}" transferred to ${newCustomerName}. Measurements, notes, jobs, estimates, and blueprints stayed with the property. Invoices and messages stayed with the previous owner.`,
      entityId: id,
    });

    return {
      ok: true as const,
      property: updated,
      summary: {
        serviceLogsRecorded: recordedLogs.length,
        jobsMoved: movedJobs.length,
        estimatesMoved: movedEstimates.length,
        visitsMoved: movedVisits.length,
        jobRequestsMoved: movedRequests.length,
        plansMoved: movedPlans.length,
        intakeMoved: movedIntake.length,
        quotesKept: keptQuotes.length,
        blueprintsKept: keptBlueprints.length,
        invoicesKept: invoiceCount?.invoicesKept ?? 0,
      },
    };
}

// Move the property row and every record scoped to it. The same property id is kept.
// Invoices and the previous customer's own messages stay on that customer.
router.post("/properties/:id/transfer", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  if (!(await isAdminRole(tenantId, userId))) {
    res.status(403).json({ error: "Restricted to owner/office/department manager roles" });
    return;
  }
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(rawId, 10);

  const { newCustomerId, notes } = req.body;
  if (!newCustomerId) { res.status(400).json({ error: "newCustomerId is required" }); return; }

  const newCustId = parseInt(String(newCustomerId), 10);
  if (!Number.isInteger(newCustId)) { res.status(400).json({ error: "newCustomerId is required" }); return; }
  const [newCustomer] = await db.select().from(customersTable).where(and(eq(customersTable.id, newCustId), eq(customersTable.tenantId, tenantId)));
  if (!newCustomer) { res.status(404).json({ error: "New customer not found" }); return; }

  const result = await movePropertyToCustomer({
    tenantId,
    userId,
    propertyId: id,
    newCustomerId: newCustId,
    newCustomerName: newCustomer.name,
    notes: notes ?? null,
  });

  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.json({ ...formatProperty(result.property, newCustomer.name), transfer: result.summary });
});

router.get("/properties/:id/service-logs", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(rawId, 10);
  const rows = await db.select().from(propertyServiceLogsTable)
    .where(and(eq(propertyServiceLogsTable.tenantId, tenantId), eq(propertyServiceLogsTable.propertyId, id)))
    .orderBy(desc(propertyServiceLogsTable.performedAt));
  res.json(rows.map(row => ({
    id: row.id,
    serviceId: row.serviceId,
    serviceName: row.serviceName,
    performedAt: row.performedAt.toISOString(),
  })));
});

// POST /properties/backfill-geocodes — one-time admin endpoint to geocode all properties with null lat/lng
router.post("/properties/backfill-geocodes", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);

  if (!(await isAdminRole(tenantId, userId))) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  // Fetch all properties for this tenant that are missing coordinates
  const properties = await db
    .select()
    .from(propertiesTable)
    .where(and(eq(propertiesTable.tenantId, tenantId), isNull(propertiesTable.lat)));

  let geocoded = 0;
  let skipped = 0;

  for (const property of properties) {
    // Nominatim rate-limit: 1 request/second per policy
    await new Promise((resolve) => setTimeout(resolve, 1100));

    const geo = await geocodeAddress(property.address, property.city, property.state, property.zip);
    if (!geo) {
      skipped++;
      continue;
    }

    await db
      .update(propertiesTable)
      .set({
        lat: geo.lat,
        lng: geo.lng,
      })
      .where(and(eq(propertiesTable.id, property.id), eq(propertiesTable.tenantId, tenantId)));

    geocoded++;
  }

  res.json({ total: properties.length, geocoded, skipped });
});

// Ownership history for a property
router.get("/properties/:id/ownership-history", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(rawId, 10);

  const rows = await db
    .select({
      history: propertyOwnershipHistoryTable,
      prevName: sql<string | null>`prev_cust.name`,
      newName: sql<string | null>`new_cust.name`,
    })
    .from(propertyOwnershipHistoryTable)
    .leftJoin(sql`customers prev_cust`, sql`prev_cust.id = ${propertyOwnershipHistoryTable.previousCustomerId}`)
    .leftJoin(sql`customers new_cust`, sql`new_cust.id = ${propertyOwnershipHistoryTable.newCustomerId}`)
    .where(and(eq(propertyOwnershipHistoryTable.tenantId, tenantId), eq(propertyOwnershipHistoryTable.propertyId, id)))
    .orderBy(desc(propertyOwnershipHistoryTable.transferredAt));

  res.json(rows.map(r => ({
    id: r.history.id,
    previousCustomerId: r.history.previousCustomerId,
    previousCustomerName: r.prevName ?? null,
    newCustomerId: r.history.newCustomerId,
    newCustomerName: r.newName ?? null,
    notes: r.history.notes,
    transferredAt: r.history.transferredAt.toISOString(),
  })));
});

export default router;
