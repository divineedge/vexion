import { eq, sql, type SQL } from "drizzle-orm";
import { db, tenantsTable } from "@workspace/db";

export const JOB_LIST_STATUSES = ["scheduled", "waitlist", "in_progress", "completed", "on_hold", "cancelled"] as const;
export const VISIT_LIST_STATUSES = ["upcoming", "completed"] as const;

export type ListDateBound = { kind: "day"; day: string } | { kind: "instant"; at: Date };

export type ParsedListFilters = {
  status?: string;
  start?: ListDateBound;
  end?: ListDateBound;
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function textValue(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function parseBound(value: unknown, label: string): ListDateBound | { error: string } | undefined {
  const raw = textValue(value);
  if (!raw) return undefined;
  if (DAY.test(raw)) {
    if (Number.isNaN(Date.parse(`${raw}T12:00:00Z`)) || new Date(`${raw}T12:00:00Z`).toISOString().slice(0, 10) !== raw) {
      return { error: `${label} must be a valid calendar day or ISO-8601 timestamp` };
    }
    return { kind: "day", day: raw };
  }
  const at = new Date(raw);
  if (Number.isNaN(at.getTime())) return { error: `${label} must be a valid calendar day or ISO-8601 timestamp` };
  return { kind: "instant", at };
}

export function parseListFilters(
  input: Record<string, unknown> | undefined,
  allowedStatuses: readonly string[],
): { ok: true; filters: ParsedListFilters } | { ok: false; error: string } {
  const status = textValue(input?.status);
  if (status && status !== "all" && !allowedStatuses.includes(status)) {
    return { ok: false, error: `Choose a status: ${allowedStatuses.join(", ")}` };
  }
  const start = parseBound(input?.startDate, "startDate");
  if (start && "error" in start) return { ok: false, error: start.error };
  const end = parseBound(input?.endDate, "endDate");
  if (end && "error" in end) return { ok: false, error: end.error };
  if (start && end) {
    if (start.kind === "day" && end.kind === "day" && end.day < start.day) {
      return { ok: false, error: "endDate must be on or after startDate" };
    }
    if (start.kind === "instant" && end.kind === "instant" && end.at <= start.at) {
      return { ok: false, error: "endDate must be later than startDate" };
    }
  }
  return {
    ok: true,
    filters: {
      status: status && status !== "all" ? status : undefined,
      start,
      end,
    },
  };
}

export async function tenantTimeZone(tenantId: number): Promise<string> {
  const [row] = await db.select({ timezone: tenantsTable.timezone }).from(tenantsTable).where(eq(tenantsTable.id, tenantId)).limit(1);
  const zone = row?.timezone?.trim();
  return zone && /^[A-Za-z0-9_+\-/]+$/.test(zone) ? zone : "UTC";
}

export function startBoundSql(column: unknown, bound: ListDateBound, zone: string): SQL {
  if (bound.kind === "day") {
    return sql`${column} >= (${bound.day}::date::timestamp AT TIME ZONE ${zone})`;
  }
  return sql`${column} >= ${bound.at.toISOString()}::timestamptz`;
}

export function endBoundSql(column: unknown, bound: ListDateBound, zone: string): SQL {
  if (bound.kind === "day") {
    return sql`${column} < ((${bound.day}::date + 1)::timestamp AT TIME ZONE ${zone})`;
  }
  return sql`${column} < ${bound.at.toISOString()}::timestamptz`;
}
