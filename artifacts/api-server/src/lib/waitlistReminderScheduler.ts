/**
 * Waitlist deadline reminders for office staff.
 * Runs after schema installation. Claims each reminder once per job.
 */

import { db, jobsTable, tenantsTable, usersTable, taskNotificationsTable } from "@workspace/db";
import { and, eq, isNotNull, isNull, inArray } from "drizzle-orm";
import { logger } from "./logger";
import { calendarDateInZone, waitlistReminderDue } from "./waitlistDates";

const OFFICE_ROLES = ["company_owner", "office_manager", "department_manager", "crew_manager"];

export async function processWaitlistReminders(now = new Date()): Promise<number> {
  const jobs = await db
    .select({
      id: jobsTable.id,
      tenantId: jobsTable.tenantId,
      title: jobsTable.title,
      waitlistDeadline: jobsTable.waitlistDeadline,
      waitlistRemindDaysBefore: jobsTable.waitlistRemindDaysBefore,
      waitlistReminderSentOn: jobsTable.waitlistReminderSentOn,
    })
    .from(jobsTable)
    .where(and(
      eq(jobsTable.status, "waitlist"),
      isNull(jobsTable.archivedAt),
      isNotNull(jobsTable.waitlistDeadline),
      isNotNull(jobsTable.waitlistRemindDaysBefore),
      isNull(jobsTable.waitlistReminderSentOn),
    ));

  if (jobs.length === 0) return 0;

  const tenantIds = [...new Set(jobs.map(job => job.tenantId))];
  const tenants = await db
    .select({ id: tenantsTable.id, timezone: tenantsTable.timezone })
    .from(tenantsTable)
    .where(inArray(tenantsTable.id, tenantIds));
  const timezoneByTenant = new Map(tenants.map(tenant => [tenant.id, tenant.timezone || "UTC"]));

  let sent = 0;
  for (const job of jobs) {
    const deadline = job.waitlistDeadline;
    const remindDays = job.waitlistRemindDaysBefore;
    if (!deadline || remindDays == null) continue;
    const today = calendarDateInZone(now, timezoneByTenant.get(job.tenantId) ?? "UTC");
    if (!waitlistReminderDue(deadline, remindDays, today)) continue;

    const claimed = await db
      .update(jobsTable)
      .set({ waitlistReminderSentOn: today })
      .where(and(
        eq(jobsTable.id, job.id),
        eq(jobsTable.tenantId, job.tenantId),
        eq(jobsTable.status, "waitlist"),
        isNull(jobsTable.waitlistReminderSentOn),
      ))
      .returning({ id: jobsTable.id });
    if (claimed.length === 0) continue;

    const office = await db
      .select({ id: usersTable.id })
      .from(usersTable)
      .where(and(
        eq(usersTable.tenantId, job.tenantId),
        eq(usersTable.isActive, true),
        inArray(usersTable.role, OFFICE_ROLES),
      ));
    if (office.length > 0) {
      await db.insert(taskNotificationsTable).values(office.map(user => ({
        tenantId: job.tenantId,
        recipientUserId: user.id,
        taskId: null,
        type: "waitlist_deadline",
        message: `Waitlist job "${job.title}" is due by ${deadline}.`,
        linkPath: `/waitlist?jobId=${job.id}`,
        isRead: false,
      })));
    }
    sent += 1;
  }
  return sent;
}

let started = false;
export function startWaitlistReminderScheduler() {
  if (started) return;
  started = true;
  logger.info("Starting waitlist reminder scheduler (runs every 15 minutes)");
  void processWaitlistReminders().catch(err => logger.error({ err }, "Waitlist reminder scheduler error"));
  const interval = setInterval(() => {
    void processWaitlistReminders().catch(err => logger.error({ err }, "Waitlist reminder scheduler error"));
  }, 15 * 60 * 1000);
  interval.unref();
}
