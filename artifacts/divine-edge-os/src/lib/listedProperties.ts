type ListedProperty = {
  id: number;
  isArchived?: boolean | null;
  archivedAt?: string | Date | null;
};

/** Properties the customer page should count and list: active, one row per property id. */
export function listedProperties<T extends ListedProperty>(rows: readonly T[] | null | undefined): T[] {
  const seen = new Set<number>();
  const listed: T[] = [];
  for (const row of rows ?? []) {
    const flags = row as ListedProperty;
    if (flags.isArchived === true || (flags.archivedAt != null && flags.archivedAt !== "")) continue;
    if (seen.has(flags.id)) continue;
    seen.add(flags.id);
    listed.push(row);
  }
  return listed;
}
