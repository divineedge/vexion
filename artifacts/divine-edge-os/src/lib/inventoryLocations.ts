export interface InventoryLocationListItem {
  id: number;
  name: string;
}

/** Puts a saved location into the cached list immediately, in the same name order as the API. */
export function upsertInventoryLocation<T extends InventoryLocationListItem>(current: T[] | undefined, location: T): T[] {
  const list = current ?? [];
  const next = list.some(item => item.id === location.id)
    ? list.map(item => item.id === location.id ? location : item)
    : [...list, location];
  return next.sort((a, b) => a.name.localeCompare(b.name));
}

/** Drops a deleted location from the cached list without waiting for a refetch. */
export function removeInventoryLocation<T extends InventoryLocationListItem>(current: T[] | undefined, id: number): T[] {
  return (current ?? []).filter(item => item.id !== id);
}

/** Reads the API's reason when a location delete is refused. */
export function inventoryLocationError(error: unknown, fallback: string): string {
  if (error && typeof error === "object" && "data" in error) {
    const data = (error as { data?: { error?: unknown } }).data;
    if (typeof data?.error === "string" && data.error.trim()) return data.error.trim();
  }
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  return fallback;
}
