/**
 * Yearly waitlist jobs stay on the existing jobs table.
 * After this year's occurrence is finished, the next season is placed back on the waitlist.
 */

import { db, jobsTable, tenantsTable } from "@workspace/db";
import { and, eq, isNotNull, isNull, or } from "drizzle-orm";
import { logger } from "./logger";
import { calendarDateInZone, nextYearlyWindowAfter, yearlyWindowForDate } from "./waitlistDates";

const OPEN_STATUSES = ["waitlist", "scheduled", "in_progress"];

type YearlyJob = typeof jobsTable.$inferSelect;

export function seriesIdFor(job: { id: number; waitlistSeriesId: number | null }): number {
  return job.waitlistSeriesId ?? job.id;
}

export async function ensureYearlyWaitlistOccurrence(job: YearlyJob, now = new Date()): Promise<YearlyJob | null> {
  if (!job.waitlistRecursYearly || !job.waitlistWindowStart || !job.waitlistWindowEnd) return null;
  const seriesId = seriesIdFor(job);
  const seriesJobs = await db
    .select()
    .from(jobsTable)
    .where(and(
      eq(jobsTable.tenantId, job.tenantId),
      isNull(jobsTable.archivedAt),
      or(eq(jobsTable.id, seriesId), eq(jobsTable.waitlistSeriesId, seriesId)),
    ));
  if (seriesJobs.some(row => OPEN_STATUSES.includes(row.status))) return null;

  const finished = seriesJobs
    .filter(row => row.status === "completed" || row.status === "cancelled")
    .sort((a, b) => (b.completedAt?.getTime() ?? b.updatedAt.getTime()) - (a.completedAt?.getTime() ?? a.updatedAt.getTime()))[0] ?? job;
  const template = [...seriesJobs].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime()).find(row => row.waitlistWindowStart && row.waitlistWindowEnd) ?? job;
  if (!template.waitlistWindowStart || !template.waitlistWindowEnd) return null;

  const [tenant] = await db.select({ timezone: tenantsTable.timezone }).from(tenantsTable).where(eq(tenantsTable.id, job.tenantId));
  const today = calendarDateInZone(now, tenant?.timezone || "UTC");
  const afterDate = finished.waitlistDeadline || (finished.completedAt ? calendarDateInZone(finished.completedAt, tenant?.timezone || "UTC") : today);
  const window = seriesJobs.length === 0
    ? yearlyWindowForDate(template.waitlistWindowStart, template.waitlistWindowEnd, today)
    : nextYearlyWindowAfter(template.waitlistWindowStart, template.waitlistWindowEnd, afterDate);

  const [created] = await db.insert(jobsTable).values({
    tenantId: template.tenantId,
    title: template.title,
    description: template.description,
    status: "waitlist",
    priority: template.priority,
    customerId: template.customerId,
    propertyId: template.propertyId,
    serviceId: template.serviceId,
    scheduledAt: now,
    estimatedDuration: template.estimatedDuration,
    totalAmount: template.totalAmount,
    invoiceFrequency: template.invoiceFrequency,
    lineItems: template.lineItems,
    source: template.source,
    waitlistDeadline: window.deadline,
    waitlistCompleteAfter: window.completeAfter,
    waitlistRemindDaysBefore: template.waitlistRemindDaysBefore ?? 1,
    waitlistReminderSentOn: null,
    waitlistRecursYearly: true,
    waitlistWindowStart: template.waitlistWindowStart,
    waitlistWindowEnd: template.waitlistWindowEnd,
    waitlistSeriesId: seriesId,
  }).returning();
  return created ?? null;
}

export async function processYearlyWaitlistJobs(now = new Date()): Promise<number> {
  const yearly = await db
    .select()
    .from(jobsTable)
    .where(and(
      eq(jobsTable.waitlistRecursYearly, true),
      isNotNull(jobsTable.waitlistWindowStart),
      isNotNull(jobsTable.waitlistWindowEnd),
      isNull(jobsTable.archivedAt),
    ));
  const seen = new Set<string>();
  let created = 0;
  for (const job of yearly) {
    const key = `${job.tenantId}:${seriesIdFor(job)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const next = await ensureYearlyWaitlistOccurrence(job, now);
    if (next) created += 1;
  }
  return created;
}

let started = false;
export function startYearlyWaitlistScheduler() {
  if (started) return;
  started = true;
  logger.info("Starting yearly waitlist scheduler (runs every 15 minutes)");
  void processYearlyWaitlistJobs().catch(err => logger.error({ err }, "Yearly waitlist scheduler error"));
  const interval = setInterval(() => {
    void processYearlyWaitlistJobs().catch(err => logger.error({ err }, "Yearly waitlist scheduler error"));
  }, 15 * 60 * 1000);
  interval.unref();
}
