export type CountableProperty = {
  id: number;
  customerId: number;
  isArchived?: boolean | null;
  archivedAt?: Date | string | null;
};

/** Same visibility as the Properties section: not archived, and archived_at is empty. */
export function isListedProperty(property: {
  isArchived?: boolean | null;
  archivedAt?: Date | string | null;
}): boolean {
  return property.isArchived !== true && (property.archivedAt == null || property.archivedAt === "");
}

/** Each property id counts once. An archived row is not a second property. */
export function listedPropertyCount(rows: readonly CountableProperty[], customerId?: number): number {
  const seen = new Set<number>();
  for (const row of rows) {
    if (customerId != null && row.customerId !== customerId) continue;
    if (!isListedProperty(row) || seen.has(row.id)) continue;
    seen.add(row.id);
  }
  return seen.size;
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
