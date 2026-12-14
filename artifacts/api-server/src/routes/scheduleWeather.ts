import { Router, type IRouter } from "express";
import { and, eq } from "drizzle-orm";
import { db, propertiesTable, tenantsTable, usersTable } from "@workspace/db";
import { GetScheduleWeatherQueryParams, GetScheduleWeatherResponse } from "@workspace/api-zod";
import { getTenantId, getUserId } from "../lib/tenantHelper";
import { loadScheduleForecast } from "../lib/scheduleWeather";
import { normalizeForecastView, readForecastView, writeForecastView } from "../lib/scheduleForecastView";
import { savedWeatherLocations,resolveWeatherTown } from "../lib/weatherLocations";
import { scheduleReadingForChoice } from "../lib/applicationWeather";
import { connectedApps, readWeatherSettings } from "../lib/weatherSettings";
import { outsideWeatherAccess } from "../lib/weatherSource";

const router: IRouter = Router();
const forecastRoles = new Set(["company_owner", "office_manager", "department_manager", "crew_manager"]);

router.get("/schedule/forecast-view", async (req, res): Promise<void> => {
  res.setHeader("Cache-Control", "private, no-store");
  res.json(await readForecastView(getTenantId(req), getUserId(req)));
});

router.put("/schedule/forecast-view", async (req, res): Promise<void> => {
  const view = normalizeForecastView(req.body);
  if (!view) {
    res.status(400).json({ error: "Choose the forecast hours and the days to minimize." });
    return;
  }
  res.json(await writeForecastView(getTenantId(req), getUserId(req), view));
});

router.get("/schedule/weather", async (req, res): Promise<void> => {
  res.setHeader("Cache-Control", "private, no-store");
  const tenantId = getTenantId(req);
  const [user] = await db.select({ role: usersTable.role }).from(usersTable).where(and(
    eq(usersTable.id, getUserId(req)), eq(usersTable.tenantId, tenantId), eq(usersTable.isActive, true),
  ));
  if (!user || !forecastRoles.has(user.role)) {
    res.status(403).json({ error: "Only company admins and managers can view the scheduling forecast." }); return;
  }
  const settings = await readWeatherSettings(tenantId);
  if (settings && settings.source !== "estimated") {
    const params = GetScheduleWeatherQueryParams.safeParse(req.query);
    const chosen = params.success && params.data.locationId
      ? settings.locations.find(location => location.id === params.data.locationId) ?? settings.locations[0]
      : settings.locations[0];
    try {
      const towns = [];
      for (const location of settings.locations) {
        try {
          const coords = await resolveWeatherTown(location.query, settings.state);
          towns.push({ ...coords, label: location.label });
        } catch { /* a town that cannot be resolved is left out */ }
      }
      const center = chosen ? towns.find(town => town.label === chosen.label) ?? towns[0] ?? null : towns[0] ?? null;
      const reading = await scheduleReadingForChoice({
        choice: settings.source,
        outsideAccess: await outsideWeatherAccess(),
        timezone: settings.timezone,
        center,
        towns,
        apps: connectedApps(settings.apps),
        loadForecast: location => loadScheduleForecast({
          tenantId, propertyId: null, address: location.label, lat: location.lat, lng: location.lng, timezone: settings.timezone,
        }),
      });
      res.json(GetScheduleWeatherResponse.parse(reading));
    } catch (error) {
      req.log?.warn({ errorType: (error as Error).name }, "Chosen forecast unavailable");
      res.status(503).json({ error: error instanceof Error ? error.message : "Forecast unavailable. The crew schedule remains available." });
    }
    return;
  }
  const params = GetScheduleWeatherQueryParams.safeParse(req.query);
  if(params.success && params.data.locationId){
    const [tenant]=await db.select({locations:tenantsTable.scheduleWeatherLocations,timezone:tenantsTable.timezone,state:tenantsTable.businessState})
      .from(tenantsTable).where(eq(tenantsTable.id,tenantId));
    const location=savedWeatherLocations(tenant?.locations).find(x=>x.id===params.data.locationId);
    if(!location){res.status(404).json({error:"Choose a saved company forecast town or ZIP code."});return;}
    try{
      const coords=await resolveWeatherTown(location.query,tenant?.state);
      const forecast=await loadScheduleForecast({tenantId,propertyId:null,address:location.label,...coords,timezone:tenant!.timezone});
      res.json(GetScheduleWeatherResponse.parse(forecast));
    }catch(error){
      req.log?.warn({errorType:(error as Error).name},"Town forecast unavailable");
      res.status(503).json({error:error instanceof Error?error.message:"Forecast unavailable. The crew schedule remains available."});
    }
    return;
  }
  if (!params.success || params.data.propertyId==null || !Number.isSafeInteger(params.data.propertyId)) {
    res.status(400).json({ error: "Choose a valid property for the weather forecast." }); return;
  }
  const [property] = await db.select({
    lat: propertiesTable.lat, lng: propertiesTable.lng, address: propertiesTable.address,
    city: propertiesTable.city, state: propertiesTable.state, timezone: tenantsTable.timezone,
  }).from(propertiesTable)
    .innerJoin(tenantsTable, eq(tenantsTable.id, propertiesTable.tenantId))
    .where(and(eq(propertiesTable.id, params.data.propertyId), eq(propertiesTable.tenantId, tenantId)));
  if (!property) {
    res.status(404).json({ error: "Property not found." }); return;
  }
  if (property.lat == null || property.lng == null || !Number.isFinite(property.lat) || !Number.isFinite(property.lng)
    || Math.abs(property.lat) > 90 || Math.abs(property.lng) > 180) {
    res.status(422).json({ error: "Set this property's map pin before loading its forecast." }); return;
  }
  try {
    const forecast = await loadScheduleForecast({
      tenantId, propertyId: params.data.propertyId, lat: property.lat, lng: property.lng,
      address: [property.address, property.city, property.state].filter(Boolean).join(", "),
      timezone: property.timezone,
    });
    res.json(GetScheduleWeatherResponse.parse(forecast));
  } catch (err) {
    req.log?.warn({ err }, "Scheduling forecast unavailable");
    res.status(503).json({ error: "The weather forecast is unavailable right now. Retry shortly; the crew schedule is still available." });
  }
});

export default router;
