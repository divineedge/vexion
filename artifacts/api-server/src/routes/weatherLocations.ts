import { Router } from "express";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { getTenantId, getUserId } from "../lib/tenantHelper";
import { getCallerRole, isAdminRole } from "../lib/roles";
import { savedWeatherLocations, weatherLocationsInput } from "../lib/weatherLocations";
import { mergeStationApps, publicStationApps, readWeatherSettings, writeStationApps } from "../lib/weatherSettings";
import { isWeatherSource, OUTSIDE_ACCESS_MESSAGE, outsideWeatherAccess } from "../lib/weatherSource";

const router = Router();

async function view(tenantId: number) {
  const settings = await readWeatherSettings(tenantId);
  const outsideAccess = await outsideWeatherAccess();
  return {
    locations: settings?.locations ?? [],
    source: settings?.source ?? "estimated",
    outsideAccess,
    stationApps: publicStationApps(settings?.apps ?? []),
  };
}

router.get("/settings/weather-locations", async (req, res, next) => {
  try {
    const tenantId = getTenantId(req);
    if (!["company_owner", "office_manager", "department_manager", "crew_manager"].includes(await getCallerRole(tenantId, getUserId(req)))) {
      res.status(403).json({ error: "Admin or manager access required." });
      return;
    }
    res.json(await view(tenantId));
  } catch (error) { next(error); }
});

router.put("/settings/weather-locations", async (req, res, next) => {
  try {
    const tenantId = getTenantId(req);
    if (!await isAdminRole(tenantId, getUserId(req))) {
      res.status(403).json({ error: "Company admin access required." });
      return;
    }
    const input = weatherLocationsInput.safeParse({ locations: req.body?.locations });
    if (!input.success) {
      res.status(400).json({ error: input.error.issues[0]?.message ?? "Invalid forecast locations." });
      return;
    }
    const current = await readWeatherSettings(tenantId);
    let source = current?.source ?? "estimated";
    if (req.body?.source !== undefined) {
      if (!isWeatherSource(req.body.source)) {
        res.status(400).json({ error: "Choose estimated weather, combined stations, or weather-station apps." });
        return;
      }
      source = req.body.source;
    }
    if (source === "combined" && !await outsideWeatherAccess()) {
      res.status(400).json({ error: OUTSIDE_ACCESS_MESSAGE });
      return;
    }
    const merged = mergeStationApps(current?.apps ?? [], req.body?.stationApps);
    if ("error" in merged) {
      res.status(400).json({ error: merged.error });
      return;
    }
    await db.execute(sql`UPDATE tenants SET schedule_weather_locations=${JSON.stringify(input.data.locations)}::jsonb, weather_source=${source} WHERE id=${tenantId}`);
    if (req.body?.stationApps !== undefined) await writeStationApps(tenantId, merged);
    res.json({
      locations: savedWeatherLocations(input.data.locations),
      source,
      outsideAccess: await outsideWeatherAccess(),
      stationApps: publicStationApps(req.body?.stationApps !== undefined ? merged : current?.apps ?? []),
    });
  } catch (error) { next(error); }
});

export default router;
