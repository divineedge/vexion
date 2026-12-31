/**
 * One text or email can wait until a chosen time.
 * Marketing uses the campaign sender. Service messages use the same SMS and email functions as Send now.
 * Operational schedule-change notices are not queued here.
 */
import { and, eq, lte } from "drizzle-orm";
import {
  db,
  broadcastsTable,
  communicationsLogTable,
  customersTable,
  tenantsTable,
} from "@workspace/db";
import { deliverBroadcast, emptyProviderMessage } from "./outreachDelivery";
import { sendEmail, type EmailProviderConfig } from "./emailProvider";
import { prepareTrackedEmail } from "./customerViewTracking";
import { sendSms, type SmsProviderConfig } from "./smsProvider";
import { hasContact, includeInMarketing, messagingProviderReady, type OutreachChannel } from "./outreachAccess";
import { hasSoftwareFeature } from "./softwareFeatures";
import { logger } from "./logger";

export function parseScheduledFor(value: unknown, now = new Date()): { ok: true; at: Date | null } | { ok: false; error: string } {
  if (value == null || value === "") return { ok: true, at: null };
  if (typeof value !== "string") return { ok: false, error: "scheduledFor must be a valid ISO date string" };
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return { ok: false, error: "scheduledFor must be a valid ISO date string" };
  if (at.getTime() <= now.getTime()) return { ok: false, error: "scheduledFor must be in the future" };
  return { ok: true, at };
}

/** A future time is not due. Equal-to-now is due, which is after the API has already rejected "now". */
export function scheduledSendIsDue(scheduledFor: Date | null | undefined, asOf: Date): boolean {
  return scheduledFor != null && scheduledFor.getTime() <= asOf.getTime();
}

export function marketingSkipNote(channel: OutreachChannel, person: { phone?: string | null; email?: string | null }): string {
  if (!hasContact(channel, person.phone, person.email)) {
    return channel === "sms" ? "Not sent. There is no phone number on file." : "Not sent. There is no email address on file.";
  }
  return channel === "sms"
    ? "Not sent. This person is unsubscribed from marketing texts."
    : "Not sent. This person is unsubscribed from marketing emails.";
}

type LogRow = typeof communicationsLogTable.$inferSelect;

function channelOf(value: string): OutreachChannel {
  return value === "sms" ? "sms" : "email";
}

async function markRecorded(id: number, errorNote: string) {
  await db.update(communicationsLogTable).set({ status: "recorded", errorNote }).where(eq(communicationsLogTable.id, id));
}

/** Marketing goes through the campaign sender, including the not-delivered record when no provider is connected. */
export async function deliverMarketingMessage(log: LogRow, createdBy?: number | null) {
  const channel = channelOf(log.channel);
  const [customer] = await db.select().from(customersTable).where(and(
    eq(customersTable.id, log.customerId ?? 0),
    eq(customersTable.tenantId, log.tenantId),
  )).limit(1);
  if (!customer || customer.archivedAt || !includeInMarketing(channel, customer)) {
    await markRecorded(log.id, customer && !customer.archivedAt ? marketingSkipNote(channel, customer) : "Not sent. This person is no longer available.");
    return;
  }
  const [broadcast] = await db.insert(broadcastsTable).values({
    tenantId: log.tenantId,
    channel,
    subject: log.subject,
    body: log.body,
    audience: customer.recordKind === "lead" ? "leads" : "customers",
    purpose: "marketing",
    recipientFilter: { customerIds: [customer.id] },
    recipientCount: 1,
    status: "sending",
    scheduledFor: log.scheduledAt,
    createdBy: createdBy ?? null,
  }).returning();
  await deliverBroadcast({
    tenantId: log.tenantId,
    broadcastId: broadcast.id,
    channel,
    subject: log.subject,
    body: log.body,
    purpose: "marketing",
    people: [{ kind: "customer", id: customer.id, name: customer.name, phone: customer.phone, email: customer.email }],
    existingLogId: log.id,
    messageType: "marketing",
  });
}

/** Service messages keep the opt-out check they already have. Marketing toggles do not apply. */
export async function deliverScheduledService(log: LogRow) {
  const channel = channelOf(log.channel);
  const [customer] = await db.select().from(customersTable).where(and(
    eq(customersTable.id, log.customerId ?? 0),
    eq(customersTable.tenantId, log.tenantId),
  )).limit(1);
  const [tenant] = await db.select().from(tenantsTable).where(eq(tenantsTable.id, log.tenantId)).limit(1);
  if (!customer || customer.archivedAt || !tenant) {
    await markRecorded(log.id, "Not sent. This person is no longer available.");
    return;
  }
  if (channel === "sms" && customer.smsOptOut) {
    await markRecorded(log.id, "Customer has opted out of SMS");
    return;
  }
  if (channel === "email" && customer.emailOptOut) {
    await markRecorded(log.id, "Customer has opted out of email");
    return;
  }
  if (channel === "sms" && !await hasSoftwareFeature(log.tenantId, "phone_integration")) {
    await markRecorded(log.id, "Business phone/SMS integration is not included in this software plan.");
    return;
  }
  if (!messagingProviderReady(tenant, channel)) {
    await markRecorded(log.id, emptyProviderMessage(channel));
    return;
  }
  const toAddress = channel === "sms" ? customer.phone : customer.email;
  if (channel === "sms") {
    const result = await sendSms({
      platform: (tenant.phonePlatform as SmsProviderConfig["platform"]) ?? null,
      config: (tenant.phonePlatformConfig as Record<string, string>) ?? {},
      fromNumber: tenant.mainPhoneNumber ?? null,
    }, toAddress, log.body, { tenantId: log.tenantId, customerId: log.customerId, communicationId: log.id });
    if (!result.success || result.externalId?.startsWith("dev-")) {
      await markRecorded(log.id, result.error ?? emptyProviderMessage(channel));
      return;
    }
    await db.update(communicationsLogTable).set({ status: "sent", externalId: result.externalId ?? null, errorNote: null, toAddress }).where(eq(communicationsLogTable.id, log.id));
    return;
  }
  const tracked = await prepareTrackedEmail({ body: log.body, tracking: { tenantId: log.tenantId, customerId: log.customerId, communicationId: log.id } });
  const result = await sendEmail({
    provider: (tenant.emailProvider as EmailProviderConfig["provider"]) ?? null,
    config: (tenant.emailProviderConfig as Record<string, string>) ?? {},
    fromAddress: (tenant.emailProviderConfig as Record<string, string> | null)?.fromAddress ?? null,
  }, toAddress, log.subject ?? "(no subject)", tracked.body, tracked.html);
  if (!result.success || result.devOnly || result.externalId?.startsWith("dev-")) {
    await markRecorded(log.id, result.error ?? emptyProviderMessage(channel));
    return;
  }
  await db.update(communicationsLogTable).set({ status: "sent", externalId: result.externalId ?? null, errorNote: null, toAddress }).where(eq(communicationsLogTable.id, log.id));
}

export async function dispatchDueCustomerMessages(asOf = new Date()): Promise<void> {
  const due = await db.select().from(communicationsLogTable).where(and(
    eq(communicationsLogTable.status, "scheduled"),
    lte(communicationsLogTable.scheduledAt, asOf),
  ));
  for (const row of due) {
    if (!scheduledSendIsDue(row.scheduledAt, asOf)) continue;
    const claimed = await db.update(communicationsLogTable).set({ status: "sending" }).where(and(
      eq(communicationsLogTable.id, row.id),
      eq(communicationsLogTable.status, "scheduled"),
      lte(communicationsLogTable.scheduledAt, asOf),
    )).returning({ id: communicationsLogTable.id });
    if (!claimed.length) continue;
    try {
      if (row.messageType === "marketing") await deliverMarketingMessage(row);
      else await deliverScheduledService(row);
    } catch (err) {
      logger.error({ err, id: row.id }, "Scheduled message dispatch crashed");
      await db.update(communicationsLogTable).set({
        status: "failed",
        errorNote: err instanceof Error ? err.message : "Unexpected error during dispatch",
      }).where(eq(communicationsLogTable.id, row.id));
    }
  }
}
