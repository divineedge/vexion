import { db, customersTable, propertiesTable } from "@workspace/db";
import { and, eq } from "drizzle-orm";
import type { HrDb } from "./hrAccess";
import { addressMatchesProperty, isListedProperty } from "./listedProperties";
import { isArchivedProperty } from "./propertyArchive";
import { chooseKeptProperty, hasSatelliteMeasurements } from "./propertyKeep";

export type PropertyAddressMatch = {
  id: number;
  customerId: number;
  customerName: string | null;
  address: string;
  city: string | null;
  state: string | null;
  zip: string | null;
  nickname: string | null;
  isArchived: boolean;
  archivedAt: Date | null;
  hasMeasurements: boolean;
  measurementPolygons: unknown;
  serviceableAreaSqft: number | null;
  perimeterLinearFeet: number | null;
  notes: string | null;
};

export async function findPropertyAddressMatch(
  tenantId: number,
  incoming: { address?: string | null; city?: string | null; state?: string | null; zip?: string | null },
  handle: HrDb = db,
): Promise<PropertyAddressMatch | null> {
  const rows = await handle.select({
    id: propertiesTable.id,
    customerId: propertiesTable.customerId,
    customerName: customersTable.name,
    address: propertiesTable.address,
    city: propertiesTable.city,
    state: propertiesTable.state,
    zip: propertiesTable.zip,
    nickname: propertiesTable.nickname,
    isArchived: propertiesTable.isArchived,
    archivedAt: propertiesTable.archivedAt,
    measurementPolygons: propertiesTable.measurementPolygons,
    serviceableAreaSqft: propertiesTable.serviceableAreaSqft,
    perimeterLinearFeet: propertiesTable.perimeterLinearFeet,
    notes: propertiesTable.notes,
  }).from(propertiesTable).leftJoin(customersTable, and(
    eq(customersTable.id, propertiesTable.customerId),
    eq(customersTable.tenantId, tenantId),
  )).where(eq(propertiesTable.tenantId, tenantId));

  const matches = rows.filter(row => addressMatchesProperty(row, incoming));
  if (matches.length === 0) return null;
  const active = matches.filter(row => isListedProperty(row));
  const chosen = chooseKeptProperty(active.length > 0 ? active : matches);
  return {
    id: chosen.id,
    customerId: chosen.customerId,
    customerName: chosen.customerName ?? null,
    address: chosen.address,
    city: chosen.city,
    state: chosen.state,
    zip: chosen.zip,
    nickname: chosen.nickname,
    isArchived: isArchivedProperty(chosen),
    archivedAt: chosen.archivedAt,
    hasMeasurements: hasSatelliteMeasurements(chosen),
    measurementPolygons: chosen.measurementPolygons,
    serviceableAreaSqft: chosen.serviceableAreaSqft,
    perimeterLinearFeet: chosen.perimeterLinearFeet,
    notes: chosen.notes,
  };
}

export function propertyExistsBody(match: PropertyAddressMatch, action: "transfer" | "restore") {
  return {
    error: action === "restore"
      ? "This address matches an archived property. Bring that record back instead of creating a new one."
      : "This address is already a property. Transfer it instead of creating a second one.",
    code: "property_exists" as const,
    action,
    property: {
      id: match.id,
      address: match.address,
      city: match.city,
      state: match.state,
      zip: match.zip,
      customerId: match.customerId,
      customerName: match.customerName,
      nickname: match.nickname,
      isArchived: match.isArchived,
      archivedAt: match.archivedAt?.toISOString() ?? null,
      hasMeasurements: match.hasMeasurements,
    },
  };
}
