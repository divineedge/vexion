import { addressMatchesProperty, isListedProperty, type CountableProperty, type ServiceAddress } from "./listedProperties";
import { chooseKeptProperty, type MeasuredProperty } from "./propertyKeep";

export function isArchivedProperty(property: {
  isArchived?: boolean | null;
  archivedAt?: Date | string | null;
}): boolean {
  return property.isArchived === true || (property.archivedAt != null && property.archivedAt !== "");
}

export type PropertyReuseDecision =
  | { action: "create" }
  | { action: "already-active"; propertyId: number }
  | { action: "transfer"; propertyId: number }
  | { action: "restore"; propertyId: number; sameCustomer: boolean };

function archivedTime(value: Date | string | null | undefined): number {
  if (value == null || value === "") return 0;
  const time = new Date(value).getTime();
  return Number.isNaN(time) ? 0 : time;
}

/**
 * When a service address is entered again, do not insert a second property.
 * An active property on this customer stays. An active property owned by
 * someone else is offered for transfer. An archived match is offered for restore.
 */
export function propertyReuseDecision<T extends CountableProperty & Partial<MeasuredProperty>>(
  rows: readonly T[],
  incoming: ServiceAddress,
  customerId: number,
): PropertyReuseDecision {
  const matches = rows.filter(row => addressMatchesProperty(row, incoming));
  const activeHere = matches.find(row => row.customerId === customerId && isListedProperty(row));
  if (activeHere) return { action: "already-active", propertyId: activeHere.id };

  const activeElsewhere = matches.filter(row => row.customerId !== customerId && isListedProperty(row));
  if (activeElsewhere.length > 0) {
    return { action: "transfer", propertyId: chooseKeptProperty(activeElsewhere).id };
  }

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
