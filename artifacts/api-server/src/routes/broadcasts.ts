import { Router, type IRouter } from "express";
import {
  db, customersTable, campaignCustomersTable, jobsTable,
  broadcastsTable, campaignResponsesTable, prospectivePeopleTable,
} from "@workspace/db";
import { eq, and, ilike, inArray, sql, desc, isNull } from "drizzle-orm";
import { getTenantId, getUserId } from "../lib/tenantHelper";
import { getCallerRole } from "../lib/roles";
import { logger } from "../lib/logger";
import { notifyBroadcastFailed } from "../lib/broadcastScheduler";
import { marketingEmailAllowed, validateCampaignDestination } from "../lib/campaignPreferences";
import { decideOutreachSend, isCustomerAudience, parseOutreachAudience, type OutreachAudience, type OutreachPurpose } from "../lib/outreachAccess";
import { deliverBroadcast, emptyProviderMessage, type OutreachPerson } from "../lib/outreachDelivery";
import { parseScheduledFor } from "../lib/scheduledCustomerMessages";
import { publicBroadcastPhotos, storeBroadcastPhotos, storedBroadcastPhotos } from "../lib/broadcastPhotos";
import { broadcastRecipientResults, broadcastResultCounts } from "../lib/broadcastResults";

const router: IRouter = Router();

export interface BroadcastFilter {
  tag?: string;
  city?: string;
  state?: string;
  customerType?: string;
  lastServiceBefore?: string;
  lastServiceAfter?: string;
  campaignId?: number;
  allCustomers?: boolean;
  customerIds?: number[];
  serviceId?: number;
  crewId?: number;
  routeId?: number;
  scheduledFrom?: string;
  scheduledTo?: string;
}

/** Resolves a segment filter into the matching customer rows for this tenant.
 * Marketing excludes people whose receive-texts or receive-emails choice is off.
 * Schedule notices keep everyone who already has a phone or email. */
export async function resolveRecipients(
  tenantId: number,
  channel: "sms" | "email",
  filter: BroadcastFilter,
  options?: { purpose?: "marketing" | "schedule_change"; audience?: OutreachAudience },
) {
  const audience = options?.audience ?? "customers";
  const conditions = [
    eq(customersTable.tenantId, tenantId),
    isNull(customersTable.archivedAt),
  ];
  if (audience === "leads") conditions.push(eq(customersTable.recordKind, "lead"));
  else if (isCustomerAudience(audience)) conditions.push(eq(customersTable.recordKind, "customer"));
  if (audience === "active_customers") {
    conditions.push(sql`COALESCE(${customersTable.engagement}, 'active') NOT IN ('cold', 'warm')`);
  } else if (audience === "past_customers") {
    conditions.push(sql`${customersTable.engagement} IN ('cold', 'warm')`);
  }

  if (!filter.allCustomers) {
    if (filter.tag) conditions.push(sql`${filter.tag} = ANY(${customersTable.tags})`);
    if (filter.city) conditions.push(ilike(customersTable.billingCity, `%${filter.city}%`));
    if (filter.state) conditions.push(eq(customersTable.billingState, filter.state));
    if (filter.customerType) conditions.push(eq(customersTable.customerType, filter.customerType));

    if (filter.campaignId) {
      const memberIds = await db
        .select({ customerId: campaignCustomersTable.customerId })
        .from(campaignCustomersTable)
        .where(and(eq(campaignCustomersTable.tenantId, tenantId), eq(campaignCustomersTable.campaignId, filter.campaignId)));
      const ids = memberIds.map(m => m.customerId);
      const followUps = await db.select({ customerId: campaignResponsesTable.customerId }).from(campaignResponsesTable).where(and(
        eq(campaignResponsesTable.tenantId, tenantId),
        eq(campaignResponsesTable.destinationCampaignId, filter.campaignId),
        eq(campaignResponsesTable.action, "not_interested"),
      ));
      ids.push(...followUps.map(r => r.customerId));
      conditions.push(ids.length > 0 ? inArray(customersTable.id, ids) : sql`false`);
    }

    if (filter.customerIds) {
      conditions.push(filter.customerIds.length ? inArray(customersTable.id, filter.customerIds) : sql`false`);
    }
    const scheduleLimited = filter.serviceId || filter.crewId || filter.routeId || filter.scheduledFrom || filter.scheduledTo;
    if (scheduleLimited) {
      const jobConditions = [eq(jobsTable.tenantId, tenantId), isNull(jobsTable.archivedAt)];
      if (filter.serviceId) jobConditions.push(eq(jobsTable.serviceId, filter.serviceId));
      if (filter.crewId) jobConditions.push(eq(jobsTable.crewId, filter.crewId));
      if (filter.routeId) jobConditions.push(eq(jobsTable.routeTemplateId, filter.routeId));
      if (filter.scheduledFrom) jobConditions.push(sql`${jobsTable.scheduledAt} >= ${filter.scheduledFrom}::date`);
      if (filter.scheduledTo) jobConditions.push(sql`${jobsTable.scheduledAt} < (${filter.scheduledTo}::date + interval '1 day')`);
      const matching = await db.selectDistinct({ customerId: jobsTable.customerId }).from(jobsTable).where(and(...jobConditions));
      const ids = matching.map(row => row.customerId).filter((id): id is number => id != null);
      conditions.push(ids.length ? inArray(customersTable.id, ids) : sql`false`);
    }

    if (filter.lastServiceBefore || filter.lastServiceAfter) {
      const jobConditions = [
        eq(jobsTable.tenantId, tenantId),
        eq(jobsTable.status, "completed"),
        isNull(jobsTable.archivedAt),
      ];
      if (filter.lastServiceBefore) jobConditions.push(sql`${jobsTable.completedAt} <= ${filter.lastServiceBefore}::timestamptz`);
      if (filter.lastServiceAfter) jobConditions.push(sql`${jobsTable.completedAt} >= ${filter.lastServiceAfter}::timestamptz`);
      const matchingCustomerIds = await db
        .selectDistinct({ customerId: jobsTable.customerId })
        .from(jobsTable)
        .where(and(...jobConditions));
      const ids = matchingCustomerIds.map(m => m.customerId).filter((id): id is number => id != null);
      conditions.push(ids.length > 0 ? inArray(customersTable.id, ids) : sql`false`);
    }
  }

  if (channel === "sms") {
    conditions.push(sql`${customersTable.phone} IS NOT NULL AND ${customersTable.phone} != ''`);
  } else {
    conditions.push(sql`${customersTable.email} IS NOT NULL AND ${customersTable.email} != ''`);
  }
  if ((options?.purpose ?? "marketing") !== "schedule_change") {
    if (channel === "sms") {
      conditions.push(eq(customersTable.smsOptOut, false));
      conditions.push(sql`COALESCE(${customersTable.receiveTexts}, true) = true`);
    } else {
      conditions.push(eq(customersTable.emailOptOut, false));
      conditions.push(sql`COALESCE(${customersTable.receiveEmails}, true) = true`);
    }
  }

  const rows = await db.select().from(customersTable).where(and(...conditions));
  if (channel !== "email" || !filter.campaignId) return rows;
  const eligible = await Promise.all(rows.map(c => marketingEmailAllowed(tenantId, c.id, filter.campaignId)));
  return rows.filter((_, i) => eligible[i]);
}

function formatBroadcast(b: typeof broadcastsTable.$inferSelect) {
  return {
    ...b,
    photos: publicBroadcastPhotos(b.photos),
    scheduledFor: b.scheduledFor?.toISOString() ?? null,
    sentAt: b.sentAt?.toISOString() ?? null,
    createdAt: b.createdAt.toISOString(),
  };
}

function readPurpose(value: unknown): OutreachPurpose {
  return value === "schedule_change" ? "schedule_change" : "marketing";
}

async function refuseSend(res: { status: (code: number) => { json: (body: unknown) => void } }, tenantId: number, userId: number, purpose: OutreachPurpose): Promise<boolean> {
  const decision = decideOutreachSend(await getCallerRole(tenantId, userId), purpose);
  if (decision.ok) return false;
  res.status(decision.status).json({ error: decision.error });
  return true;
}

export async function resolveProspectiveRecipients(tenantId: number, channel: "sms" | "email") {
  const rows = await db.select().from(prospectivePeopleTable).where(eq(prospectivePeopleTable.tenantId, tenantId));
  return rows.filter(person => {
    if (channel === "sms") return person.receiveTexts && Boolean(person.phone?.trim());
    return person.receiveEmails && Boolean(person.email?.trim());
  });
}

function asPeople(customers: { id: number; name: string; phone: string | null; email: string | null }[]): OutreachPerson[] {
  return customers.map(c => ({ kind: "customer" as const, id: c.id, name: c.name, phone: c.phone, email: c.email }));
}

router.post("/broadcasts/preview", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  const purpose = readPurpose(req.body?.purpose);
  const audience = parseOutreachAudience(req.body?.audience);
  if (await refuseSend(res, tenantId, userId, purpose)) return;

  const { channel, filter } = req.body as { channel: "sms" | "email"; filter: BroadcastFilter };
  if (channel !== "sms" && channel !== "email") { res.status(400).json({ error: "channel must be 'sms' or 'email'" }); return; }
  if (purpose === "schedule_change" && !isCustomerAudience(audience)) {
    res.status(400).json({ error: "Schedule-change notices go to customers." });
    return;
  }

  if (audience === "prospective") {
    const people = await resolveProspectiveRecipients(tenantId, channel);
    res.json({ count: people.length, sample: people.slice(0, 10).map(c => ({ id: c.id, name: c.name, contact: channel === "sms" ? c.phone : c.email })) });
    return;
  }
  const recipients = await resolveRecipients(tenantId, channel, filter ?? {}, { purpose, audience });
  res.json({
    count: recipients.length,
    sample: recipients.slice(0, 10).map(c => ({ id: c.id, name: c.name, contact: channel === "sms" ? c.phone : c.email })),
  });
});

router.post("/broadcasts/send", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  const purpose = readPurpose(req.body?.purpose);
  const audience = parseOutreachAudience(req.body?.audience);
  if (await refuseSend(res, tenantId, userId, purpose)) return;

  const { channel, subject, body, filter, scheduledFor, notInterestedCampaignId, photos: photoInput, sourceBroadcastId } = req.body as {
    channel: "sms" | "email"; subject?: string; body: string; filter: BroadcastFilter; scheduledFor?: string; notInterestedCampaignId?: number;
    photos?: unknown; sourceBroadcastId?: number;
  };
  if (channel !== "sms" && channel !== "email") { res.status(400).json({ error: "channel must be 'sms' or 'email'" }); return; }
  if (!body?.trim()) { res.status(400).json({ error: "body is required" }); return; }
  if (channel === "email" && !subject?.trim()) { res.status(400).json({ error: "subject is required for email broadcasts" }); return; }
  if (purpose === "schedule_change" && !isCustomerAudience(audience)) {
    res.status(400).json({ error: "Schedule-change notices go to customers." });
    return;
  }
  if (channel === "email" && purpose === "marketing" && isCustomerAudience(audience) && (filter?.campaignId || notInterestedCampaignId)) {
    try { await validateCampaignDestination(tenantId, notInterestedCampaignId, filter?.campaignId); }
    catch (error: any) { res.status(400).json({ error: error.message }); return; }
  }

  const schedule = parseScheduledFor(scheduledFor);
  if (!schedule.ok) { res.status(400).json({ error: schedule.error }); return; }
  const scheduledDate = schedule.at;

  const people: OutreachPerson[] = audience === "prospective"
    ? (await resolveProspectiveRecipients(tenantId, channel)).map(person => ({ kind: "prospective", id: person.id, name: person.name, phone: person.phone, email: person.email }))
    : asPeople(await resolveRecipients(tenantId, channel, filter ?? {}, { purpose, audience }));

  let photos = storedBroadcastPhotos([]);
  if (sourceBroadcastId) {
    const [source] = await db.select({ photos: broadcastsTable.photos }).from(broadcastsTable)
      .where(and(eq(broadcastsTable.id, Number(sourceBroadcastId)), eq(broadcastsTable.tenantId, tenantId)));
    photos = storedBroadcastPhotos(source?.photos);
  }
  if (photoInput != null) {
    const stored = await storeBroadcastPhotos(tenantId, photoInput);
    if (!stored.ok) { res.status(stored.status).json({ error: stored.error }); return; }
    photos = stored.photos;
  }

  if (scheduledDate) {
    const [broadcast] = await db.insert(broadcastsTable).values({
      tenantId, channel, subject: subject ?? null, body,
      audience, purpose,
      notInterestedCampaignId: channel === "email" && purpose === "marketing" ? notInterestedCampaignId ?? null : null,
      recipientFilter: filter ?? {}, recipientCount: people.length,
      status: "scheduled", scheduledFor: scheduledDate, createdBy: userId, photos,
    }).returning();
    res.status(201).json(formatBroadcast(broadcast));
    return;
  }

  const [broadcast] = await db.insert(broadcastsTable).values({
    tenantId, channel, subject: subject ?? null, body,
    audience, purpose,
    notInterestedCampaignId: channel === "email" && purpose === "marketing" ? notInterestedCampaignId ?? null : null,
    recipientFilter: filter ?? {}, recipientCount: people.length, photos,
    status: "sending", createdBy: userId,
  }).returning();

  try {
    const result = await deliverBroadcast({
      tenantId, broadcastId: broadcast.id, channel, subject: subject ?? null, body, purpose, people,
      campaignId: filter?.campaignId,
    });
    if (result.failed > 0) {
      await notifyBroadcastFailed(tenantId, broadcast.id, result.sent, result.failed).catch(err =>
        logger.warn({ err, broadcastId: broadcast.id }, "Failed to send broadcast failure notification"),
      );
    }
    const [saved] = await db.select().from(broadcastsTable).where(eq(broadcastsTable.id, broadcast.id));
    res.status(201).json({
      ...formatBroadcast(saved ?? broadcast),
      providerState: result.providerState,
      message: result.message ?? null,
    });
  } catch (err) {
    logger.error({ err, broadcastId: broadcast.id }, "Broadcast dispatch crashed");
    await db.update(broadcastsTable).set({ status: "failed" }).where(eq(broadcastsTable.id, broadcast.id));
    res.status(500).json({ error: "The campaign could not be recorded." });
  }
});

router.get("/broadcasts", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  if (await refuseSend(res, tenantId, userId, "marketing")) return;

  const rows = await db.select().from(broadcastsTable).where(eq(broadcastsTable.tenantId, tenantId)).orderBy(desc(broadcastsTable.createdAt));
  res.json(rows.map(formatBroadcast));
});

router.delete("/broadcasts/:id", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  if (await refuseSend(res, tenantId, userId, "marketing")) return;

  const id = parseInt(req.params.id, 10);
  const [row] = await db.select().from(broadcastsTable).where(and(eq(broadcastsTable.id, id), eq(broadcastsTable.tenantId, tenantId)));
  if (!row) { res.status(404).json({ error: "Not found" }); return; }
  if (row.status !== "scheduled") { res.status(409).json({ error: "Only scheduled broadcasts can be cancelled" }); return; }

  const [updated] = await db.update(broadcastsTable)
    .set({ status: "cancelled" })
    .where(and(eq(broadcastsTable.id, id), eq(broadcastsTable.tenantId, tenantId), eq(broadcastsTable.status, "scheduled")))
    .returning();

  if (!updated) { res.status(409).json({ error: "Broadcast could not be cancelled — it may have already started sending" }); return; }
  res.json(formatBroadcast(updated));
});

router.patch("/broadcasts/:id", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  if (await refuseSend(res, tenantId, userId, "marketing")) return;

  const id = parseInt(req.params.id, 10);
  const [row] = await db.select().from(broadcastsTable).where(and(eq(broadcastsTable.id, id), eq(broadcastsTable.tenantId, tenantId)));
  if (!row) { res.status(404).json({ error: "Not found" }); return; }
  if (row.status !== "scheduled") { res.status(409).json({ error: "Only scheduled broadcasts can be edited" }); return; }

  const { body, subject, scheduledFor } = req.body as { body?: string; subject?: string; scheduledFor?: string };

  const updates: Partial<typeof broadcastsTable.$inferInsert> = {};
  if (row.channel === "email") {
    const destination = req.body.notInterestedCampaignId ?? row.notInterestedCampaignId;
    try { await validateCampaignDestination(tenantId, destination, (row.recipientFilter as BroadcastFilter)?.campaignId); }
    catch (error: any) { res.status(400).json({ error: error.message }); return; }
    updates.notInterestedCampaignId = destination;
  }
  if (body !== undefined) {
    if (!body.trim()) { res.status(400).json({ error: "body cannot be empty" }); return; }
    updates.body = body;
  }
  if (subject !== undefined) {
    if (row.channel === "email" && !subject?.trim()) { res.status(400).json({ error: "subject cannot be empty for email broadcasts" }); return; }
    updates.subject = subject ?? null;
  }
  if (scheduledFor !== undefined) {
    const parsed = parseScheduledFor(scheduledFor);
    if (!parsed.ok || !parsed.at) { res.status(400).json({ error: parsed.ok ? "scheduledFor must be a valid ISO date string" : parsed.error }); return; }
    updates.scheduledFor = parsed.at;
  }

  if (Object.keys(updates).length === 0) { res.status(400).json({ error: "No updatable fields provided" }); return; }

  const [updated] = await db.update(broadcastsTable)
    .set(updates)
    .where(and(eq(broadcastsTable.id, id), eq(broadcastsTable.tenantId, tenantId), eq(broadcastsTable.status, "scheduled")))
    .returning();

  if (!updated) { res.status(409).json({ error: "Broadcast could not be updated — it may have already started sending" }); return; }
  res.json(formatBroadcast(updated));
});

router.get("/broadcasts/:id", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  if (await refuseSend(res, tenantId, userId, "marketing")) return;

  const id = parseInt(req.params.id, 10);
  const [row] = await db.select().from(broadcastsTable).where(and(eq(broadcastsTable.id, id), eq(broadcastsTable.tenantId, tenantId)));
  if (!row) { res.status(404).json({ error: "Not found" }); return; }

  const counts = await broadcastResultCounts(tenantId, id);
  res.json({
    ...formatBroadcast(row),
    ...counts,
    message: row.providerState === "no_provider" ? emptyProviderMessage(row.channel === "sms" ? "sms" : "email") : null,
    recipients: await broadcastRecipientResults(tenantId, id),
  });
});

router.get("/broadcasts/:id/photos/:photoId", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  if (await refuseSend(res, tenantId, userId, "marketing")) return;
  const id = parseInt(req.params.id, 10);
  const photoId = String(req.params.photoId ?? "");
  const [row] = await db.select({ photos: broadcastsTable.photos }).from(broadcastsTable)
    .where(and(eq(broadcastsTable.id, id), eq(broadcastsTable.tenantId, tenantId)));
  const photo = storedBroadcastPhotos(row?.photos).find((item) => item.id === photoId);
  if (!photo) { res.status(404).json({ error: "Photo not found" }); return; }
  const { ObjectStorageService } = await import("../lib/objectStorage");
  const storage = new ObjectStorageService();
  try {
    const objectFile = await storage.getObjectEntityFile(photo.fileKey);
    const response = await storage.downloadObject(objectFile, 0);
    res.status(response.status);
    response.headers.forEach((value, key) => res.setHeader(key, value));
    if (response.body) {
      const { Readable } = await import("node:stream");
      Readable.fromWeb(response.body as ReadableStream<Uint8Array>).pipe(res);
      return;
    }
    res.end();
  } catch {
    res.status(503).json({ error: "Unable to read that photo" });
  }
});

export default router;
