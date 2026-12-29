import { and, eq } from "drizzle-orm";
import { businessTagsTable, db, pool } from "@workspace/db";
import { REWRITE_CUSTOMER_TAG_LABELS_SQL } from "./customerTagSchema";
import { REWRITE_PROPERTY_TAG_LABELS_SQL } from "./propertyTagSchema";
import { tagMatchKey } from "./customerTags";

function errorChain(error: unknown): unknown[] {
  const chain: unknown[] = [];
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    chain.push(current);
    current = "cause" in current ? (current as { cause: unknown }).cause : undefined;
  }
  return chain;
}

export function isMissingTagStorage(error: unknown): boolean {
  return errorChain(error).some(item => {
    const code = "code" in (item as object) ? String((item as { code: unknown }).code) : "";
    const message = item instanceof Error ? item.message : "";
    return code === "42P01" || code === "42703" || /relation ["\w.]* does not exist/i.test(message) || /column ["\w.]* does not exist/i.test(message);
  });
}

export function isUniqueTagViolation(error: unknown): boolean {
  return errorChain(error).some(item => "code" in (item as object) && String((item as { code: unknown }).code) === "23505");
}

export async function loadTagLibrary(tenantId: number): Promise<string[]> {
  try {
    const rows = await db
      .select({ name: businessTagsTable.name })
      .from(businessTagsTable)
      .where(eq(businessTagsTable.tenantId, tenantId))
      .orderBy(businessTagsTable.name);
    return rows.map(row => row.name);
  } catch (error) {
    if (isMissingTagStorage(error)) return [];
    throw error;
  }
}

/** Replace stored labels that match fromName or toName with the Settings name. Other labels stay. */
export async function rewriteCustomerTagLabels(tenantId: number, fromName: string, toName: string): Promise<void> {
  const fromKey = tagMatchKey(fromName);
  const toKey = tagMatchKey(toName);
  if (!fromKey || !toKey) return;
  await pool.query(REWRITE_CUSTOMER_TAG_LABELS_SQL, [tenantId, fromKey, toKey, toName, toKey]);
}

/** Same rewrite for property labels. Other businesses' properties stay untouched. */
export async function rewritePropertyTagLabels(tenantId: number, fromName: string, toName: string): Promise<void> {
  const fromKey = tagMatchKey(fromName);
  const toKey = tagMatchKey(toName);
  if (!fromKey || !toKey) return;
  await pool.query(REWRITE_PROPERTY_TAG_LABELS_SQL, [tenantId, fromKey, toKey, toName, toKey]);
}

export async function findSettingsTagConflict(tenantId: number, name: string, slug: string, ignoreId?: number) {
  const rows = await db
    .select({ id: businessTagsTable.id, name: businessTagsTable.name, slug: businessTagsTable.slug })
    .from(businessTagsTable)
    .where(eq(businessTagsTable.tenantId, tenantId));
  const key = tagMatchKey(name);
  return rows.find(row => row.id !== ignoreId && (row.slug === slug || tagMatchKey(row.name) === key));
}

export async function settingsTagById(tenantId: number, id: number) {
  const [row] = await db
    .select()
    .from(businessTagsTable)
    .where(and(eq(businessTagsTable.id, id), eq(businessTagsTable.tenantId, tenantId)))
    .limit(1);
  return row ?? null;
}
