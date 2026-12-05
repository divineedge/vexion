import { and, eq } from "drizzle-orm";
import { db, customersTable } from "@workspace/db";

export type MarketingChoices = { receiveTexts?: boolean; receiveEmails?: boolean };

export function readMarketingChoices(body: unknown): MarketingChoices | null {
  if (!body || typeof body !== "object") return null;
  const source = body as Record<string, unknown>;
  const choices: MarketingChoices = {};
  if (typeof source.receiveTexts === "boolean") choices.receiveTexts = source.receiveTexts;
  if (typeof source.receiveEmails === "boolean") choices.receiveEmails = source.receiveEmails;
  return choices.receiveTexts !== undefined || choices.receiveEmails !== undefined ? choices : null;
}

/** Keep the marketing choice and the older opt-out flags on the same setting. */
export function marketingChoiceColumns(choices: MarketingChoices): {
  receiveTexts?: boolean;
  receiveEmails?: boolean;
  smsOptOut?: boolean;
  emailOptOut?: boolean;
} {
  const updates: {
    receiveTexts?: boolean;
    receiveEmails?: boolean;
    smsOptOut?: boolean;
    emailOptOut?: boolean;
  } = {};
  if (choices.receiveTexts !== undefined) {
    updates.receiveTexts = choices.receiveTexts;
    updates.smsOptOut = !choices.receiveTexts;
  }
  if (choices.receiveEmails !== undefined) {
    updates.receiveEmails = choices.receiveEmails;
    updates.emailOptOut = !choices.receiveEmails;
  }
  return updates;
}

export async function applyCustomerMarketingChoices(tenantId: number, customerId: number, body: unknown): Promise<void> {
  const choices = readMarketingChoices(body);
  if (!choices) return;
  const updates = marketingChoiceColumns(choices);
  if (!Object.keys(updates).length) return;
  await db.update(customersTable).set(updates).where(and(eq(customersTable.id, customerId), eq(customersTable.tenantId, tenantId)));
}
