import { sql, type SQL } from "drizzle-orm";
import type { AnyColumn } from "drizzle-orm";
import { phoneMatchKey } from "@workspace/phone-format";

/** Compare stored and incoming numbers by digits so dashed and E.164 values still match. */
export function phoneColumnMatches(column: AnyColumn | SQL, value: string): SQL {
  const key = phoneMatchKey(value);
  if (key.length < 7) {
    return sql`coalesce(${column}, '') = ${value}`;
  }
  return sql`regexp_replace(regexp_replace(coalesce(${column}, ''), '[^0-9]', '', 'g'), '^1([0-9]{10})$', '\\1') = ${key}`;
}

export function phoneColumnContainsDigits(column: AnyColumn | SQL, query: string): SQL | undefined {
  const digits = query.replace(/\D/g, "");
  if (digits.length < 3) return undefined;
  const local = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  return sql`regexp_replace(coalesce(${column}, ''), '[^0-9]', '', 'g') LIKE ${"%" + local + "%"}`;
}
