import { and, eq, gt, inArray, isNotNull, sql } from "drizzle-orm";
import {
  chemicalApplicationsTable, db, internalTasksTable, jobsTable, propertiesTable, taskNotificationsTable, usersTable,
} from "@workspace/db";
import { logger } from "./logger";
import { nearestFromApp, type StationReading, type StationResult } from "./stationApps";
import { connectedApps, readWeatherSettings } from "./weatherSettings";
import type { WeatherSourceChoice } from "./weatherSource";

const GRACE_MS = 20 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

export type RainfastDecision = {
  kind: "rain" | "unreachable" | "waiting" | "clear" | "unreported";
  alert: boolean;
  message: string;
  observedAt?: string;
  rainInches?: number;
  stationName?: string;
};

function inWindow(iso: string | null, start: Date, end: Date): boolean {
  if (!iso) return false;
  const time = Date.parse(iso);
  return Number.isFinite(time) && time >= start.getTime() && time < end.getTime();
}

function recorded(reading: StationReading, start: Date, end: Date): { at: string; inches?: number } | null {
  if (reading.rainRateInPerHour != null && reading.rainRateInPerHour > 0 && inWindow(reading.observedAt, start, end)) {
    return { at: reading.observedAt, inches: reading.rainRateInPerHour };
  }
  if (inWindow(reading.lastRainAt, start, end)) return { at: reading.lastRainAt! };
  const observed = Date.parse(reading.observedAt);
  if (
    reading.rainLastHourIn != null && reading.rainLastHourIn > 0
    && inWindow(reading.observedAt, start, end)
    && Number.isFinite(observed) && observed - HOUR_MS >= start.getTime()
  ) {
    return { at: reading.observedAt, inches: reading.rainLastHourIn };
  }
  return null;
}

export function shouldWatchStations(source: WeatherSourceChoice, connectedCount: number): boolean {
  return connectedCount > 0 && (source === "stations" || source === "combined");
}

export function decideRainfast(input: {
  windowStart: Date;
  windowEnd: Date;
  now: Date;
  results: StationResult[];
}): RainfastDecision {
  const closed = input.now.getTime() > input.windowEnd.getTime();
  if (input.results.length === 0) {
    const message = "The station could not be reached. Rain was not confirmed, and no reapplication alert was sent.";
    return closed ? { kind: "unreachable", alert: false, message } : { kind: "waiting", alert: false, message };
  }
  const reached = input.results.flatMap(result => result.ok ? [result.reading] : []);
  const missed = input.results.filter(result => !result.ok);
  for (const reading of reached) {
    const rain = recorded(reading, input.windowStart, input.windowEnd);
    if (!rain) continue;
    const amount = rain.inches != null ? `${rain.inches} in of rain` : "rain";
    return {
      kind: "rain",
      alert: true,
      observedAt: rain.at,
      rainInches: rain.inches,
      stationName: `${reading.appName} · ${reading.stationName}`,
      message: `${reading.appName} · ${reading.stationName} recorded ${amount} at ${rain.at}, before the rainfast timer ended. The chemical was not rain-fast and may need another application.`,
    };
  }
  const missedText = missed.map(result => result.message).join(" ");
  if (reached.length === 0) {
    const message = `${missedText || "The station could not be reached."} Rain was not confirmed, and no reapplication alert was sent.`;
    return closed ? { kind: "unreachable", alert: false, message } : { kind: "waiting", alert: false, message };
  }
  const reported = reached.some(reading => reading.rainRateInPerHour != null || reading.rainLastHourIn != null || reading.lastRainAt != null);
  if (!reported) {
    const message = `${reached[0].appName} did not report rain.${missedText ? ` ${missedText}` : ""}`;
    return closed ? { kind: "unreported", alert: false, message } : { kind: "waiting", alert: false, message };
  }
  if (!closed) {
    return {
      kind: "waiting",
      alert: false,
      message: `No rain recorded yet.${missedText ? ` ${missedText}` : ""}`.trim(),
    };
  }
  return {
    kind: "clear",
    alert: false,
    message: `No rain was recorded before the rainfast timer ended.${missedText ? ` ${missedText}` : ""}`,
  };
}

type WatchRow = {
  status?: string;
  alertedAt?: string;
};

export async function companyUsesLiveStations(tenantId: number): Promise<boolean> {
  const settings = await readWeatherSettings(tenantId);
  return !!settings && shouldWatchStations(settings.source, connectedApps(settings.apps).length);
}

export async function watchRainfastWindows(now = new Date()): Promise<void> {
  const rows = await db.select({
    id: chemicalApplicationsTable.id,
    tenantId: chemicalApplicationsTable.tenantId,
    jobId: chemicalApplicationsTable.jobId,
    appliedAt: chemicalApplicationsTable.appliedAt,
    rainfastUntil: chemicalApplicationsTable.rainfastUntil,
    productName: chemicalApplicationsTable.productName,
    mixtureName: chemicalApplicationsTable.mixtureName,
    applicatorId: chemicalApplicationsTable.applicatorId,
    rainfastWatch: chemicalApplicationsTable.rainfastWatch,
    lat: propertiesTable.lat,
    lng: propertiesTable.lng,
    jobTitle: jobsTable.title,
  }).from(chemicalApplicationsTable)
    .leftJoin(jobsTable, eq(jobsTable.id, chemicalApplicationsTable.jobId))
    .leftJoin(propertiesTable, eq(propertiesTable.id, jobsTable.propertyId))
    .where(and(
      isNotNull(chemicalApplicationsTable.rainfastUntil),
      gt(chemicalApplicationsTable.rainfastUntil, new Date(now.getTime() - GRACE_MS)),
    ));

  const settingsCache = new Map<number, Awaited<ReturnType<typeof readWeatherSettings>>>();
  for (const row of rows) {
    const watch = row.rainfastWatch && typeof row.rainfastWatch === "object" ? row.rainfastWatch as WatchRow : {};
    if (watch.status === "rain" || watch.status === "clear" || watch.status === "unreachable" || watch.alertedAt) continue;
    if (!row.rainfastUntil) continue;
    let settings = settingsCache.get(row.tenantId);
    if (settings === undefined) {
      settings = await readWeatherSettings(row.tenantId);
      settingsCache.set(row.tenantId, settings);
    }
    const apps = settings ? connectedApps(settings.apps) : [];
    if (!settings || !shouldWatchStations(settings.source, apps.length)) continue;
    let results: StationResult[];
    if (row.lat == null || row.lng == null) {
      results = [{ ok: false, appId: "station", appName: "Weather station", unreachable: true, message: "The application has no map location, so the station could not be reached." }];
    } else {
      results = await Promise.all(apps.map(app => nearestFromApp(app, row.lat!, row.lng!)));
    }
    const decision = decideRainfast({
      windowStart: row.appliedAt,
      windowEnd: row.rainfastUntil,
      now,
      results,
    });
    let alertedAt = watch.alertedAt;
    if (decision.alert && !alertedAt) {
      alertedAt = await alertOffice(row, decision) ?? undefined;
    }
    await db.update(chemicalApplicationsTable).set({
      rainfastWatch: {
        status: decision.kind === "waiting" ? "watching" : decision.kind,
        message: decision.message,
        checkedAt: now.toISOString(),
        alertedAt: alertedAt ?? null,
        stationName: decision.stationName ?? null,
        observedAt: decision.observedAt ?? null,
        rainInches: decision.rainInches ?? null,
      },
    }).where(eq(chemicalApplicationsTable.id, row.id));
  }
}

async function alertOffice(row: {
  id: number;
  tenantId: number;
  jobId: number | null;
  productName: string | null;
  mixtureName: string | null;
  applicatorId: number | null;
  jobTitle: string | null;
}, decision: RainfastDecision): Promise<string | null> {
  const chemical = row.productName ?? row.mixtureName ?? "The chemical";
  const title = "Chemical was not rain-fast and may need another application";
  const description = `${decision.message}\n\n${chemical} on job #${row.jobId ?? "?"} "${row.jobTitle ?? "Job"}".`;
  const [owner] = await db.select({ id: usersTable.id }).from(usersTable).where(and(
    eq(usersTable.tenantId, row.tenantId),
    eq(usersTable.isActive, true),
    sql`${usersTable.role} in ('company_owner', 'office_manager')`,
  )).limit(1);
  const createdById = row.applicatorId ?? owner?.id;
  if (!createdById) {
    logger.warn({ applicationId: row.id }, "Rain was recorded but no office user was available to receive the alert");
    return null;
  }
  try {
    const [task] = await db.insert(internalTasksTable).values({
      tenantId: row.tenantId,
      title,
      description,
      taskType: "custom",
      createdById,
      assignedToRole: "office_manager",
      priority: "high",
      status: "open",
      contextType: row.jobId ? "job" : null,
      contextId: row.jobId,
      idempotencyKey: `rainfast-recorded-${row.id}`,
    }).returning({ id: internalTasksTable.id });
    const office = await db.select({ id: usersTable.id }).from(usersTable).where(and(
      eq(usersTable.tenantId, row.tenantId),
      eq(usersTable.isActive, true),
      inArray(usersTable.role, ["company_owner", "office_manager", "department_manager"]),
    ));
    if (task && office.length > 0) {
      await db.insert(taskNotificationsTable).values(office.map(user => ({
        tenantId: row.tenantId,
        recipientUserId: user.id,
        taskId: task.id,
        type: "assigned",
        message: title,
      })));
    }
    return new Date().toISOString();
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (!/duplicate|unique/i.test(message)) logger.warn({ err: error, applicationId: row.id }, "Rainfast alert was not created");
    return /duplicate|unique/i.test(message) ? new Date().toISOString() : null;
  }
}

export function startRainfastWatch() {
  const run = () => void watchRainfastWindows().catch(error => logger.warn({ err: error }, "Rainfast station watch failed"));
  run();
  setInterval(run, 15 * 60 * 1000).unref();
}
