import { and, desc, eq, isNull, sql } from "drizzle-orm";
import {
  callDispatchNotesTable,
  customersTable,
  db,
  propertiesTable,
  usersTable,
} from "@workspace/db";
import { staffVisibleRecord } from "./staffVisibleRecord";

export const CALL_DISPATCH_KINDS = ["call", "dispatch"] as const;
export type CallDispatchKind = (typeof CALL_DISPATCH_KINDS)[number];

export type CallDispatchNoteRecord = {
  id: number;
  tenantId: number;
  authorId: number;
  authorName: string;
  customerId: number;
  customerName: string | null;
  propertyId: number | null;
  propertyAddress: string | null;
  targetType: "customer" | "property";
  kind: CallDispatchKind;
  body: string;
  createdAt: string;
};

function asKind(value: unknown): CallDispatchKind | null {
  return value === "call" || value === "dispatch" ? value : null;
}

function asId(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function present(row: {
  note: typeof callDispatchNotesTable.$inferSelect;
  authorName: string | null;
  customerName: string | null;
  propertyAddress: string | null;
}): CallDispatchNoteRecord {
  const kind = asKind(row.note.kind) ?? "call";
  return {
    id: row.note.id,
    tenantId: row.note.tenantId,
    authorId: row.note.authorId,
    authorName: row.authorName ?? "Unknown",
    customerId: row.note.customerId,
    customerName: row.customerName,
    propertyId: row.note.propertyId,
    propertyAddress: row.propertyAddress,
    targetType: row.note.propertyId ? "property" : "customer",
    kind,
    body: row.note.body,
    createdAt: row.note.createdAt.toISOString(),
  };
}

async function loadNotes(where: ReturnType<typeof and> | ReturnType<typeof eq>) {
  const rows = await db
    .select({
      note: callDispatchNotesTable,
      authorName: usersTable.name,
      customerName: customersTable.name,
      propertyAddress: propertiesTable.address,
    })
    .from(callDispatchNotesTable)
    .leftJoin(usersTable, eq(callDispatchNotesTable.authorId, usersTable.id))
    .leftJoin(customersTable, and(
      eq(callDispatchNotesTable.customerId, customersTable.id),
      eq(customersTable.tenantId, callDispatchNotesTable.tenantId),
    ))
    .leftJoin(propertiesTable, and(
      eq(callDispatchNotesTable.propertyId, propertiesTable.id),
      eq(propertiesTable.tenantId, callDispatchNotesTable.tenantId),
    ))
    .where(where)
    .orderBy(desc(callDispatchNotesTable.createdAt), desc(callDispatchNotesTable.id));
  return rows.map(present);
}

/** Every call and dispatch note the owner can open, with no list cap. */
export async function listCallDispatchNotes(
  tenantId: number,
  filter: { customerId?: number; propertyId?: number; noteId?: number } = {},
): Promise<CallDispatchNoteRecord[]> {
  const clauses = [eq(callDispatchNotesTable.tenantId, tenantId)];
  if (filter.noteId) clauses.push(eq(callDispatchNotesTable.id, filter.noteId));
  if (filter.propertyId) clauses.push(eq(callDispatchNotesTable.propertyId, filter.propertyId));
  if (filter.customerId && !filter.propertyId) {
    clauses.push(eq(callDispatchNotesTable.customerId, filter.customerId));
  }
  return loadNotes(and(...clauses));
}

export async function viewCallDispatchNote(tenantId: number, noteId: number): Promise<CallDispatchNoteRecord | null> {
  const [note] = await listCallDispatchNotes(tenantId, { noteId });
  return note ?? null;
}

export function readCallDispatchNoteChange(change: Record<string, unknown> | undefined): {
  ok: true;
  kind: CallDispatchKind;
  body: string;
  customerId: number | null;
  propertyId: number | null;
} | { ok: false; error: string } {
  const kind = asKind(change?.kind);
  if (!kind) return { ok: false, error: "kind must be call or dispatch" };
  const body = typeof change?.body === "string" ? change.body.trim() : "";
  if (!body) return { ok: false, error: "body is required" };
  if (body.length > 4000) return { ok: false, error: "Note body must be 4000 characters or fewer" };
  const customerId = change?.customerId === undefined || change?.customerId === null || change?.customerId === ""
    ? null
    : asId(change.customerId);
  const propertyId = change?.propertyId === undefined || change?.propertyId === null || change?.propertyId === ""
    ? null
    : asId(change.propertyId);
  if (change?.customerId !== undefined && change?.customerId !== null && change?.customerId !== "" && !customerId) {
    return { ok: false, error: "customerId must be a customer id" };
  }
  if (change?.propertyId !== undefined && change?.propertyId !== null && change?.propertyId !== "" && !propertyId) {
    return { ok: false, error: "propertyId must be a property id" };
  }
  if (!customerId && !propertyId) return { ok: false, error: "customerId or propertyId is required" };
  return { ok: true, kind, body, customerId, propertyId };
}

export async function createCallDispatchNote(input: {
  tenantId: number;
  authorId: number;
  kind: CallDispatchKind;
  body: string;
  customerId?: number | null;
  propertyId?: number | null;
}): Promise<{ ok: true; note: CallDispatchNoteRecord } | { ok: false; status: number; error: string }> {
  let customerId = input.customerId ?? null;
  const propertyId = input.propertyId ?? null;
  if (propertyId) {
    const [property] = await db.select({
      id: propertiesTable.id,
      customerId: propertiesTable.customerId,
    }).from(propertiesTable).where(and(
      eq(propertiesTable.id, propertyId),
      eq(propertiesTable.tenantId, input.tenantId),
    )).limit(1);
    if (!property) return { ok: false, status: 404, error: "Property not found" };
    if (customerId && customerId !== property.customerId) {
      return { ok: false, status: 400, error: "That property does not belong to this customer" };
    }
    customerId = property.customerId;
  }
  if (!customerId) return { ok: false, status: 400, error: "customerId or propertyId is required" };
  const [customer] = await db.select({ id: customersTable.id }).from(customersTable).where(and(
    eq(customersTable.id, customerId),
    eq(customersTable.tenantId, input.tenantId),
    isNull(customersTable.mergedIntoCustomerId),
  )).limit(1);
  if (!customer) return { ok: false, status: 404, error: "Customer not found" };

  const [created] = await db.insert(callDispatchNotesTable).values({
    tenantId: input.tenantId,
    authorId: input.authorId,
    customerId,
    propertyId,
    kind: input.kind,
    body: input.body,
  }).returning({ id: callDispatchNotesTable.id });
  const note = await viewCallDispatchNote(input.tenantId, created.id);
  if (!note) return { ok: false, status: 500, error: "Note was saved but could not be read" };
  return { ok: true, note };
}

export function staffVisibleCallDispatchNote(note: CallDispatchNoteRecord): Record<string, unknown> {
  return staffVisibleRecord(note as unknown as Record<string, unknown>, true);
}

/** Customer directory search: a call or dispatch note on the customer or one of their properties. */
export function customerCallDispatchNoteSearch(tenantId: number, q: string) {
  const needle = `%${q}%`;
  return sql`exists (
    select 1 from call_dispatch_notes
    where call_dispatch_notes.customer_id = ${customersTable.id}
      and call_dispatch_notes.tenant_id = ${tenantId}
      and call_dispatch_notes.body ilike ${needle}
  )`;
}

/** Property directory search: a call or dispatch note written on that property. */
export function propertyCallDispatchNoteSearch(tenantId: number, q: string) {
  const needle = `%${q}%`;
  return sql`exists (
    select 1 from call_dispatch_notes
    where call_dispatch_notes.property_id = ${propertiesTable.id}
      and call_dispatch_notes.tenant_id = ${tenantId}
      and call_dispatch_notes.body ilike ${needle}
  )`;
}
