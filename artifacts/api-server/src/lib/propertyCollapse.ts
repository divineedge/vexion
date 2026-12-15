import { db, propertiesTable } from "@workspace/db";
import { and, eq, sql } from "drizzle-orm";
import type { HrDb } from "./hrAccess";
import { sameStoredServiceAddress } from "./listedProperties";
import { chooseKeptProperty, measurementScore, realMeasurementZones, type MeasuredProperty } from "./propertyKeep";

type PropertyRow = typeof propertiesTable.$inferSelect;
type Reference = { schema: string; table: string; column: string; scoped: boolean };

function ident(name: string) {
  if (!/^[a-z_][a-z0-9_]*$/i.test(name)) throw new Error("Unexpected SQL identifier");
  return sql.raw(`"${name}"`);
}

async function propertyReferences(handle: HrDb): Promise<Reference[]> {
  const result = await handle.execute(sql`SELECT DISTINCT n.nspname AS schema, t.relname AS "table", a.attname AS "column",
    EXISTS (SELECT 1 FROM pg_attribute x WHERE x.attrelid = t.oid AND x.attname = 'tenant_id' AND NOT x.attisdropped) AS scoped
    FROM pg_constraint f
    JOIN pg_class t ON t.oid = f.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = f.conkey[1]
    WHERE f.contype = 'f' AND f.confrelid = 'public.properties'::regclass AND array_length(f.conkey, 1) = 1
      AND n.nspname = 'public' AND t.relname <> 'properties'`);
  return result.rows as unknown as Reference[];
}

async function uniqueIndexColumns(handle: HrDb, schema: string, table: string): Promise<string[][]> {
  const result = await handle.execute(sql`
    SELECT array_agg(a.attname ORDER BY k.ord) AS cols
    FROM pg_index i
    JOIN pg_class t ON t.oid = i.indrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord) ON k.attnum > 0
    JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum AND NOT a.attisdropped
    WHERE n.nspname = ${schema} AND t.relname = ${table} AND i.indisunique AND i.indpred IS NULL
    GROUP BY i.indexrelid`);
  return (result.rows as unknown as { cols: string[] | null }[])
    .map(row => row.cols ?? [])
    .filter(cols => cols.length > 1);
}

async function repointProperty(handle: HrDb, tenantId: number, fromId: number, toId: number): Promise<void> {
  const refs = await propertyReferences(handle);
  for (const ref of refs) {
    const table = sql`${ident(ref.schema)}.${ident(ref.table)}`;
    const column = ident(ref.column);
    const tenant = ref.scoped ? sql`AND loser.tenant_id = ${tenantId} AND keeper.tenant_id = ${tenantId}` : sql``;
    const indexes = await uniqueIndexColumns(handle, ref.schema, ref.table);
    for (const cols of indexes) {
      if (!cols.includes(ref.column)) continue;
      const rest = cols.filter(name => name !== ref.column);
      if (rest.length === 0) continue;
      const same = rest.map(name => sql`loser.${ident(name)} IS NOT DISTINCT FROM keeper.${ident(name)}`);
      await handle.execute(sql`DELETE FROM ${table} AS loser
        USING ${table} AS keeper
        WHERE loser.${column} = ${fromId} AND keeper.${column} = ${toId}
        ${tenant}
        AND ${sql.join(same, sql` AND `)}`);
    }
    await handle.execute(sql`UPDATE ${table} SET ${column} = ${toId}
      WHERE ${column} = ${fromId} ${ref.scoped ? sql`AND tenant_id = ${tenantId}` : sql``}`);
  }
  const intake = await handle.execute(sql`SELECT to_regclass('public.website_intake_submissions') AS name`);
  if ((intake.rows[0] as { name?: string | null } | undefined)?.name) {
    await handle.execute(sql`UPDATE website_intake_submissions SET property_id = ${toId}
      WHERE tenant_id = ${tenantId} AND property_id = ${fromId}`);
  }
  const media = await handle.execute(sql`SELECT to_regclass('public.media_attachments') AS name`);
  if (!(media.rows[0] as { name?: string | null } | undefined)?.name) return;
  await handle.execute(sql`UPDATE media_attachments AS loser SET is_cover = false
    WHERE loser.tenant_id = ${tenantId} AND loser.entity_type = 'property' AND loser.entity_id = ${fromId} AND loser.is_cover = true
      AND EXISTS (
        SELECT 1 FROM media_attachments AS keeper
        WHERE keeper.tenant_id = ${tenantId} AND keeper.entity_type = 'property' AND keeper.entity_id = ${toId} AND keeper.is_cover = true
      )`);
  await handle.execute(sql`UPDATE media_attachments SET entity_id = ${toId}
    WHERE tenant_id = ${tenantId} AND entity_type = 'property' AND entity_id = ${fromId}`);
}

function blank(value: string | null | undefined): boolean {
  return value == null || value.trim() === "";
}

function fillFromLoser(keeper: PropertyRow, loser: PropertyRow): Partial<PropertyRow> {
  const patch: Partial<PropertyRow> = {};
  if (blank(keeper.nickname) && !blank(loser.nickname)) patch.nickname = loser.nickname;
  if (blank(keeper.notes) && !blank(loser.notes)) patch.notes = loser.notes;
  if (keeper.lat == null && loser.lat != null) patch.lat = loser.lat;
  if (keeper.lng == null && loser.lng != null) patch.lng = loser.lng;
  if (blank(keeper.profilePhotoUrl) && !blank(loser.profilePhotoUrl)) patch.profilePhotoUrl = loser.profilePhotoUrl;
  if ((keeper.serviceableAreaSqft == null || keeper.serviceableAreaSqft <= 0) && (loser.serviceableAreaSqft ?? 0) > 0) {
    patch.serviceableAreaSqft = loser.serviceableAreaSqft;
  }
  if ((keeper.perimeterLinearFeet == null || keeper.perimeterLinearFeet <= 0) && (loser.perimeterLinearFeet ?? 0) > 0) {
    patch.perimeterLinearFeet = loser.perimeterLinearFeet;
  }
  if (realMeasurementZones(keeper.measurementPolygons).length === 0 && realMeasurementZones(loser.measurementPolygons).length > 0) {
    patch.measurementPolygons = loser.measurementPolygons;
  }
  if ((keeper.size == null || keeper.size <= 0) && (loser.size ?? 0) > 0) {
    patch.size = loser.size;
    patch.sizeUnit = loser.sizeUnit;
  }
  return patch;
}

/** Collapse same-address properties on one customer into a single row. Measurements stay on the survivor. */
export async function collapseCustomerProperties(handle: HrDb, tenantId: number, customerId: number): Promise<void> {
  const rows = await handle.select().from(propertiesTable).where(and(
    eq(propertiesTable.tenantId, tenantId),
    eq(propertiesTable.customerId, customerId),
  )).for("update");
  const groups: PropertyRow[][] = [];
  for (const row of rows) {
    const group = groups.find(existing => sameStoredServiceAddress(existing[0], row));
    if (group) group.push(row);
    else groups.push([row]);
  }
  for (const group of groups) {
    if (group.length < 2) continue;
    const keeper = chooseKeptProperty(group as (PropertyRow & MeasuredProperty)[]);
    let current = keeper;
    const anyActive = group.some(row => row.isArchived !== true && row.archivedAt == null);
    for (const loser of group) {
      if (loser.id === keeper.id) continue;
      const patch = fillFromLoser(current, loser);
      if (Object.keys(patch).length > 0) {
        const [updated] = await handle.update(propertiesTable).set(patch).where(and(
          eq(propertiesTable.id, current.id),
          eq(propertiesTable.tenantId, tenantId),
        )).returning();
        if (updated) current = updated;
      }
      if (measurementScore(loser) > measurementScore(current)) {
        throw new Error("Refusing to delete the property that holds the satellite measurements");
      }
      await repointProperty(handle, tenantId, loser.id, current.id);
      await handle.delete(propertiesTable).where(and(
        eq(propertiesTable.id, loser.id),
        eq(propertiesTable.tenantId, tenantId),
        eq(propertiesTable.customerId, customerId),
      ));
    }
    if (anyActive && (current.isArchived || current.archivedAt)) {
      await handle.update(propertiesTable).set({ isArchived: false, archivedAt: null }).where(and(
        eq(propertiesTable.id, current.id),
        eq(propertiesTable.tenantId, tenantId),
      ));
    }
  }
}

/** One-time repair for customers who already have two wordings of the same address. */
export async function collapseDuplicateServiceProperties(): Promise<void> {
  const groups = await db.execute(sql`SELECT tenant_id, customer_id FROM properties GROUP BY tenant_id, customer_id HAVING count(*) > 1`);
  for (const row of groups.rows as unknown as { tenant_id: number; customer_id: number }[]) {
    await db.transaction(async tx => {
      await collapseCustomerProperties(tx, Number(row.tenant_id), Number(row.customer_id));
    });
  }
}
