import { distanceMiles } from "./weatherSource";

export type StationField = { name: "applicationKey" | "apiKey" | "token" | "apiSecret"; label: string };

export type StationAppCatalogItem = {
  id: string;
  name: string;
  fields: StationField[];
};

export const STATION_APPS: StationAppCatalogItem[] = [
  { id: "ambient", name: "Ambient Weather", fields: [{ name: "applicationKey", label: "Application key" }, { name: "apiKey", label: "API key" }] },
  { id: "wunderground", name: "Weather Underground", fields: [{ name: "apiKey", label: "API key" }] },
  { id: "tempest", name: "WeatherFlow Tempest", fields: [{ name: "token", label: "Personal access token" }] },
  { id: "ecowitt", name: "Ecowitt", fields: [{ name: "applicationKey", label: "Application key" }, { name: "apiKey", label: "API key" }] },
  { id: "davis", name: "Davis WeatherLink", fields: [{ name: "apiKey", label: "API key" }, { name: "apiSecret", label: "API secret" }] },
];

export type StationCredentials = {
  id: string;
  applicationKey?: string;
  apiKey?: string;
  token?: string;
  apiSecret?: string;
};

export type StationReading = {
  appId: string;
  appName: string;
  stationId: string;
  stationName: string;
  lat: number;
  lng: number;
  distanceMiles: number;
  observedAt: string;
  temperatureF: number | null;
  windMph: number | null;
  windDirectionDeg: number | null;
  humidityPct: number | null;
  /** Instant rain rate, inches per hour. Null when the station did not report it. */
  rainRateInPerHour: number | null;
  /** Rain accumulated in the hour ending at observedAt, inches. Null when not reported. */
  rainLastHourIn: number | null;
  /** Ambient's recorded time of the last hourlyrainin above zero. */
  lastRainAt: string | null;
};

export type StationResult =
  | { ok: true; reading: StationReading }
  | { ok: false; appId: string; appName: string; unreachable: boolean; message: string };

const HOUR_MS = 60 * 60 * 1000;

function finite(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }
  return null;
}

function appName(id: string): string {
  return STATION_APPS.find(app => app.id === id)?.name ?? id;
}

function fail(id: string, unreachable: boolean, message: string): StationResult {
  return { ok: false, appId: id, appName: appName(id), unreachable, message };
}

async function readJson(fetcher: typeof fetch, url: string, init?: RequestInit): Promise<unknown> {
  const response = await fetcher(url, { ...init, signal: AbortSignal.timeout(10000), cache: "no-store" });
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
}

function coords(lat: unknown, lng: unknown): { lat: number; lng: number } | null {
  const latitude = finite(lat);
  const longitude = finite(lng);
  if (latitude == null || longitude == null || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  return { lat: latitude, lng: longitude };
}

type Place = { id: string; name: string; lat: number; lng: number; distanceMiles: number };

function nearestPlace(places: Place[]): Place | null {
  return places.reduce<Place | null>((best, place) => !best || place.distanceMiles < best.distanceMiles ? place : best, null);
}

function inches(value: number | null, unit: string | null): number | null {
  if (value == null || value < 0 || !unit) return null;
  const text = unit.toLowerCase();
  if (text.includes("mm")) return Math.round((value / 25.4) * 1000) / 1000;
  if (text.includes("in")) return value;
  return null;
}

function isoFromEpoch(value: unknown, seconds = false): string | null {
  const number = finite(value);
  if (number == null) return null;
  const ms = seconds ? number * 1000 : number;
  const date = new Date(ms);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function cToF(celsius: number): number {
  return Math.round(((celsius * 9) / 5 + 32) * 10) / 10;
}

function msToMph(metersPerSecond: number): number {
  return Math.round(metersPerSecond * 2.2369362920544 * 10) / 10;
}

function readingBase(appId: string, place: Place, observedAt: string): StationReading {
  return {
    appId,
    appName: appName(appId),
    stationId: place.id,
    stationName: place.name,
    lat: place.lat,
    lng: place.lng,
    distanceMiles: place.distanceMiles,
    observedAt,
    temperatureF: null,
    windMph: null,
    windDirectionDeg: null,
    humidityPct: null,
    rainRateInPerHour: null,
    rainLastHourIn: null,
    lastRainAt: null,
  };
}

export async function nearestAmbient(credentials: StationCredentials, lat: number, lng: number, fetcher: typeof fetch): Promise<StationResult> {
  if (!credentials.applicationKey || !credentials.apiKey) return fail("ambient", false, "Ambient Weather needs an application key and an API key.");
  let devices: unknown;
  try {
    const url = new URL("https://rt.ambientweather.net/v1/devices");
    url.searchParams.set("applicationKey", credentials.applicationKey);
    url.searchParams.set("apiKey", credentials.apiKey);
    devices = await readJson(fetcher, url.toString());
  } catch {
    return fail("ambient", true, "Ambient Weather could not be reached.");
  }
  if (!Array.isArray(devices) || devices.length === 0) return fail("ambient", false, "Ambient Weather did not return a station.");
  const places: Array<Place & { last: Record<string, unknown> }> = [];
  for (const device of devices) {
    if (!device || typeof device !== "object") continue;
    const row = device as { macAddress?: unknown; info?: { name?: unknown; coords?: { coords?: { lat?: unknown; lon?: unknown }; geo?: { coordinates?: unknown } } }; lastData?: unknown };
    const point = coords(row.info?.coords?.coords?.lat, row.info?.coords?.coords?.lon)
      ?? (() => {
        const geo = row.info?.coords?.geo?.coordinates;
        return Array.isArray(geo) ? coords(geo[1], geo[0]) : null;
      })();
    if (!point || typeof row.macAddress !== "string") continue;
    const last = row.lastData && typeof row.lastData === "object" ? row.lastData as Record<string, unknown> : null;
    if (!last) continue;
    places.push({
      id: row.macAddress,
      name: typeof row.info?.name === "string" && row.info.name.trim() ? row.info.name.trim() : "Ambient Weather station",
      ...point,
      distanceMiles: distanceMiles(lat, lng, point.lat, point.lng),
      last,
    });
  }
  const nearest = nearestPlace(places);
  if (!nearest) return fail("ambient", false, "Ambient Weather did not report a station location.");
  const chosen = places.find(place => place.id === nearest.id)!;
  const observedAt = typeof chosen.last.date === "string" && !Number.isNaN(Date.parse(chosen.last.date))
    ? new Date(chosen.last.date).toISOString()
    : isoFromEpoch(chosen.last.dateutc);
  if (!observedAt) return fail("ambient", false, "Ambient Weather did not report when its nearest station was read.");
  const lastRain = typeof chosen.last.lastRain === "string" && !Number.isNaN(Date.parse(chosen.last.lastRain))
    ? new Date(chosen.last.lastRain).toISOString()
    : null;
  return {
    ok: true,
    reading: {
      ...readingBase("ambient", nearest, observedAt),
      temperatureF: finite(chosen.last.tempf),
      windMph: finite(chosen.last.windspeedmph),
      windDirectionDeg: finite(chosen.last.winddir),
      humidityPct: finite(chosen.last.humidity),
      rainRateInPerHour: finite(chosen.last.hourlyrainin),
      lastRainAt: lastRain,
    },
  };
}

export async function nearestWeatherUnderground(credentials: StationCredentials, lat: number, lng: number, fetcher: typeof fetch): Promise<StationResult> {
  if (!credentials.apiKey) return fail("wunderground", false, "Weather Underground needs an API key.");
  let listed: unknown;
  try {
    const url = new URL("https://api.weather.com/v3/location/near");
    url.searchParams.set("geocode", `${lat},${lng}`);
    url.searchParams.set("product", "pws");
    url.searchParams.set("format", "json");
    url.searchParams.set("apiKey", credentials.apiKey);
    listed = await readJson(fetcher, url.toString());
  } catch {
    return fail("wunderground", true, "Weather Underground could not be reached.");
  }
  const location = listed && typeof listed === "object" ? (listed as { location?: Record<string, unknown> }).location : null;
  if (!location) return fail("wunderground", false, "Weather Underground did not return a station.");
  const asList = <T,>(value: T | T[] | undefined | null): T[] => value == null ? [] : Array.isArray(value) ? value : [value];
  const ids = asList(location.stationId as string | string[]);
  const names = asList(location.stationName as string | string[]);
  const lats = asList(location.latitude as number | number[]);
  const lngs = asList(location.longitude as number | number[]);
  const places: Place[] = [];
  for (let index = 0; index < ids.length; index += 1) {
    const point = coords(lats[index], lngs[index]);
    const id = ids[index];
    if (!point || typeof id !== "string" || !id) continue;
    places.push({
      id,
      name: typeof names[index] === "string" && names[index].trim() ? names[index].trim() : id,
      ...point,
      distanceMiles: distanceMiles(lat, lng, point.lat, point.lng),
    });
  }
  const nearest = nearestPlace(places);
  if (!nearest) return fail("wunderground", false, "Weather Underground did not report a station location.");
  let current: unknown;
  try {
    const url = new URL("https://api.weather.com/v2/pws/observations/current");
    url.searchParams.set("stationId", nearest.id);
    url.searchParams.set("format", "json");
    url.searchParams.set("units", "e");
    url.searchParams.set("apiKey", credentials.apiKey);
    current = await readJson(fetcher, url.toString());
  } catch {
    return fail("wunderground", true, "Weather Underground could not be reached.");
  }
  const observation = current && typeof current === "object"
    ? (current as { observations?: Array<Record<string, unknown>> }).observations?.[0]
    : null;
  if (!observation) return fail("wunderground", false, "Weather Underground did not report a current reading for the nearest station.");
  const observedAt = typeof observation.obsTimeUtc === "string" && !Number.isNaN(Date.parse(observation.obsTimeUtc))
    ? new Date(observation.obsTimeUtc).toISOString()
    : null;
  if (!observedAt) return fail("wunderground", false, "Weather Underground did not report when its nearest station was read.");
  const imperial = observation.imperial && typeof observation.imperial === "object" ? observation.imperial as Record<string, unknown> : {};
  return {
    ok: true,
    reading: {
      ...readingBase("wunderground", nearest, observedAt),
      temperatureF: finite(imperial.temp),
      windMph: finite(imperial.windSpeed),
      windDirectionDeg: finite(observation.winddir),
      humidityPct: finite(observation.humidity),
      rainRateInPerHour: finite(imperial.precipRate),
    },
  };
}

export async function nearestTempest(credentials: StationCredentials, lat: number, lng: number, fetcher: typeof fetch): Promise<StationResult> {
  if (!credentials.token) return fail("tempest", false, "WeatherFlow Tempest needs a personal access token.");
  let listed: unknown;
  try {
    const url = new URL("https://swd.weatherflow.com/swd/rest/stations");
    url.searchParams.set("token", credentials.token);
    listed = await readJson(fetcher, url.toString());
  } catch {
    return fail("tempest", true, "WeatherFlow Tempest could not be reached.");
  }
  const stations = listed && typeof listed === "object" ? (listed as { stations?: unknown }).stations : null;
  if (!Array.isArray(stations) || stations.length === 0) return fail("tempest", false, "WeatherFlow Tempest did not return a station.");
  const places: Place[] = [];
  for (const station of stations) {
    if (!station || typeof station !== "object") continue;
    const row = station as { station_id?: unknown; name?: unknown; station_name?: unknown; latitude?: unknown; longitude?: unknown };
    const point = coords(row.latitude, row.longitude);
    const id = finite(row.station_id);
    if (!point || id == null) continue;
    const name = typeof row.name === "string" && row.name.trim() ? row.name.trim()
      : typeof row.station_name === "string" && row.station_name.trim() ? row.station_name.trim()
      : "Tempest station";
    places.push({ id: String(id), name, ...point, distanceMiles: distanceMiles(lat, lng, point.lat, point.lng) });
  }
  const nearest = nearestPlace(places);
  if (!nearest) return fail("tempest", false, "WeatherFlow Tempest did not report a station location.");
  let current: unknown;
  try {
    const url = new URL(`https://swd.weatherflow.com/swd/rest/observations/station/${nearest.id}`);
    url.searchParams.set("token", credentials.token);
    current = await readJson(fetcher, url.toString());
  } catch {
    return fail("tempest", true, "WeatherFlow Tempest could not be reached.");
  }
  const obs = current && typeof current === "object" ? (current as { obs?: unknown }).obs : null;
  const latest = Array.isArray(obs) ? obs[0] : null;
  if (!latest || typeof latest !== "object" || Array.isArray(latest)) {
    return fail("tempest", false, "WeatherFlow Tempest did not report a current reading for the nearest station.");
  }
  const row = latest as Record<string, unknown>;
  const observedAt = isoFromEpoch(row.timestamp, true);
  if (!observedAt) return fail("tempest", false, "WeatherFlow Tempest did not report when its nearest station was read.");
  const temperature = finite(row.air_temperature);
  const wind = finite(row.wind_avg);
  const rainMm = finite(row.precip_accum_last_1hr);
  return {
    ok: true,
    reading: {
      ...readingBase("tempest", nearest, observedAt),
      temperatureF: temperature == null ? null : cToF(temperature),
      windMph: wind == null ? null : msToMph(wind),
      windDirectionDeg: finite(row.wind_direction),
      humidityPct: finite(row.relative_humidity),
      rainLastHourIn: rainMm == null || rainMm < 0 ? null : Math.round((rainMm / 25.4) * 1000) / 1000,
    },
  };
}

function ecoPoint(node: unknown): { value: number | null; unit: string | null; time: string | null } {
  if (!node || typeof node !== "object") return { value: null, unit: null, time: null };
  const row = node as Record<string, unknown>;
  return { value: finite(row.value), unit: typeof row.unit === "string" ? row.unit : null, time: isoFromEpoch(row.time, true) };
}

export async function nearestEcowitt(credentials: StationCredentials, lat: number, lng: number, fetcher: typeof fetch): Promise<StationResult> {
  if (!credentials.applicationKey || !credentials.apiKey) return fail("ecowitt", false, "Ecowitt needs an application key and an API key.");
  let listed: unknown;
  try {
    const url = new URL("https://api.ecowitt.net/api/v3/device/list");
    url.searchParams.set("application_key", credentials.applicationKey);
    url.searchParams.set("api_key", credentials.apiKey);
    url.searchParams.set("limit", "100");
    listed = await readJson(fetcher, url.toString());
  } catch {
    return fail("ecowitt", true, "Ecowitt could not be reached.");
  }
  const body = listed && typeof listed === "object" ? listed as { code?: unknown; data?: { list?: unknown } } : null;
  if (!body || body.code !== 0 || !Array.isArray(body.data?.list)) return fail("ecowitt", false, "Ecowitt did not return a station.");
  const places: Array<Place & { mac?: string; imei?: string }> = [];
  for (const device of body.data.list) {
    if (!device || typeof device !== "object") continue;
    const row = device as { name?: unknown; mac?: unknown; imei?: unknown; latitude?: unknown; longitude?: unknown; id?: unknown };
    const point = coords(row.latitude, row.longitude);
    const id = typeof row.mac === "string" && row.mac ? row.mac : typeof row.imei === "string" && row.imei ? row.imei : finite(row.id) == null ? "" : String(row.id);
    if (!point || !id) continue;
    places.push({
      id,
      name: typeof row.name === "string" && row.name.trim() ? row.name.trim() : "Ecowitt station",
      ...point,
      distanceMiles: distanceMiles(lat, lng, point.lat, point.lng),
      mac: typeof row.mac === "string" ? row.mac : undefined,
      imei: typeof row.imei === "string" ? row.imei : undefined,
    });
  }
  const nearest = nearestPlace(places);
  if (!nearest) return fail("ecowitt", false, "Ecowitt did not report a station location.");
  const chosen = places.find(place => place.id === nearest.id)!;
  let current: unknown;
  try {
    const url = new URL("https://api.ecowitt.net/api/v3/device/real_time");
    url.searchParams.set("application_key", credentials.applicationKey);
    url.searchParams.set("api_key", credentials.apiKey);
    if (chosen.mac) url.searchParams.set("mac", chosen.mac);
    else if (chosen.imei) url.searchParams.set("imei", chosen.imei);
    url.searchParams.set("call_back", "outdoor,rainfall");
    url.searchParams.set("temp_unitid", "2");
    url.searchParams.set("wind_speed_unitid", "9");
    url.searchParams.set("rainfall_unitid", "13");
    current = await readJson(fetcher, url.toString());
  } catch {
    return fail("ecowitt", true, "Ecowitt could not be reached.");
  }
  const data = current && typeof current === "object" ? (current as { code?: unknown; data?: Record<string, unknown> }) : null;
  if (!data || data.code !== 0 || !data.data) return fail("ecowitt", false, "Ecowitt did not report a current reading for the nearest station.");
  const outdoor = data.data.outdoor && typeof data.data.outdoor === "object" ? data.data.outdoor as Record<string, unknown> : {};
  const wind = outdoor.wind && typeof outdoor.wind === "object" ? outdoor.wind as Record<string, unknown> : {};
  const rainfall = data.data.rainfall && typeof data.data.rainfall === "object" ? data.data.rainfall as Record<string, unknown> : {};
  const temperature = ecoPoint(outdoor.temperature);
  const humidity = ecoPoint(outdoor.humidity);
  const windSpeed = ecoPoint(wind.wind_speed);
  const windDir = ecoPoint(wind.wind_direction);
  const hourly = ecoPoint(rainfall.hourly);
  const rate = ecoPoint(rainfall.rain_rate);
  const observedAt = temperature.time ?? humidity.time ?? hourly.time ?? rate.time;
  if (!observedAt) return fail("ecowitt", false, "Ecowitt did not report when its nearest station was read.");
  return {
    ok: true,
    reading: {
      ...readingBase("ecowitt", nearest, observedAt),
      temperatureF: temperature.unit?.toLowerCase().includes("f") ? temperature.value : temperature.unit?.toLowerCase().includes("c") && temperature.value != null ? cToF(temperature.value) : null,
      windMph: windSpeed.unit?.toLowerCase().includes("mph") ? windSpeed.value : windSpeed.unit?.toLowerCase().includes("m/s") && windSpeed.value != null ? msToMph(windSpeed.value) : null,
      windDirectionDeg: windDir.value,
      humidityPct: humidity.value,
      rainRateInPerHour: inches(rate.value, rate.unit),
      rainLastHourIn: inches(hourly.value, hourly.unit),
    },
  };
}

export async function nearestDavis(credentials: StationCredentials, lat: number, lng: number, fetcher: typeof fetch): Promise<StationResult> {
  if (!credentials.apiKey || !credentials.apiSecret) return fail("davis", false, "Davis WeatherLink needs an API key and an API secret.");
  const headers = { "X-Api-Secret": credentials.apiSecret };
  let listed: unknown;
  try {
    const url = new URL("https://api.weatherlink.com/v2/stations");
    url.searchParams.set("api-key", credentials.apiKey);
    listed = await readJson(fetcher, url.toString(), { headers });
  } catch {
    return fail("davis", true, "Davis WeatherLink could not be reached.");
  }
  const stations = listed && typeof listed === "object" ? (listed as { stations?: unknown }).stations : null;
  if (!Array.isArray(stations) || stations.length === 0) return fail("davis", false, "Davis WeatherLink did not return a station.");
  const places: Place[] = [];
  for (const station of stations) {
    if (!station || typeof station !== "object") continue;
    const row = station as { station_id?: unknown; station_name?: unknown; latitude?: unknown; longitude?: unknown };
    const point = coords(row.latitude, row.longitude);
    const id = finite(row.station_id);
    if (!point || id == null) continue;
    places.push({
      id: String(id),
      name: typeof row.station_name === "string" && row.station_name.trim() ? row.station_name.trim() : "Davis station",
      ...point,
      distanceMiles: distanceMiles(lat, lng, point.lat, point.lng),
    });
  }
  const nearest = nearestPlace(places);
  if (!nearest) return fail("davis", false, "Davis WeatherLink did not report a station location.");
  let current: unknown;
  try {
    const url = new URL(`https://api.weatherlink.com/v2/current/${nearest.id}`);
    url.searchParams.set("api-key", credentials.apiKey);
    current = await readJson(fetcher, url.toString(), { headers });
  } catch {
    return fail("davis", true, "Davis WeatherLink could not be reached.");
  }
  const sensors = current && typeof current === "object" ? (current as { sensors?: unknown }).sensors : null;
  const packets: Record<string, unknown>[] = [];
  if (Array.isArray(sensors)) {
    for (const sensor of sensors) {
      const data = sensor && typeof sensor === "object" ? (sensor as { data?: unknown }).data : null;
      if (!Array.isArray(data)) continue;
      for (const packet of data) if (packet && typeof packet === "object") packets.push(packet as Record<string, unknown>);
    }
  }
  if (packets.length === 0) return fail("davis", false, "Davis WeatherLink did not report a current reading for the nearest station.");
  const packet = packets.find(row => finite(row.temp) != null || finite(row.rainfall_last_60_min_in) != null) ?? packets[0];
  const observedAt = isoFromEpoch(packet.ts, true);
  if (!observedAt) return fail("davis", false, "Davis WeatherLink did not report when its nearest station was read.");
  const inchRain = finite(packet.rainfall_last_60_min_in);
  const mmRain = finite(packet.rainfall_last_60_min_mm);
  const usesInches = inchRain != null || finite(packet.rain_rate_last_in) != null || finite(packet.rain_rate_hi_in) != null;
  return {
    ok: true,
    reading: {
      ...readingBase("davis", nearest, observedAt),
      temperatureF: usesInches ? finite(packet.temp) : null,
      windMph: usesInches ? finite(packet.wind_speed_avg_last_1_min) ?? finite(packet.wind_speed_last) ?? finite(packet.wind_speed_avg_last_10_min) : null,
      windDirectionDeg: finite(packet.wind_dir_scalar_avg_last_1_min) ?? finite(packet.wind_dir_last) ?? finite(packet.wind_dir_scalar_avg_last_10_min),
      humidityPct: finite(packet.hum),
      rainRateInPerHour: finite(packet.rain_rate_last_in) ?? finite(packet.rain_rate_hi_in),
      rainLastHourIn: inchRain ?? (mmRain == null ? null : Math.round((mmRain / 25.4) * 1000) / 1000),
    },
  };
}

const readers = {
  ambient: nearestAmbient,
  wunderground: nearestWeatherUnderground,
  tempest: nearestTempest,
  ecowitt: nearestEcowitt,
  davis: nearestDavis,
} as const;

export async function nearestFromApp(credentials: StationCredentials, lat: number, lng: number, fetcher: typeof fetch = fetch): Promise<StationResult> {
  const reader = readers[credentials.id as keyof typeof readers];
  if (!reader) return fail(credentials.id, false, "That weather-station app is not connected.");
  return reader(credentials, lat, lng, fetcher);
}

export function stationIsFresh(reading: StationReading, now: number): boolean {
  const observed = Date.parse(reading.observedAt);
  return Number.isFinite(observed) && Math.abs(now - observed) <= HOUR_MS;
}
