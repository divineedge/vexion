export type ServiceAddress = {
  address?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
};

export type CountableProperty = {
  id: number;
  customerId: number;
  isArchived?: boolean | null;
  archivedAt?: Date | string | null;
} & ServiceAddress;

/** Same visibility as the Properties list: is_archived is false and archived_at is empty. */
export function isListedProperty(property: {
  isArchived?: boolean | null;
  archivedAt?: Date | string | null;
}): boolean {
  return property.isArchived === false && (property.archivedAt == null || property.archivedAt === "");
}

/** Street text used to tell one imported service address from another. */
export function normalizeServiceStreet(value: unknown): string {
  return typeof value === "string"
    ? value.normalize("NFKC").trim().toLowerCase()
      .replace(/[.,#]/g, " ")
      .replace(/\b(street)\b/g, "st")
      .replace(/\b(avenue)\b/g, "ave")
      .replace(/\b(road)\b/g, "rd")
      .replace(/\b(drive)\b/g, "dr")
      .replace(/\b(lane)\b/g, "ln")
      .replace(/\b(boulevard)\b/g, "blvd")
      .replace(/\s+/g, " ")
      .trim()
    : "";
}

function zip5(value: unknown): string {
  return typeof value === "string" ? value.replace(/\D/g, "").slice(0, 5) : "";
}

function placeAgrees(left: unknown, right: unknown, digits = false): boolean {
  const a = digits ? zip5(left) : normalizeServiceStreet(left);
  const b = digits ? zip5(right) : normalizeServiceStreet(right);
  if (!a || !b) return true;
  return a === b;
}

/** One imported property: "123 Main Street" matches "123 Main St", and a blank city does not make a second property. */
export function sameImportedServiceAddress(left: ServiceAddress, right: ServiceAddress): boolean {
  const streetA = normalizeServiceStreet(left.address);
  const streetB = normalizeServiceStreet(right.address);
  if (!streetA || !streetB || streetA !== streetB) return false;
  return placeAgrees(left.city, right.city) && placeAgrees(left.state, right.state) && placeAgrees(left.zip, right.zip, true);
}

function isSameListedProperty(left: CountableProperty, right: CountableProperty): boolean {
  return left.id === right.id || sameImportedServiceAddress(left, right);
}

/** Active profile properties: not archived, and one row per imported service address. */
export function listedProfileProperties<T extends CountableProperty>(rows: readonly T[], customerId?: number): T[] {
  const listed: T[] = [];
  for (const row of rows) {
    if (customerId != null && row.customerId !== customerId) continue;
    if (!isListedProperty(row)) continue;
    if (listed.some(existing => isSameListedProperty(existing, row))) continue;
    listed.push(row);
  }
  return listed;
}

/** Each listed property counts once. An archived row, a null archive flag, or the same imported address is not a second property. */
export function listedPropertyCount(rows: readonly CountableProperty[], customerId?: number): number {
  return listedProfileProperties(rows, customerId).length;
}

export function listedPropertyCounts(rows: readonly CountableProperty[]): Map<number, number> {
  const byCustomer = new Map<number, CountableProperty[]>();
  for (const row of rows) {
    const group = byCustomer.get(row.customerId);
    if (group) group.push(row);
    else byCustomer.set(row.customerId, [row]);
  }
  return new Map([...byCustomer].map(([customerId, group]) => [customerId, listedPropertyCount(group)]));
}

/** Active property already stored for this imported address, if one exists. */
export function matchingImportedPropertyId(rows: readonly CountableProperty[], incoming: ServiceAddress): number | null {
  return rows.find(row => isListedProperty(row) && sameImportedServiceAddress(row, incoming))?.id ?? null;
}

/** Keep the first row for each id. A join that repeats a property must not add another entry. */
export function uniqueById<T extends { id: number }>(rows: readonly T[]): T[] {
  const seen = new Set<number>();
  const unique: T[] = [];
  for (const row of rows) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    unique.push(row);
  }
  return unique;
}

type ListedServiceRow = {
  id: number;
  customerId?: number | null;
  isArchived?: boolean | null;
  archivedAt?: Date | string | null;
} & ServiceAddress;

/** One row per property id, and one active row per imported service address. A different address stays. */
export function uniqueListedServiceProperties<T extends ListedServiceRow>(rows: readonly T[]): T[] {
  const unique: T[] = [];
  for (const row of rows) {
    const repeated = unique.some(existing => {
      if (existing.id === row.id) return true;
      if (existing.customerId != null && row.customerId != null && existing.customerId !== row.customerId) return false;
      return isListedProperty(existing) && isListedProperty(row) && sameImportedServiceAddress(existing, row);
    });
    if (repeated) continue;
    unique.push(row);
  }
  return unique;
}
