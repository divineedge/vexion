import { randomBytes, createHash } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import {
  db,
  tenantsTable,
  broadcastsTable,
  broadcastRecipientsTable,
  communicationsLogTable,
  customersTable,
  prospectivePeopleTable,
  outreachPreferenceLinksTable,
  propertiesTable,
  servicesTable,
} from "@workspace/db";
import { sendSms, type SmsProviderConfig } from "./smsProvider";
import { sendEmail, type EmailProviderConfig } from "./emailProvider";
import { campaignEmail, marketingEmailAllowed } from "./campaignPreferences";
import { renderMergeTags } from "./messageTemplates";
import { includeInMarketing, messagingProviderReady, type OutreachChannel, type OutreachPurpose } from "./outreachAccess";
import { logger } from "./logger";
import { publicAppUrl } from "./publicSite";
import { prepareTrackedEmail } from "./customerViewTracking";
import { readBroadcastPhotoBytes, storedBroadcastPhotos } from "./broadcastPhotos";

export type OutreachPerson = {
  kind: "customer" | "prospective";
  id: number;
  name: string;
  phone: string | null;
  email: string | null;
};

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export function emptyProviderMessage(channel: OutreachChannel): string {
  const kind = channel === "sms" ? "text" : "email";
  return `No ${kind} provider is configured. This campaign was recorded, including who would receive it. Nobody was sent a message.`;
}

type OutreachLogWrite = {
  tenantId: number;
  customerId: number | null;
  channel: string;
  toAddress: string;
  subject: string | null;
  body: string;
  status: string;
  externalId?: string | null;
  errorNote?: string | null;
  messageType: string;
};

/** Updates a queued one-to-one row, or inserts the campaign log the broadcast path already writes. */
async function saveOutreachLog(existingLogId: number | undefined, values: OutreachLogWrite): Promise<number> {
  if (existingLogId) {
    await db.update(communicationsLogTable).set({
      toAddress: values.toAddress,
      subject: values.subject,
      body: values.body,
      status: values.status,
      externalId: values.externalId ?? null,
      errorNote: values.errorNote ?? null,
      messageType: values.messageType,
    }).where(eq(communicationsLogTable.id, existingLogId));
    return existingLogId;
  }
  const [row] = await db.insert(communicationsLogTable).values({
    tenantId: values.tenantId,
    customerId: values.customerId,
    direction: "outbound",
    channel: values.channel,
    toAddress: values.toAddress,
    subject: values.subject,
    body: values.body,
    status: values.status,
    externalId: values.externalId ?? null,
    errorNote: values.errorNote ?? null,
    messageType: values.messageType,
  }).returning({ id: communicationsLogTable.id });
  return row.id;
}

async function preferencePath(
  tenantId: number,
  channel: OutreachChannel,
  person: OutreachPerson,
  broadcastId: number,
): Promise<string> {
  const token = randomBytes(32).toString("hex");
  await db.insert(outreachPreferenceLinksTable).values({
    tenantId,
    tokenHash: hashToken(token),
    channel,
    customerId: person.kind === "customer" ? person.id : null,
    prospectivePersonId: person.kind === "prospective" ? person.id : null,
    broadcastId,
  });
  return `/api/public/outreach-preferences/${token}`;
}

function withUnsubscribe(body: string, path: string): string {
  const url = `${publicAppUrl}${path}`;
  return `${body}\n\nUnsubscribe: ${url}`;
}

/** Recheck the current marketing choice immediately before a send. */
async function marketingRecipientStillAllowed(
  tenantId: number,
  channel: OutreachChannel,
  person: OutreachPerson,
  campaignId?: number,
): Promise<boolean> {
  if (person.kind === "customer") {
    const [customer] = await db.select().from(customersTable).where(and(
      eq(customersTable.id, person.id),
      eq(customersTable.tenantId, tenantId),
    )).limit(1);
    if (!customer || customer.archivedAt || !includeInMarketing(channel, customer)) return false;
    if (channel === "email" && campaignId && !(await marketingEmailAllowed(tenantId, person.id, campaignId))) return false;
    return true;
  }
  const [row] = await db.select().from(prospectivePeopleTable).where(and(
    eq(prospectivePeopleTable.id, person.id),
    eq(prospectivePeopleTable.tenantId, tenantId),
  )).limit(1);
  if (!row) return false;
  if (channel === "sms") return row.receiveTexts === true && Boolean(row.phone?.trim());
  return row.receiveEmails === true && Boolean(row.email?.trim());
}

async function skipUnsubscribedRecipient(input: {
  tenantId: number;
  broadcastId: number;
  channel: OutreachChannel;
  person: OutreachPerson;
  contact: string;
  subject: string | null;
  body: string;
  existingLogId?: number;
  messageType: string;
}) {
  await db.insert(broadcastRecipientsTable).values({
    tenantId: input.tenantId,
    broadcastId: input.broadcastId,
    customerId: input.person.kind === "customer" ? input.person.id : null,
    prospectivePersonId: input.person.kind === "prospective" ? input.person.id : null,
    status: "skipped_opt_out",
  });
  if (input.existingLogId) {
    await saveOutreachLog(input.existingLogId, {
      tenantId: input.tenantId,
      customerId: input.person.kind === "customer" ? input.person.id : null,
      channel: input.channel,
      toAddress: input.contact,
      subject: input.subject,
      body: input.body,
      status: "recorded",
      errorNote: input.channel === "sms"
        ? "Not sent. This person is unsubscribed from marketing texts."
        : "Not sent. This person is unsubscribed from marketing emails.",
      messageType: input.messageType,
    });
  }
}

export async function deliverBroadcast(input: {
  tenantId: number;
  broadcastId: number;
  channel: OutreachChannel;
  subject: string | null;
  body: string;
  purpose: OutreachPurpose;
  people: OutreachPerson[];
  campaignId?: number;
  /** One-to-one sends already have a communications row. Update it instead of inserting another. */
  existingLogId?: number;
  messageType?: string;
}): Promise<{ status: string; providerState: "configured" | "no_provider"; sent: number; failed: number; optedOut: number; recorded: number; message?: string }> {
  const [tenant] = await db.select().from(tenantsTable).where(eq(tenantsTable.id, input.tenantId));
  const ready = messagingProviderReady(tenant, input.channel);
  const peopleIds = input.people.filter(p => p.kind === "customer").map(p => p.id);
  const allProperties = peopleIds.length
    ? await db.select({ customerId: propertiesTable.customerId, address: propertiesTable.address }).from(propertiesTable).where(and(eq(propertiesTable.tenantId, input.tenantId), inArray(propertiesTable.customerId, peopleIds)))
    : [];
  const addressByCustomer = new Map(allProperties.map(p => [p.customerId, p.address]));
  let serviceName = "";
  const [stored] = await db.select({ recipientFilter: broadcastsTable.recipientFilter }).from(broadcastsTable).where(eq(broadcastsTable.id, input.broadcastId));
  const serviceId = (stored?.recipientFilter as { serviceId?: number } | null)?.serviceId;
  if (serviceId) {
    const [service] = await db.select({ name: servicesTable.name }).from(servicesTable).where(and(eq(servicesTable.id, serviceId), eq(servicesTable.tenantId, input.tenantId)));
    serviceName = service?.name ?? "";
  }

  let sent = 0;
  let failed = 0;
  let optedOut = 0;
  let recorded = 0;
  const messageType = input.messageType ?? (input.purpose === "schedule_change" ? "schedule_change" : "broadcast");

  for (const person of input.people) {
    const contact = input.channel === "sms" ? person.phone ?? "" : person.email ?? "";
    const first = person.name.split(" ")[0] ?? person.name;
    const address = person.kind === "customer" ? (addressByCustomer.get(person.id) ?? "") : "";
    const personalized = renderMergeTags(input.body, {
      customer_first_name: first,
      property_address: address,
      service_name: serviceName,
      company_name: tenant?.name ?? "",
    }).replace(/\{\{\s*name\s*\}\}/gi, first);

    let note: string | null = null;
    let outbound = personalized;
    if (input.purpose === "marketing" && !(await marketingRecipientStillAllowed(input.tenantId, input.channel, person, input.campaignId))) {
      optedOut++;
      await skipUnsubscribedRecipient({
        tenantId: input.tenantId,
        broadcastId: input.broadcastId,
        channel: input.channel,
        person,
        contact,
        subject: input.subject,
        body: personalized,
        existingLogId: input.existingLogId,
        messageType,
      });
      continue;
    }
    if (input.purpose === "marketing") {
      const path = await preferencePath(input.tenantId, input.channel, person, input.broadcastId);
      note = path;
      outbound = withUnsubscribe(personalized, path);
    }

    if (!ready) {
      recorded++;
      await db.insert(broadcastRecipientsTable).values({
        tenantId: input.tenantId,
        broadcastId: input.broadcastId,
        customerId: person.kind === "customer" ? person.id : null,
        prospectivePersonId: person.kind === "prospective" ? person.id : null,
        status: "recorded",
        note,
      });
      await saveOutreachLog(input.existingLogId, {
        tenantId: input.tenantId,
        customerId: person.kind === "customer" ? person.id : null,
        channel: input.channel,
        toAddress: contact,
        subject: input.subject,
        body: outbound,
        status: "recorded",
        errorNote: emptyProviderMessage(input.channel),
        messageType,
      });
      continue;
    }

    try {
      if (input.channel === "sms") {
        const smsConfig: SmsProviderConfig = {
          platform: (tenant?.phonePlatform as SmsProviderConfig["platform"]) ?? null,
          config: (tenant?.phonePlatformConfig as Record<string, string>) ?? {},
          fromNumber: tenant?.marketingPhoneNumber ?? tenant?.mainPhoneNumber ?? null,
        };
        const smsLogId = await saveOutreachLog(input.existingLogId, {
          tenantId: input.tenantId, customerId: person.kind === "customer" ? person.id : null,
          channel: "sms", toAddress: contact, subject: null, body: outbound, status: "sending", messageType,
        });
        const result = await sendSms(smsConfig, contact, outbound, {
          tenantId: input.tenantId,
          customerId: person.kind === "customer" ? person.id : null,
          communicationId: smsLogId,
          broadcastId: input.broadcastId,
        });
        if (result.externalId?.startsWith("dev-")) {
          recorded++;
          await db.insert(broadcastRecipientsTable).values({
            tenantId: input.tenantId, broadcastId: input.broadcastId,
            customerId: person.kind === "customer" ? person.id : null,
            prospectivePersonId: person.kind === "prospective" ? person.id : null,
            status: "recorded", note, error: "No text provider accepted this message.",
          });
          await saveOutreachLog(smsLogId, {
            tenantId: input.tenantId, customerId: person.kind === "customer" ? person.id : null,
            channel: "sms", toAddress: contact, subject: null, body: outbound, status: "recorded",
            errorNote: emptyProviderMessage("sms"), messageType,
          });
          continue;
        }
        await saveOutreachLog(smsLogId, {
          tenantId: input.tenantId, customerId: person.kind === "customer" ? person.id : null,
          channel: "sms", toAddress: contact, subject: null, body: outbound,
          status: result.success ? "sent" : "failed", externalId: result.externalId ?? null,
          errorNote: result.error ?? null, messageType,
        });
        await db.insert(broadcastRecipientsTable).values({
          tenantId: input.tenantId, broadcastId: input.broadcastId,
          customerId: person.kind === "customer" ? person.id : null,
          prospectivePersonId: person.kind === "prospective" ? person.id : null,
          status: result.success ? "sent" : "failed", error: result.error ?? null, note,
        });
        result.success ? sent++ : failed++;
      } else {
        let text = outbound;
        let html: string | undefined;
        const [current] = await db.select().from(broadcastsTable).where(eq(broadcastsTable.id, input.broadcastId));
        if (person.kind === "customer" && input.purpose === "marketing" && current?.notInterestedCampaignId) {
          const email = await campaignEmail(input.tenantId, input.broadcastId, person.id, personalized);
          text = `${email.text}\n\nUnsubscribe from this channel: ${publicAppUrl}${note}`;
          html = email.html;
        }
        const photoHtml = await broadcastPhotoHtml(current?.photos);
        if (photoHtml) html = `${html ?? `<p>${escapeHtml(text)}</p>`}${photoHtml}`;
        const emailConfig: EmailProviderConfig = {
          provider: (tenant?.emailProvider as EmailProviderConfig["provider"]) ?? null,
          config: (tenant?.emailProviderConfig as Record<string, string>) ?? {},
          fromAddress: (tenant?.emailProviderConfig as Record<string, string>)?.fromAddress ?? tenant?.businessEmail ?? null,
        };
        const subject = renderMergeTags(input.subject ?? "", {
          customer_first_name: first,
          property_address: address,
          service_name: serviceName,
          company_name: tenant?.name ?? "",
        });
        const emailLogId = await saveOutreachLog(input.existingLogId, {
          tenantId: input.tenantId, customerId: person.kind === "customer" ? person.id : null,
          channel: "email", toAddress: contact, subject, body: text, status: "sending", messageType,
        });
        const tracked = await prepareTrackedEmail({
          body: text, html, tracking: {
            tenantId: input.tenantId,
            customerId: person.kind === "customer" ? person.id : null,
            communicationId: emailLogId,
            broadcastId: input.broadcastId,
          },
        });
        const result = await sendEmail(emailConfig, contact, subject, tracked.body, tracked.html);
        if (result.devOnly || result.externalId?.startsWith("dev-")) {
          recorded++;
          await db.insert(broadcastRecipientsTable).values({
            tenantId: input.tenantId, broadcastId: input.broadcastId,
            customerId: person.kind === "customer" ? person.id : null,
            prospectivePersonId: person.kind === "prospective" ? person.id : null,
            status: "recorded", note, error: emptyProviderMessage("email"),
          });
          await saveOutreachLog(emailLogId, {
            tenantId: input.tenantId, customerId: person.kind === "customer" ? person.id : null,
            channel: "email", toAddress: contact, subject, body: text, status: "recorded",
            errorNote: emptyProviderMessage("email"), messageType,
          });
          continue;
        }
        await saveOutreachLog(emailLogId, {
          tenantId: input.tenantId, customerId: person.kind === "customer" ? person.id : null,
          channel: "email", toAddress: contact, subject, body: text,
          status: result.success ? "sent" : "failed", externalId: result.externalId ?? null,
          errorNote: result.error ?? null, messageType,
        });
        await db.insert(broadcastRecipientsTable).values({
          tenantId: input.tenantId, broadcastId: input.broadcastId,
          customerId: person.kind === "customer" ? person.id : null,
          prospectivePersonId: person.kind === "prospective" ? person.id : null,
          status: result.success ? "sent" : "failed", error: result.error ?? null, note,
        });
        result.success ? sent++ : failed++;
      }
    } catch (err) {
      failed++;
      logger.warn({ err, personId: person.id, broadcastId: input.broadcastId }, "Outreach recipient failed");
      if (input.existingLogId) {
        await saveOutreachLog(input.existingLogId, {
          tenantId: input.tenantId, customerId: person.kind === "customer" ? person.id : null,
          channel: input.channel, toAddress: contact, subject: input.subject, body: outbound, status: "failed",
          errorNote: err instanceof Error ? err.message : "Unknown error", messageType,
        });
      }
      await db.insert(broadcastRecipientsTable).values({
        tenantId: input.tenantId, broadcastId: input.broadcastId,
        customerId: person.kind === "customer" ? person.id : null,
        prospectivePersonId: person.kind === "prospective" ? person.id : null,
        status: "failed", error: err instanceof Error ? err.message : "Unknown error", note,
      });
    }
  }

  const providerState = ready && recorded === 0 ? "configured" : "no_provider";
  const status = !ready || (recorded > 0 && sent === 0 && failed === 0)
    ? "no_provider"
    : failed > 0 && sent === 0 ? "failed" : "completed";
  await db.update(broadcastsTable).set({
    status,
    providerState,
    sentAt: new Date(),
    stats: { sent, failed, optedOut, recorded },
  }).where(eq(broadcastsTable.id, input.broadcastId));

  return {
    status,
    providerState,
    sent,
    failed,
    optedOut,
    recorded,
    message: providerState === "no_provider" ? emptyProviderMessage(input.channel) : undefined,
  };
}

export async function applyOutreachPreference(token: string): Promise<string> {
  return db.transaction(async tx => {
    const [link] = await tx.select().from(outreachPreferenceLinksTable).where(eq(outreachPreferenceLinksTable.tokenHash, hashToken(token))).limit(1);
    if (!link) throw new Error("This link is not valid.");
    if (link.channel !== "sms" && link.channel !== "email") throw new Error("This link is not valid.");
    if (link.customerId) {
      const [customer] = await tx.select().from(customersTable).where(and(eq(customersTable.id, link.customerId), eq(customersTable.tenantId, link.tenantId)));
      if (!customer) throw new Error("This person is no longer available.");
      if (link.channel === "sms") {
        await tx.update(customersTable).set({ receiveTexts: false, smsOptOut: true }).where(eq(customersTable.id, customer.id));
        return "You will no longer receive marketing texts. Service messages, including schedule changes, can still use the phone number on file.";
      }
      await tx.update(customersTable).set({ receiveEmails: false, emailOptOut: true }).where(eq(customersTable.id, customer.id));
      return "You will no longer receive marketing emails. Service messages, including schedule changes, can still use the email on file.";
    }
    if (link.prospectivePersonId) {
      const [person] = await tx.select().from(prospectivePeopleTable).where(and(
        eq(prospectivePeopleTable.id, link.prospectivePersonId),
        eq(prospectivePeopleTable.tenantId, link.tenantId),
      ));
      if (!person) throw new Error("This person is no longer available.");
      if (link.channel === "sms") {
        await tx.update(prospectivePeopleTable).set({ receiveTexts: false, updatedAt: new Date() }).where(eq(prospectivePeopleTable.id, person.id));
        return "You will no longer receive marketing texts.";
      }
      await tx.update(prospectivePeopleTable).set({ receiveEmails: false, updatedAt: new Date() }).where(eq(prospectivePeopleTable.id, person.id));
      return "You will no longer receive marketing emails.";
    }
    throw new Error("This link is not valid.");
  });
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

async function broadcastPhotoHtml(value: unknown): Promise<string> {
  const photos = storedBroadcastPhotos(value);
  if (photos.length === 0) return "";
  const tags: string[] = [];
  for (const photo of photos) {
    const bytes = await readBroadcastPhotoBytes(photo.fileKey);
    if (!bytes) continue;
    tags.push(`<p><img alt="${escapeHtml(photo.caption ?? "Broadcast photo")}" src="data:${photo.mimeType};base64,${bytes.toString("base64")}" style="max-width:100%;height:auto" /></p>`);
  }
  return tags.join("");
}
