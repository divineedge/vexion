import { roundMoney } from "./pipeStock";

/**
 * One invoice line for every part already used on a job.
 * On-hand stock moves when the part is saved on the job, through the existing
 * kit and part deduction. This snapshot copies those recorded quantities and
 * sell prices. It does not deduct inventory.
 */
export const JOB_PARTS_LINE_KIND = "job_parts";

export type UsedPartComponent = {
  inventoryItemId: number | null;
  name: string;
  quantity: number;
  unit: string | null;
};

export type UsedPartCost = {
  inventoryItemId: number | null;
  name: string;
  quantity: number;
  unit: string | null;
  unitPrice: number;
  total: number;
  kitComponents?: UsedPartComponent[];
};

export type CollapsedPartsInvoiceLine = {
  kind: typeof JOB_PARTS_LINE_KIND;
  description: "Parts";
  quantity: 1;
  unitPrice: number;
  total: number;
  parts: UsedPartCost[];
  jobId?: number | null;
  propertyId?: number | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function finite(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }
  return null;
}

function text(value: unknown, fallback: string, max: number): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : fallback;
}

function unitText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, 40) : null;
}

function idOf(value: unknown): number | null {
  const id = finite(value);
  return id !== null && Number.isInteger(id) && id > 0 ? id : null;
}

function componentsOf(value: unknown): UsedPartComponent[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const rows = value.flatMap(entry => {
    if (!isRecord(entry)) return [];
    const quantity = finite(entry.quantity);
    if (quantity === null || !(quantity > 0)) return [];
    return [{
      inventoryItemId: idOf(entry.inventoryItemId),
      name: text(entry.name, "Part", 200),
      quantity,
      unit: unitText(entry.unit),
    }];
  });
  return rows.length ? rows : undefined;
}

function partCost(value: unknown): UsedPartCost | null {
  if (!isRecord(value)) return null;
  const quantity = finite(value.quantity);
  if (quantity === null || !(quantity > 0)) return null;
  const recordedTotal = finite(value.total);
  const recordedUnit = finite(value.unitPrice);
  const total = roundMoney(recordedTotal !== null ? recordedTotal : (recordedUnit ?? 0) * quantity);
  if (total < 0) return null;
  const kitComponents = componentsOf(value.kitComponents);
  return {
    inventoryItemId: idOf(value.inventoryItemId),
    name: text(value.name, "Part", 200),
    quantity,
    unit: unitText(value.unit),
    unitPrice: recordedUnit !== null && recordedUnit >= 0 ? roundMoney(recordedUnit) : (quantity > 0 ? roundMoney(total / quantity) : total),
    total,
    ...(kitComponents ? { kitComponents } : {}),
  };
}

/** One row per inventory item. A repeated id keeps the summed quantity and sell total. */
export function usedPartCosts(parts: unknown): UsedPartCost[] {
  if (!Array.isArray(parts)) return [];
  const merged = new Map<number, UsedPartCost>();
  const loose: UsedPartCost[] = [];
  for (const raw of parts) {
    const part = partCost(raw);
    if (!part) continue;
    if (part.inventoryItemId == null) {
      loose.push(part);
      continue;
    }
    const existing = merged.get(part.inventoryItemId);
    if (!existing) {
      merged.set(part.inventoryItemId, { ...part, kitComponents: part.kitComponents ? [...part.kitComponents] : undefined });
      continue;
    }
    existing.quantity += part.quantity;
    existing.total = roundMoney(existing.total + part.total);
    if (part.kitComponents?.length) existing.kitComponents = [...(existing.kitComponents ?? []), ...part.kitComponents];
  }
  return [...merged.values(), ...loose];
}

export function partsSellTotal(parts: unknown): number {
  return roundMoney(usedPartCosts(parts).reduce((sum, part) => sum + part.total, 0));
}

/** Job price plus the sell total already recorded for parts used on the job. */
export function subtotalWithUsedParts(serviceAmount: number, parts: unknown): number {
  const service = Number.isFinite(serviceAmount) ? serviceAmount : 0;
  return roundMoney(service + partsSellTotal(parts));
}

export function collapsedJobPartsLine(
  parts: unknown,
  link?: { jobId?: number | null; propertyId?: number | null },
): CollapsedPartsInvoiceLine | null {
  const used = usedPartCosts(parts);
  if (used.length === 0) return null;
  const total = roundMoney(used.reduce((sum, part) => sum + part.total, 0));
  return {
    kind: JOB_PARTS_LINE_KIND,
    description: "Parts",
    quantity: 1,
    unitPrice: total,
    total,
    parts: used,
    ...(link && "jobId" in link ? { jobId: link.jobId ?? null } : {}),
    ...(link && "propertyId" in link ? { propertyId: link.propertyId ?? null } : {}),
  };
}

export function isJobPartsLine(item: unknown): boolean {
  return isRecord(item) && item.kind === JOB_PARTS_LINE_KIND;
}

/** Append the one parts line unless this job already has one. */
export function withCollapsedJobParts<T>(
  items: T[],
  parts: unknown,
  link?: { jobId?: number | null; propertyId?: number | null },
): T[] {
  const line = collapsedJobPartsLine(parts, link);
  if (!line) return items;
  const jobId = link?.jobId ?? null;
  const already = items.some(item => {
    if (!isJobPartsLine(item)) return false;
    if (jobId == null) return true;
    const row = item as { jobId?: unknown };
    return row.jobId == null || row.jobId === jobId;
  });
  if (already) return items;
  return [...items, line as T];
}
