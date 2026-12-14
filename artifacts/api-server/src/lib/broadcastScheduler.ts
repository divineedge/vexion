/**
 * Broadcast Scheduler
 * Picks up broadcasts with status='scheduled' whose scheduledFor time has arrived
 * and dispatches them. Runs every minute.
 *
 * Idempotency: uses an atomic conditional UPDATE (status='scheduled' AND scheduledFor <= now)
 * to claim each broadcast before dispatching, preventing duplicate sends in multi-instance deployments.
 */

import { db, broadcastsTable, tenantsTable, usersTable } from "@workspace/db";
import { eq, and, lte } from "drizzle-orm";
import { resolveProspectiveRecipients, resolveRecipients } from "../routes/broadcasts";
import { parseOutreachAudience } from "./outreachAccess";
import { deliverBroadcast, type OutreachPerson } from "./outreachDelivery";
import { dispatchDueCustomerMessages, scheduledSendIsDue } from "./scheduledCustomerMessages";
import { logger } from "./logger";
import { sendEmail, type EmailProviderConfig } from "./emailProvider";

/**
 * Sends an alert email to the tenant owner when a scheduled broadcast lands in 'failed' status.
 * Resolves the owner email from businessEmail on the tenant, falling back to the first user with
 * role='owner'. Silently skips if no email address can be found.
 */
export async function notifyBroadcastFailed(
  tenantId: number,
  broadcastId: number,
  sent: number,
  failed: number,
  errorMessage?: string,
): Promise<void> {
  try {
    const [tenant] = await db.select().from(tenantsTable).where(eq(tenantsTable.id, tenantId));
    if (!tenant) return;

    // Resolve owner email: prefer businessEmail on the tenant record, fall back to owner user.
    let ownerEmail: string | null = tenant.businessEmail ?? null;
    if (!ownerEmail) {
      const [ownerUser] = await db
        .select({ email: usersTable.email })
        .from(usersTable)
        .where(and(eq(usersTable.tenantId, tenantId), eq(usersTable.role, "owner")))
        .limit(1);
      ownerEmail = ownerUser?.email ?? null;
    }

    if (!ownerEmail) {
      logger.warn({ tenantId, broadcastId }, "Broadcast failed alert: no owner email found, skipping notification");
      return;
    }

    const companyName = tenant.name ?? "Your company";
    const subject = `Action required: Scheduled broadcast #${broadcastId} failed to send`;
    const body = [
      `Hi,`,
      ``,
      `A scheduled broadcast (ID: ${broadcastId}) from ${companyName} failed to send.`,
      ``,
      sent > 0
        ? `Partial send: ${sent} message(s) delivered, ${failed} failed.`
        : `No messages were delivered (${failed} failed).`,
      ``,
      errorMessage ? `Error: ${errorMessage}` : null,
      ``,
      `To review the send history or resend, go to the Broadcasts page in ${companyName} OS and find broadcast #${broadcastId}.`,
      ``,
      `— ${companyName} automated alert`,
    ].filter((l): l is string => l !== null).join("\n");

    const emailProviderConfig: EmailProviderConfig = {
      provider: (tenant.emailProvider as EmailProviderConfig["provider"]) ?? null,
      config: (tenant.emailProviderConfig as Record<string, string>) ?? {},
      fromAddress: tenant.businessEmail ?? (tenant.emailProviderConfig as Record<string, string>)?.["fromAddress"] ?? null,
    };

    const result = await sendEmail(emailProviderConfig, ownerEmail, subject, body);
    if (!result.success) {
      logger.warn({ tenantId, broadcastId, error: result.error }, "Broadcast failed alert: email send failed");
    } else {
      logger.info({ tenantId, broadcastId, ownerEmail }, "Broadcast failed alert: notification sent to owner");
    }
  } catch (err) {
    logger.error({ tenantId, broadcastId, err }, "Broadcast failed alert: exception sending notification");
  }
}

async function claimScheduledBroadcast(broadcastId: number, asOf: Date): Promise<boolean> {
  const result = await db
    .update(broadcastsTable)
    .set({ status: "sending" })
    .where(
      and(
        eq(broadcastsTable.id, broadcastId),
        eq(broadcastsTable.status, "scheduled"),
        lte(broadcastsTable.scheduledFor, asOf),
      )
    )
    .returning({ id: broadcastsTable.id });
  return result.length > 0;
}

export async function dispatchDueBroadcasts(asOf = new Date()) {
  const due = await db
    .select()
    .from(broadcastsTable)
    .where(
      and(
        eq(broadcastsTable.status, "scheduled"),
        lte(broadcastsTable.scheduledFor, asOf),
      )
    );

  for (const broadcast of due) {
    if (!scheduledSendIsDue(broadcast.scheduledFor, asOf)) continue;
    const claimed = await claimScheduledBroadcast(broadcast.id, asOf);
    if (!claimed) continue; // Another instance claimed it

    logger.info({ broadcastId: broadcast.id, scheduledFor: broadcast.scheduledFor }, "Dispatching scheduled broadcast");

    try {
      const channel = broadcast.channel === "sms" ? "sms" : "email";
      const purpose = broadcast.purpose === "schedule_change" ? "schedule_change" : "marketing";
      const audience = parseOutreachAudience(broadcast.audience);
      const filter = (broadcast.recipientFilter as { campaignId?: number }) ?? {};
      const people: OutreachPerson[] = audience === "prospective"
        ? (await resolveProspectiveRecipients(broadcast.tenantId, channel)).map(person => ({
          kind: "prospective" as const, id: person.id, name: person.name, phone: person.phone, email: person.email,
        }))
        : (await resolveRecipients(broadcast.tenantId, channel, filter, { purpose, audience })).map(customer => ({
          kind: "customer" as const, id: customer.id, name: customer.name, phone: customer.phone, email: customer.email,
        }));
      const result = await deliverBroadcast({
        tenantId: broadcast.tenantId,
        broadcastId: broadcast.id,
        channel,
        subject: broadcast.subject ?? null,
        body: broadcast.body,
        purpose,
        people,
        campaignId: filter.campaignId,
      });
      if (result.failed > 0) await notifyBroadcastFailed(broadcast.tenantId, broadcast.id, result.sent, result.failed);
    } catch (err) {
      logger.error({ err, broadcastId: broadcast.id }, "Scheduled broadcast dispatch crashed");
      await db.update(broadcastsTable)
        .set({ status: "failed" })
        .where(eq(broadcastsTable.id, broadcast.id));
      await notifyBroadcastFailed(
        broadcast.tenantId,
        broadcast.id,
        0,
        0,
        err instanceof Error ? err.message : "Unexpected error during dispatch",
      );
    }
  }

  await dispatchDueCustomerMessages(asOf);
}

export function startBroadcastScheduler() {
  logger.info("Starting broadcast scheduler (runs every minute)");

  const run = () => dispatchDueBroadcasts().catch(err => logger.error({ err }, "Broadcast scheduler error"));
  void run();

  const interval = setInterval(() => {
    void run();
  }, 60 * 1000);

  interval.unref();
}
