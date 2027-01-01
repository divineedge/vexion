import { ilike, or, sql, type SQL } from "drizzle-orm";
import { customersTable, propertiesTable } from "@workspace/db";
import { customerCallDispatchNoteSearch, propertyCallDispatchNoteSearch } from "./callDispatchNotes";

/** Properties tab search: street, nickname, the linked customer or lead name, and call or dispatch notes on the property. */
export function propertyDirectorySearch(q: string, tenantId?: number): SQL | undefined {
  const needle = `%${q}%`;
  return or(
    ilike(propertiesTable.address, needle),
    ilike(propertiesTable.nickname, needle),
    ilike(customersTable.name, needle),
    ilike(customersTable.company, needle),
    ...(tenantId ? [propertyCallDispatchNoteSearch(tenantId, q)] : []),
  );
}

/** Customers and leads tab search: a linked property address, city, state, zip, or nickname. */
export function customerLinkedPropertySearch(tenantId: number, q: string): SQL {
  const needle = `%${q}%`;
  return sql`exists (
    select 1 from properties
    where properties.customer_id = ${customersTable.id}
      and properties.tenant_id = ${tenantId}
      and (
        properties.address ilike ${needle}
        or coalesce(properties.nickname, '') ilike ${needle}
        or coalesce(properties.city, '') ilike ${needle}
        or coalesce(properties.state, '') ilike ${needle}
        or coalesce(properties.zip, '') ilike ${needle}
        or concat_ws(' ', properties.address, properties.city, properties.state, properties.zip) ilike ${needle}
      )
  )`;
}
