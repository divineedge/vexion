import { isListedProperty, sameImportedServiceAddress, type CountableProperty, type ServiceAddress } from "./listedProperties";

export function isArchivedProperty(property: {
  isArchived?: boolean | null;
  archivedAt?: Date | string | null;
}): boolean {
  return property.isArchived === true || (property.archivedAt != null && property.archivedAt !== "");
}

export type PropertyReuseDecision =
  | { action: "create" }
  | { action: "already-active"; propertyId: number }
  | { action: "restore"; propertyId: number; sameCustomer: boolean };

function archivedTime(value: Date | string | null | undefined): number {
  if (value == null || value === "") return 0;
  const time = new Date(value).getTime();
  return Number.isNaN(time) ? 0 : time;
}

/**
 * When a service address is entered again, bring back the archived property
 * instead of inserting a blank one. An active property that already belongs
 * to this customer stays as it is. An active property owned by someone else
 * is left for the existing transfer action.
 */
export function propertyReuseDecision<T extends CountableProperty>(
  rows: readonly T[],
  incoming: ServiceAddress,
  customerId: number,
): PropertyReuseDecision {
  const matches = rows.filter(row => sameImportedServiceAddress(row, incoming));
  const activeHere = matches.find(row => row.customerId === customerId && isListedProperty(row));
  if (activeHere) return { action: "already-active", propertyId: activeHere.id };

  const archived = matches.filter(row => isArchivedProperty(row));
  const owned = archived.filter(row => row.customerId === customerId);
  const pool = owned.length > 0 ? owned : archived;
  if (pool.length === 0) return { action: "create" };

  const chosen = [...pool].sort((left, right) => {
    const byTime = archivedTime(right.archivedAt) - archivedTime(left.archivedAt);
    if (byTime !== 0) return byTime;
    return right.id - left.id;
  })[0];
  return {
    action: "restore",
    propertyId: chosen.id,
    sameCustomer: chosen.customerId === customerId,
  };
}
