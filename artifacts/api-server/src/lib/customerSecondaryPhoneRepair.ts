import { and, eq, isNotNull, ne } from "drizzle-orm";
import { customersTable, db } from "@workspace/db";

export type SecondaryPhoneRepairRow = {
  id: number;
  name: string;
  phone: string;
  secondaryPhone: string;
};

function digits(value: string | null | undefined): string {
  return (value ?? "").replace(/\D/g, "");
}

/** True when secondary phone is only a copy of the primary phone. */
export function secondaryPhoneCopiesPrimary(phone: string | null | undefined, secondaryPhone: string | null | undefined): boolean {
  const primary = digits(phone);
  const secondary = digits(secondaryPhone);
  return primary.length >= 7 && primary === secondary;
}

export async function previewCopiedSecondaryPhones(tenantId: number): Promise<{
  count: number;
  records: SecondaryPhoneRepairRow[];
}> {
  const rows = await db.select({
    id: customersTable.id,
    name: customersTable.name,
    phone: customersTable.phone,
    secondaryPhone: customersTable.secondaryPhone,
  }).from(customersTable).where(and(
    eq(customersTable.tenantId, tenantId),
    isNotNull(customersTable.secondaryPhone),
    ne(customersTable.secondaryPhone, ""),
  ));
  const records = rows.flatMap((row) => {
    if (!row.secondaryPhone || !secondaryPhoneCopiesPrimary(row.phone, row.secondaryPhone)) return [];
    return [{ id: row.id, name: row.name, phone: row.phone, secondaryPhone: row.secondaryPhone }];
  });
  return { count: records.length, records: records.slice(0, 50) };
}

export async function clearCopiedSecondaryPhones(tenantId: number): Promise<{ cleared: number }> {
  const preview = await previewCopiedSecondaryPhones(tenantId);
  const ids = (await db.select({
    id: customersTable.id,
    phone: customersTable.phone,
    secondaryPhone: customersTable.secondaryPhone,
  }).from(customersTable).where(and(
    eq(customersTable.tenantId, tenantId),
    isNotNull(customersTable.secondaryPhone),
    ne(customersTable.secondaryPhone, ""),
  ))).flatMap((row) => secondaryPhoneCopiesPrimary(row.phone, row.secondaryPhone) ? [row.id] : []);
  for (const id of ids) {
    await db.update(customersTable).set({ secondaryPhone: null }).where(and(
      eq(customersTable.id, id),
      eq(customersTable.tenantId, tenantId),
    ));
  }
  return { cleared: ids.length };
}
