import { describe, expect, it, vi } from "vitest";

vi.mock("@workspace/db", () => ({
  db: {},
  chemicalApplicationsTable: {},
  internalTasksTable: {},
  jobsTable: {},
  propertiesTable: {},
  taskNotificationsTable: {},
  usersTable: {},
}));
import { averageDirection, averageForecasts, averageReported, clearOutsideWeatherAccessCache, OUTSIDE_ACCESS_MESSAGE, outsideWeatherAccess } from "./weatherSource";
import { nearestAmbient, nearestDavis, nearestEcowitt, nearestTempest, nearestWeatherUnderground } from "./stationApps";
import { chemicalReadingForChoice, readOpenMeteoCurrent, scheduleReadingForChoice } from "./applicationWeather";
import { decideRainfast } from "./rainfastWatch";
import type { ScheduleForecast } from "@workspace/api-client-react";
import type { StationResult } from "./stationApps";

const now = Date.parse("2026-10-19T16:00:00Z");

function forecast(lat: number, high: number, wind: number | null, hourTemp: number | null): ScheduleForecast {
  return {
    propertyId: null,
    location: `Town ${lat}`,
    latitude: lat,
    longitude: -105,
    timezone: "America/Denver",
    fetchedAt: new Date(now).toISOString(),
    source: "Open-Meteo",
    daily: [{
      date: "2026-10-19", weatherCode: high > 70 ? 1 : 0, highF: high, lowF: 40,
      rainProbability: 10, precipitationIn: 0, windMph: wind, gustMph: wind, windDirectionDeg: wind == null ? null : 90,
    }],
    hourly: [{
      time: "2026-10-19T12:00", temperatureF: hourTemp, rainProbability: 10, precipitationIn: 0,
      windMph: wind, gustMph: wind, windDirectionDeg: wind == null ? null : 90, humidityPct: 40,
    }],
  };
}

function meteo(temp: number, wind = 5, direction = 180, precip: number | null = 0) {
  return {
    current: {
      time: "2026-10-19T16:00",
      temperature_2m: temp,
      wind_speed_10m: wind,
      wind_direction_10m: direction,
      relative_humidity_2m: 40,
      precipitation: precip,
      precipitation_probability: 0,
    },
  };
}

describe("combined estimated weather", () => {
  it("averages only reported numbers and leaves a one-station field blank", () => {
    expect(averageReported([60, null, 80])).toBe(70);
    expect(averageReported([60, null])).toBeNull();
    expect(averageReported([null, undefined])).toBeNull();
    const averaged = averageForecasts([forecast(40, 60, 8, 55), forecast(41, 80, null, null)], now, "America/Denver");
    expect(averaged.daily[0]).toMatchObject({ highF: 70, windMph: null, weatherCode: null });
    expect(averaged.hourly[0]).toMatchObject({ temperatureF: null, humidityPct: 40 });
    expect(averaged.source).toBe("Average estimated weather");
    expect(averageDirection([0, 180])).toBeNull();
    expect(JSON.stringify(averaged)).not.toContain("999");
  });

  it("stays unavailable when outside weather access is down", async () => {
    clearOutsideWeatherAccessCache();
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error("offline"));
    await expect(outsideWeatherAccess(fetcher, now)).resolves.toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await expect(chemicalReadingForChoice({
      choice: "combined",
      outsideAccess: false,
      property: { lat: 40, lng: -105 },
      towns: [{ lat: 39, lng: -105 }, { lat: 41, lng: -104 }],
      apps: [],
      fetcher,
      now,
    })).rejects.toThrow(OUTSIDE_ACCESS_MESSAGE);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe("weather-station apps", () => {
  it("uses the nearer Ambient Weather station and does not fill missing rain", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify([
      {
        macAddress: "far",
        info: { name: "Far", coords: { coords: { lat: 41, lon: -105 } } },
        lastData: { date: "2026-10-19T16:00:00.000Z", tempf: 90, windspeedmph: 1, winddir: 10, humidity: 10 },
      },
      {
        macAddress: "near",
        info: { name: "Yard", coords: { coords: { lat: 40.01, lon: -105.01 } } },
        lastData: { date: "2026-10-19T16:00:00.000Z", tempf: 62, windspeedmph: 4, winddir: 180, humidity: 33 },
      },
    ])));
    const reading = await chemicalReadingForChoice({
      choice: "stations",
      outsideAccess: true,
      property: { lat: 40, lng: -105 },
      towns: [],
      apps: [{ id: "ambient", applicationKey: "app", apiKey: "key" }],
      fetcher,
      now,
    });
    expect(reading).toMatchObject({ temperature: 62, windSpeed: 4, windDirection: "S", source: "Ambient Weather · Yard", rainInches: null });
    expect(reading.temperature).not.toBe(90);
  });

  it("says the station could not be reached and does not invent a reading", async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error("offline"));
    await expect(nearestAmbient({ id: "ambient", applicationKey: "app", apiKey: "key" }, 40, -105, fetcher)).resolves.toMatchObject({
      ok: false, unreachable: true, message: "Ambient Weather could not be reached.",
    });
    await expect(chemicalReadingForChoice({
      choice: "stations",
      outsideAccess: true,
      property: { lat: 40, lng: -105 },
      towns: [],
      apps: [{ id: "ambient", applicationKey: "app", apiKey: "key" }],
      fetcher,
      now,
    })).rejects.toThrow("could not be reached");
  });

  it("uses average estimated weather when no station app is connected", async () => {
    const fetcher = vi.fn<typeof fetch>(async (url) => {
      const latitude = new URL(String(url)).searchParams.get("latitude");
      return new Response(JSON.stringify(meteo(latitude === "39" ? 60 : 80)));
    });
    const reading = await chemicalReadingForChoice({
      choice: "stations",
      outsideAccess: true,
      property: { lat: 40, lng: -105 },
      towns: [{ lat: 39, lng: -105 }, { lat: 41, lng: -104 }],
      apps: [],
      fetcher,
      now,
    });
    expect(reading).toMatchObject({ temperature: 70, source: "Average estimated weather", note: "No weather-station app is connected." });
  });

  it("picks the nearest Weather Underground station, not the first list entry", async () => {
    const fetcher = vi.fn<typeof fetch>(async (url) => {
      const text = String(url);
      if (text.includes("/location/near")) {
        return new Response(JSON.stringify({
          location: {
            stationId: ["FAR", "NEAR"],
            stationName: ["Far station", "Near station"],
            latitude: [45, 40.02],
            longitude: [-105, -105.02],
          },
        }));
      }
      expect(text).toContain("stationId=NEAR");
      return new Response(JSON.stringify({
        observations: [{
          obsTimeUtc: "2026-10-19T16:00:00Z",
          humidity: 50,
          winddir: 270,
          imperial: { temp: 58, windSpeed: 6, precipRate: 0 },
        }],
      }));
    });
    const result = await nearestWeatherUnderground({ id: "wunderground", apiKey: "key" }, 40, -105, fetcher);
    expect(result.ok && result.reading).toMatchObject({ stationId: "NEAR", temperatureF: 58, rainRateInPerHour: 0 });
  });

  it("reads Ecowitt inches and ignores a rain value with no unit", async () => {
    const fetcher = vi.fn<typeof fetch>(async (url) => {
      if (String(url).includes("device/list")) {
        return new Response(JSON.stringify({
          code: 0,
          data: { list: [{ name: "Shop", mac: "AA:BB", latitude: 40, longitude: -105 }] },
        }));
      }
      return new Response(JSON.stringify({
        code: 0,
        data: {
          outdoor: {
            temperature: { time: "1760889600", unit: "ºF", value: "64" },
            humidity: { time: "1760889600", unit: "%", value: "41" },
            wind: {
              wind_speed: { time: "1760889600", unit: "mph", value: "3" },
              wind_direction: { time: "1760889600", unit: "°", value: "90" },
            },
          },
          rainfall: { hourly: { time: "1760889600", unit: "", value: "1.2" }, rain_rate: { time: "1760889600", unit: "in/hr", value: "0.1" } },
        },
      }));
    });
    const result = await nearestEcowitt({ id: "ecowitt", applicationKey: "app", apiKey: "key" }, 40, -105, fetcher);
    expect(result.ok && result.reading).toMatchObject({ temperatureF: 64, rainRateInPerHour: 0.1, rainLastHourIn: null });
  });

  it("lets each connected app supply its nearest station", async () => {
    const fetcher = vi.fn<typeof fetch>(async (url) => {
      const text = String(url);
      if (text.includes("ambientweather")) {
        return new Response(JSON.stringify([{
          macAddress: "amb",
          info: { name: "Amb", coords: { coords: { lat: 40.2, lon: -105 } } },
          lastData: { date: "2026-10-19T16:00:00.000Z", tempf: 50, windspeedmph: 2, winddir: 0 },
        }]));
      }
      if (text.includes("device/list")) {
        return new Response(JSON.stringify({ code: 0, data: { list: [{ name: "Eco", mac: "eco", latitude: 40.01, longitude: -105 }] } }));
      }
      return new Response(JSON.stringify({
        code: 0,
        data: {
          outdoor: {
            temperature: { time: String(now / 1000), unit: "ºF", value: "70" },
            humidity: { time: String(now / 1000), unit: "%", value: "40" },
            wind: { wind_speed: { value: "5", unit: "mph" }, wind_direction: { value: "180", unit: "°" } },
          },
        },
      }));
    });
    const reading = await chemicalReadingForChoice({
      choice: "stations",
      outsideAccess: true,
      property: { lat: 40, lng: -105 },
      towns: [],
      apps: [
        { id: "ambient", applicationKey: "a", apiKey: "b" },
        { id: "ecowitt", applicationKey: "c", apiKey: "d" },
      ],
      fetcher,
      now,
    });
    expect(reading.source).toBe("Ecowitt · Eco");
    expect(reading.temperature).toBe(70);
  });

  it("converts Tempest metric readings and ignores an unknown rain unit", async () => {
    const fetcher = vi.fn<typeof fetch>(async (url) => {
      if (String(url).includes("/stations")) {
        return new Response(JSON.stringify({ stations: [{ station_id: 9, name: "Roof", latitude: 40, longitude: -105 }] }));
      }
      return new Response(JSON.stringify({
        obs: [{ timestamp: now / 1000, air_temperature: 0, wind_avg: 0, wind_direction: 90, precip_accum_last_1hr: 25.4 }],
      }));
    });
    const zero = await nearestTempest({ id: "tempest", token: "token" }, 40, -105, fetcher);
    expect(zero.ok && zero.reading).toMatchObject({ temperatureF: 32, windMph: 0, rainLastHourIn: 1 });
    const boiling = vi.fn<typeof fetch>(async (url) => {
      if (String(url).includes("/stations")) {
        return new Response(JSON.stringify({ stations: [{ station_id: 9, name: "Roof", latitude: 40, longitude: -105 }] }));
      }
      return new Response(JSON.stringify({ obs: [{ timestamp: now / 1000, air_temperature: 100, wind_avg: 1, wind_direction: 90 }] }));
    });
    const hot = await nearestTempest({ id: "tempest", token: "token" }, 40, -105, boiling);
    expect(hot.ok && hot.reading.temperatureF).toBe(212);
  });

  it("keeps Davis temperature only when the packet reports inches", async () => {
    const fetcher = vi.fn<typeof fetch>(async (url) => {
      if (String(url).includes("/stations")) {
        return new Response(JSON.stringify({ stations: [{ station_id: 4, station_name: "Davis", latitude: 40, longitude: -105 }] }));
      }
      return new Response(JSON.stringify({ sensors: [{ data: [{ ts: now / 1000, temp: 61, wind_speed_avg_last_1_min: 3, wind_dir_last: 180 }] }] }));
    });
    const result = await nearestDavis({ id: "davis", apiKey: "key", apiSecret: "secret" }, 40, -105, fetcher);
    expect(result.ok && result.reading.temperatureF).toBeNull();
  });
});

describe("schedule follows the chosen source", () => {
  it("shows the average forecast when stations are not connected", async () => {
    const reading = await scheduleReadingForChoice({
      choice: "stations",
      outsideAccess: true,
      timezone: "America/Denver",
      center: null,
      towns: [
        { lat: 40, lng: -105, label: "Denver" },
        { lat: 41, lng: -104, label: "Longmont" },
      ],
      apps: [],
      loadForecast: async town => forecast(town.lat, town.lat === 40 ? 60 : 80, 8, 55),
      now,
    });
    expect(reading.daily[0].highF).toBe(70);
    expect(reading.note).toBe("No weather-station app is connected.");
  });

  it("shows station readings instead of an invented forecast", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify([{
      macAddress: "near",
      info: { name: "Yard", coords: { coords: { lat: 40, lon: -105 } } },
      lastData: { date: "2026-10-19T16:00:00.000Z", tempf: 62, windspeedmph: 4, winddir: 180 },
    }])));
    const reading = await scheduleReadingForChoice({
      choice: "stations",
      outsideAccess: true,
      timezone: "America/Denver",
      center: { lat: 40, lng: -105, label: "Denver" },
      towns: [{ lat: 40, lng: -105, label: "Denver" }],
      apps: [{ id: "ambient", applicationKey: "a", apiKey: "b" }],
      loadForecast: async () => { throw new Error("forecast should not be used"); },
      fetcher,
      now,
    });
    expect(reading.daily).toEqual([]);
    expect(reading.observations?.[0]).toMatchObject({ name: "Yard", temperatureF: 62, provider: "Ambient Weather" });
  });
});

describe("rain before rainfastUntil", () => {
  const start = new Date("2026-10-19T12:00:00Z");
  const end = new Date("2026-10-19T18:00:00Z");
  const during = new Date("2026-10-19T15:00:00Z");
  function reached(overrides: Partial<StationResult> & { rainRate?: number | null; lastRainAt?: string | null; rainLastHour?: number | null; observedAt?: string }): StationResult {
    return {
      ok: true,
      reading: {
        appId: "ambient",
        appName: "Ambient Weather",
        stationId: "near",
        stationName: "Yard",
        lat: 40,
        lng: -105,
        distanceMiles: 0.5,
        observedAt: overrides.observedAt ?? "2026-10-19T15:00:00.000Z",
        temperatureF: 60,
        windMph: 3,
        windDirectionDeg: 180,
        humidityPct: 40,
        rainRateInPerHour: overrides.rainRate === undefined ? 0 : overrides.rainRate,
        rainLastHourIn: overrides.rainLastHour === undefined ? 0 : overrides.rainLastHour,
        lastRainAt: overrides.lastRainAt ?? null,
      },
    };
  }

  it("alerts when rain is recorded and does not invent rain or alert when the station is down", () => {
    const rain = decideRainfast({ windowStart: start, windowEnd: end, now: during, results: [reached({ rainRate: 0.12 })] });
    expect(rain.alert).toBe(true);
    expect(rain.message).toContain("may need another application");
    expect(rain.message).toContain("0.12");
    const dry = decideRainfast({ windowStart: start, windowEnd: end, now: during, results: [reached({ rainRate: 0, rainLastHour: 0 })] });
    expect(dry.alert).toBe(false);
    const missing = decideRainfast({ windowStart: start, windowEnd: end, now: during, results: [reached({ rainRate: null, rainLastHour: null })] });
    expect(missing.alert).toBe(false);
    expect(missing.message).toContain("did not report rain");
    const down = decideRainfast({
      windowStart: start, windowEnd: end, now: during,
      results: [{ ok: false, appId: "ambient", appName: "Ambient Weather", unreachable: true, message: "Ambient Weather could not be reached." }],
    });
    expect(down.alert).toBe(false);
    expect(down.kind).toBe("waiting");
    expect(down.message).toContain("could not be reached");
    expect(down.message).not.toContain("another application");
  });

  it("uses a recorded last-rain time inside the window and ignores rain after the timer", () => {
    const recorded = decideRainfast({
      windowStart: start, windowEnd: end, now: during,
      results: [reached({ rainRate: 0, lastRainAt: "2026-10-19T14:00:00.000Z" })],
    });
    expect(recorded.alert).toBe(true);
    expect(recorded.message).not.toMatch(/\d+(\.\d+)? in of rain/);
    const late = decideRainfast({
      windowStart: start, windowEnd: end, now: new Date("2026-10-19T19:00:00Z"),
      results: [reached({ rainRate: 0.2, observedAt: "2026-10-19T18:30:00.000Z" })],
    });
    expect(late.alert).toBe(false);
    expect(late.kind).toBe("clear");
    const before = decideRainfast({
      windowStart: start, windowEnd: end, now: during,
      results: [reached({ rainRate: 0, lastRainAt: "2026-10-19T11:00:00.000Z" })],
    });
    expect(before.alert).toBe(false);
    const wholeHour = decideRainfast({
      windowStart: start, windowEnd: end, now: during,
      results: [reached({ rainRate: 0, rainLastHour: 0.2, observedAt: "2026-10-19T15:00:00.000Z" })],
    });
    expect(wholeHour.alert).toBe(true);
    expect(wholeHour.rainInches).toBe(0.2);
    const partialHour = decideRainfast({
      windowStart: start, windowEnd: end, now: during,
      results: [reached({ rainRate: 0, rainLastHour: 0.2, observedAt: "2026-10-19T12:30:00.000Z" })],
    });
    expect(partialHour.alert).toBe(false);
    const afterClose = decideRainfast({
      windowStart: start, windowEnd: end, now: new Date("2026-10-19T19:00:00Z"),
      results: [{ ok: false, appId: "ambient", appName: "Ambient Weather", unreachable: true, message: "Ambient Weather could not be reached." }],
    });
    expect(afterClose.alert).toBe(false);
    expect(afterClose.kind).toBe("unreachable");
    expect(afterClose.message).toContain("no reapplication alert was sent");
  });
});

describe("open-meteo current parsing", () => {
  it("does not turn a missing temperature into zero", () => {
    const parsed = readOpenMeteoCurrent(meteo(70), now);
    expect(parsed?.temperatureF).toBe(70);
    const raw = meteo(70);
    delete (raw.current as { temperature_2m?: number }).temperature_2m;
    expect(readOpenMeteoCurrent(raw, now)?.temperatureF).toBeNull();
  });
});
