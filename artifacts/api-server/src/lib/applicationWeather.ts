import type { ScheduleForecast } from "@workspace/api-client-react";
import { compassFromDegrees } from "./currentWeather";
import { parseCurrentChemicalWeather } from "./chemicalWeather";
import {
  nearestFromApp, stationIsFresh, type StationCredentials, type StationReading, type StationResult,
} from "./stationApps";
import {
  averageDirection, averageForecasts, averageReported, COMBINED_NEEDS_STATIONS, OUTSIDE_ACCESS_MESSAGE,
  type WeatherSourceChoice,
} from "./weatherSource";

export type EstimatedCurrent = {
  observedAt: string;
  temperatureF: number | null;
  windMph: number | null;
  windDirectionDeg: number | null;
  humidityPct: number | null;
  precipitationIn: number | null;
  precipitationChance: number | null;
};

export type ChemicalReading = {
  observedAt: string;
  temperature: number;
  windSpeed: number;
  windDirection: string;
  humidityPct: number | null;
  precipitationChance: number | null;
  rainInches: number | null;
  source: string;
  note: string | null;
};

export type ScheduleReading = ScheduleForecast;

const NO_STATION_APP = "No weather-station app is connected.";

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function readOpenMeteoCurrent(data: unknown, now = Date.now()): EstimatedCurrent | null {
  const current = data && typeof data === "object" ? (data as { current?: Record<string, unknown> }).current : null;
  if (!current || typeof current.time !== "string") return null;
  const observed = new Date(`${current.time}Z`);
  if (!Number.isFinite(observed.getTime()) || Math.abs(now - observed.getTime()) > 60 * 60 * 1000) return null;
  return {
    observedAt: observed.toISOString(),
    temperatureF: finite(current.temperature_2m),
    windMph: finite(current.wind_speed_10m),
    windDirectionDeg: finite(current.wind_direction_10m),
    humidityPct: finite(current.relative_humidity_2m),
    precipitationIn: finite(current.precipitation),
    precipitationChance: finite(current.precipitation_probability),
  };
}

async function fetchEstimated(lat: number, lng: number, fetcher: typeof fetch, now: number): Promise<EstimatedCurrent | null> {
  const params = new URLSearchParams({
    latitude: String(lat),
    longitude: String(lng),
    current: "temperature_2m,relative_humidity_2m,precipitation,precipitation_probability,wind_speed_10m,wind_direction_10m",
    temperature_unit: "fahrenheit",
    wind_speed_unit: "mph",
    precipitation_unit: "inch",
    timezone: "UTC",
  });
  const response = await fetcher(`https://api.open-meteo.com/v1/forecast?${params}`, { signal: AbortSignal.timeout(10000), cache: "no-store" });
  if (!response.ok) throw new Error("The weather forecast is unavailable right now.");
  return readOpenMeteoCurrent(await response.json(), now);
}

function fromEstimated(current: EstimatedCurrent, source: string, note: string | null): ChemicalReading {
  const strict = parseCurrentChemicalWeather({
    current: {
      time: current.observedAt.replace(/Z$/, ""),
      temperature_2m: current.temperatureF,
      wind_speed_10m: current.windMph,
      wind_direction_10m: current.windDirectionDeg,
    },
  }, Date.parse(current.observedAt));
  return {
    ...strict,
    source,
    humidityPct: current.humidityPct,
    precipitationChance: current.precipitationChance,
    rainInches: current.precipitationIn,
    note,
  };
}

function fromStation(reading: StationReading, note: string | null, now: number): ChemicalReading {
  if (!stationIsFresh(reading, now)) throw new Error(`${reading.appName} did not report a current reading for the nearest station.`);
  const direction = compassFromDegrees(reading.windDirectionDeg);
  if (reading.temperatureF == null || reading.windMph == null || reading.windMph < 0 || direction == null) {
    throw new Error(`${reading.appName} did not report current temperature, wind, and direction.`);
  }
  return {
    observedAt: reading.observedAt,
    temperature: reading.temperatureF,
    windSpeed: reading.windMph,
    windDirection: direction,
    humidityPct: reading.humidityPct,
    precipitationChance: null,
    rainInches: reading.rainLastHourIn ?? reading.rainRateInPerHour,
    source: `${reading.appName} · ${reading.stationName}`,
    note,
  };
}

function unreachableMessage(results: StationResult[]): string | null {
  const missed = results.filter(result => !result.ok);
  if (missed.length === 0) return null;
  return missed.map(result => result.message).join(" ");
}

export async function chemicalReadingForChoice(input: {
  choice: WeatherSourceChoice;
  outsideAccess: boolean;
  property: { lat: number; lng: number };
  towns: Array<{ lat: number; lng: number }>;
  apps: StationCredentials[];
  fetcher?: typeof fetch;
  now?: number;
}): Promise<ChemicalReading> {
  const fetcher = input.fetcher ?? fetch;
  const now = input.now ?? Date.now();
  if (input.choice === "stations" && input.apps.length > 0) {
    const results = await Promise.all(input.apps.map(app => nearestFromApp(app, input.property.lat, input.property.lng, fetcher)));
    const found = results.flatMap(result => result.ok ? [result.reading] : []);
    found.sort((a, b) => a.distanceMiles - b.distanceMiles);
    const note = unreachableMessage(results);
    if (!found[0]) throw new Error(note ?? "The station could not be reached.");
    return fromStation(found[0], note, now);
  }
  if (input.choice === "combined") {
    if (!input.outsideAccess) throw new Error(OUTSIDE_ACCESS_MESSAGE);
    const estimated = await Promise.all([
      ...input.towns.map(town => fetchEstimated(town.lat, town.lng, fetcher, now).catch(() => null)),
      fetchEstimated(input.property.lat, input.property.lng, fetcher, now).catch(() => null),
    ]);
    const stationResults = await Promise.all(input.apps.map(app => nearestFromApp(app, input.property.lat, input.property.lng, fetcher)));
    const stations = stationResults.flatMap(result => result.ok && stationIsFresh(result.reading, now) ? [result.reading] : []);
    const points = estimated.filter((point): point is EstimatedCurrent => point != null);
    const temperature = averageReported([...points.map(point => point.temperatureF), ...stations.map(station => station.temperatureF)]);
    const wind = averageReported([...points.map(point => point.windMph), ...stations.map(station => station.windMph)]);
    const direction = averageDirection([...points.map(point => point.windDirectionDeg), ...stations.map(station => station.windDirectionDeg)]);
    const contributors = points.length + stations.length;
    if (contributors < 2 || temperature == null || wind == null || direction == null) throw new Error(COMBINED_NEEDS_STATIONS);
    const compass = compassFromDegrees(direction);
    if (!compass) throw new Error(COMBINED_NEEDS_STATIONS);
    const times = [...points.map(point => Date.parse(point.observedAt)), ...stations.map(station => Date.parse(station.observedAt))].filter(Number.isFinite);
    return {
      observedAt: new Date(Math.max(...times)).toISOString(),
      temperature,
      windSpeed: wind,
      windDirection: compass,
      humidityPct: averageReported([...points.map(point => point.humidityPct), ...stations.map(station => station.humidityPct)]),
      precipitationChance: averageReported(points.map(point => point.precipitationChance)),
      rainInches: averageReported([...points.map(point => point.precipitationIn), ...stations.map(station => station.rainLastHourIn ?? station.rainRateInPerHour)]),
      source: stations.length > 0 ? "Combined stations" : "Average estimated weather",
      note: null,
    };
  }
  const estimates = input.choice === "stations"
    ? (await Promise.all(input.towns.map(town => fetchEstimated(town.lat, town.lng, fetcher, now).catch(() => null)))).filter((point): point is EstimatedCurrent => point != null)
    : [];
  if (input.choice === "stations" && estimates.length >= 2) {
    const temperature = averageReported(estimates.map(point => point.temperatureF));
    const wind = averageReported(estimates.map(point => point.windMph));
    const direction = compassFromDegrees(averageDirection(estimates.map(point => point.windDirectionDeg)));
    if (temperature == null || wind == null || !direction) throw new Error("Estimated weather did not report current temperature, wind, and direction.");
    return {
      observedAt: estimates.map(point => point.observedAt).sort().at(-1)!,
      temperature,
      windSpeed: wind,
      windDirection: direction,
      humidityPct: averageReported(estimates.map(point => point.humidityPct)),
      precipitationChance: averageReported(estimates.map(point => point.precipitationChance)),
      rainInches: averageReported(estimates.map(point => point.precipitationIn)),
      source: "Average estimated weather",
      note: NO_STATION_APP,
    };
  }
  let current: EstimatedCurrent | null;
  try {
    current = await fetchEstimated(input.property.lat, input.property.lng, fetcher, now);
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : "The weather forecast is unavailable right now.");
  }
  if (!current) throw new Error("Current weather is unavailable or stale. Enter observed conditions manually.");
  try {
    return fromEstimated(current, "Open-Meteo current conditions (estimated); verify on site", input.choice === "stations" ? NO_STATION_APP : null);
  } catch {
    throw new Error("Current weather is unavailable or stale. Enter observed conditions manually.");
  }
}

export function sourceLabel(choice: WeatherSourceChoice, connectedAppNames: string[]): string {
  if (choice === "combined") return "Combined stations";
  if (choice === "stations" && connectedAppNames.length > 0) return connectedAppNames.join(", ");
  if (choice === "stations") return "Average estimated weather";
  return "Open-Meteo";
}

export async function scheduleReadingForChoice(input: {
  choice: WeatherSourceChoice;
  outsideAccess: boolean;
  timezone: string;
  center: { lat: number; lng: number; label: string } | null;
  towns: Array<{ lat: number; lng: number; label: string }>;
  apps: StationCredentials[];
  loadForecast: (location: { lat: number; lng: number; label: string }) => Promise<ScheduleForecast>;
  fetcher?: typeof fetch;
  now?: number;
}): Promise<ScheduleReading> {
  const now = input.now ?? Date.now();
  const fetcher = input.fetcher ?? fetch;
  if (input.choice === "combined") {
    if (!input.outsideAccess) throw new Error(OUTSIDE_ACCESS_MESSAGE);
    const forecasts: ScheduleForecast[] = [];
    for (const town of input.towns) {
      try { forecasts.push(await input.loadForecast(town)); } catch { /* a failed town is left out, not filled in */ }
    }
    const averaged = averageForecasts(forecasts, now, input.timezone);
    return { ...averaged, note: null };
  }
  if (input.choice === "stations" && input.apps.length > 0) {
    if (!input.center) throw new Error("Add a town or ZIP code so the nearest station can be chosen.");
    const results = await Promise.all(input.apps.map(app => nearestFromApp(app, input.center!.lat, input.center!.lng, fetcher)));
    const readings = results.flatMap(result => result.ok ? [result.reading] : []);
    if (readings.length === 0) throw new Error(unreachableMessage(results) ?? "The station could not be reached.");
    readings.sort((a, b) => a.distanceMiles - b.distanceMiles);
    const nearest = readings[0];
    return {
      propertyId: null,
      location: `${nearest.appName} · ${nearest.stationName}`,
      latitude: nearest.lat,
      longitude: nearest.lng,
      timezone: input.timezone,
      fetchedAt: new Date(now).toISOString(),
      source: nearest.appName,
      daily: [],
      hourly: [],
      note: unreachableMessage(results),
      observations: readings.map(reading => ({
        id: reading.stationId,
        name: reading.stationName,
        provider: reading.appName,
        observedAt: reading.observedAt,
        temperatureF: reading.temperatureF,
        windMph: reading.windMph,
        windDirectionDeg: reading.windDirectionDeg,
        humidityPct: reading.humidityPct,
        rainInches: reading.rainLastHourIn ?? reading.rainRateInPerHour,
        distanceMiles: reading.distanceMiles,
      })),
    };
  }
  if (input.choice === "stations") {
    const forecasts: ScheduleForecast[] = [];
    for (const town of input.towns) {
      try { forecasts.push(await input.loadForecast(town)); } catch { /* skip a town that did not answer */ }
    }
    if (forecasts.length >= 2) {
      return { ...averageForecasts(forecasts, now, input.timezone), note: NO_STATION_APP };
    }
    if (forecasts.length === 1) {
      return { ...forecasts[0], source: "Open-Meteo", note: NO_STATION_APP };
    }
    throw new Error("The weather forecast is unavailable right now. Retry shortly; the crew schedule is still available.");
  }
  throw new Error("Choose a saved forecast town.");
}
