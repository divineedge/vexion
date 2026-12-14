import type { ScheduleForecast, ScheduleForecastDay, ScheduleForecastHour } from "@workspace/api-client-react";

export const WEATHER_SOURCES = ["estimated", "combined", "stations"] as const;
export type WeatherSourceChoice = (typeof WEATHER_SOURCES)[number];

export const OUTSIDE_ACCESS_MESSAGE = "Combined stations need outside weather access.";
export const COMBINED_NEEDS_STATIONS = "Combined weather needs readings from more than one station.";

const ACCESS_TTL_MS = 60_000;
let accessCache: { ok: boolean; at: number } | null = null;

export function clearOutsideWeatherAccessCache(): void {
  accessCache = null;
}

export function isWeatherSource(value: unknown): value is WeatherSourceChoice {
  return value === "estimated" || value === "combined" || value === "stations";
}

/** Mean of the numbers that were actually reported. One number is not an average. Missing values stay out. */
export function averageReported(values: Array<number | null | undefined>, minimum = 2): number | null {
  const nums = values.filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  if (nums.length < minimum) return null;
  const mean = nums.reduce((sum, value) => sum + value, 0) / nums.length;
  return Math.round(mean * 10) / 10;
}

/** Circular mean in degrees. Opposite directions cancel instead of becoming a made-up heading. */
export function averageDirection(values: Array<number | null | undefined>, minimum = 2): number | null {
  const nums = values.filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  if (nums.length < minimum) return null;
  let sin = 0;
  let cos = 0;
  for (const degrees of nums) {
    const radians = (degrees * Math.PI) / 180;
    sin += Math.sin(radians);
    cos += Math.cos(radians);
  }
  sin /= nums.length;
  cos /= nums.length;
  if (Math.abs(sin) < 1e-9 && Math.abs(cos) < 1e-9) return null;
  return Math.round(((Math.atan2(sin, cos) * 180) / Math.PI + 360) % 360);
}

function sharedCode(values: Array<number | null>): number | null {
  const codes = values.filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  if (codes.length < 2) return null;
  return codes.every(code => code === codes[0]) ? codes[0] : null;
}

export function averageForecasts(forecasts: ScheduleForecast[], now: number, timezone: string): ScheduleForecast {
  if (forecasts.length < 2) throw new Error(COMBINED_NEEDS_STATIONS);
  const dates = [...new Set(forecasts.flatMap(forecast => forecast.daily.map(day => day.date)))].sort();
  const daily: ScheduleForecastDay[] = [];
  for (const date of dates) {
    const rows = forecasts.flatMap(forecast => forecast.daily.filter(day => day.date === date));
    if (rows.length < 2) continue;
    daily.push({
      date,
      weatherCode: sharedCode(rows.map(row => row.weatherCode)),
      highF: averageReported(rows.map(row => row.highF)),
      lowF: averageReported(rows.map(row => row.lowF)),
      rainProbability: averageReported(rows.map(row => row.rainProbability)),
      precipitationIn: averageReported(rows.map(row => row.precipitationIn)),
      windMph: averageReported(rows.map(row => row.windMph)),
      gustMph: averageReported(rows.map(row => row.gustMph)),
      windDirectionDeg: averageDirection(rows.map(row => row.windDirectionDeg)),
    });
  }
  const times = [...new Set(forecasts.flatMap(forecast => forecast.hourly.map(hour => hour.time)))].sort();
  const hourly: ScheduleForecastHour[] = [];
  for (const time of times) {
    const rows = forecasts.flatMap(forecast => forecast.hourly.filter(hour => hour.time === time));
    if (rows.length < 2) continue;
    hourly.push({
      time,
      temperatureF: averageReported(rows.map(row => row.temperatureF)),
      rainProbability: averageReported(rows.map(row => row.rainProbability)),
      precipitationIn: averageReported(rows.map(row => row.precipitationIn)),
      windMph: averageReported(rows.map(row => row.windMph)),
      gustMph: averageReported(rows.map(row => row.gustMph)),
      windDirectionDeg: averageDirection(rows.map(row => row.windDirectionDeg)),
      humidityPct: averageReported(rows.map(row => row.humidityPct)),
    });
  }
  if (daily.length === 0 || hourly.length === 0) throw new Error(COMBINED_NEEDS_STATIONS);
  return {
    propertyId: null,
    location: "Average estimated weather",
    latitude: averageReported(forecasts.map(forecast => forecast.latitude)) ?? forecasts[0].latitude,
    longitude: averageReported(forecasts.map(forecast => forecast.longitude)) ?? forecasts[0].longitude,
    timezone,
    fetchedAt: new Date(now).toISOString(),
    source: "Average estimated weather",
    daily,
    hourly,
  };
}

/**
 * Reachability of the estimated-weather provider. The body is discarded so a probe
 * can never become a business reading.
 */
export async function outsideWeatherAccess(fetcher: typeof fetch = fetch, now = Date.now()): Promise<boolean> {
  if (accessCache && now - accessCache.at < ACCESS_TTL_MS) return accessCache.ok;
  let ok = false;
  try {
    const response = await fetcher("https://api.open-meteo.com/v1/forecast?latitude=0&longitude=0&forecast_days=1&current=temperature_2m", {
      signal: AbortSignal.timeout(4000),
      cache: "no-store",
    });
    ok = response.ok;
    await response.body?.cancel().catch(() => undefined);
  } catch {
    ok = false;
  }
  accessCache = { ok, at: now };
  return ok;
}

export function distanceMiles(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (degrees: number) => (degrees * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return Math.round(3958.7613 * 2 * Math.asin(Math.min(1, Math.sqrt(a))) * 100) / 100;
}
