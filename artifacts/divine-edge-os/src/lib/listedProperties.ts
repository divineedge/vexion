type ListedProperty = {
  id: number;
  isArchived?: boolean | null;
  archivedAt?: string | Date | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
};

function normalizeStreet(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/[.,#]/g, " ")
    .replace(/\bnorth\s+east\b/g, "ne")
    .replace(/\bnorth\s+west\b/g, "nw")
    .replace(/\bsouth\s+east\b/g, "se")
    .replace(/\bsouth\s+west\b/g, "sw")
    .replace(/\bnortheast\b/g, "ne")
    .replace(/\bnorthwest\b/g, "nw")
    .replace(/\bsoutheast\b/g, "se")
    .replace(/\bsouthwest\b/g, "sw")
    .replace(/\bnorth\b/g, "n")
    .replace(/\bsouth\b/g, "s")
    .replace(/\beast\b/g, "e")
    .replace(/\bwest\b/g, "w")
    .replace(/\b(n|s)\s+(e|w)\b/g, "$1$2")
    .replace(/\b(street)\b/g, "st")
    .replace(/\b(avenue)\b/g, "ave")
    .replace(/\b(road)\b/g, "rd")
    .replace(/\b(drive)\b/g, "dr")
    .replace(/\b(lane)\b/g, "ln")
    .replace(/\b(boulevard)\b/g, "blvd")
    .replace(/\s+/g, " ")
    .trim();
}

function placeAgrees(left: string | null | undefined, right: string | null | undefined, digits = false): boolean {
  const normalize = digits
    ? (value: string | null | undefined) => (value ?? "").replace(/\D/g, "").slice(0, 5)
    : normalizeStreet;
  const a = normalize(left);
  const b = normalize(right);
  if (!a || !b) return true;
  return a === b;
}

function sameImportedAddress(left: ListedProperty, right: ListedProperty): boolean {
  const streetA = normalizeStreet(left.address);
  const streetB = normalizeStreet(right.address);
  if (!streetA || !streetB || streetA !== streetB) return false;
  return placeAgrees(left.city, right.city) && placeAgrees(left.state, right.state) && placeAgrees(left.zip, right.zip, true);
}

function isArchivedRow(row: ListedProperty): boolean {
  return row.isArchived === true || (row.archivedAt != null && row.archivedAt !== "");
}

/** Properties kept after a sale or move. They stay off the active profile. */
export function archivedProperties<T extends ListedProperty>(rows: readonly T[] | null | undefined): T[] {
  const archived: T[] = [];
  for (const row of rows ?? []) {
    if (!isArchivedRow(row)) continue;
    if (archived.some(existing => existing.id === row.id)) continue;
    archived.push(row);
  }
  return archived;
}

/** Properties the customer page should count and list: active, one row per imported service address. */
export function listedProperties<T extends ListedProperty>(rows: readonly T[] | null | undefined): T[] {
  const listed: T[] = [];
  for (const row of rows ?? []) {
    const flags = row as ListedProperty;
    if (isArchivedRow(flags)) continue;
    if (listed.some(existing => existing.id === flags.id || sameImportedAddress(existing, flags))) continue;
    listed.push(row);
  }
  return listed;
}
