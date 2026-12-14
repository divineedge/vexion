import { eq } from "drizzle-orm";
import { db, tenantsTable } from "@workspace/db";
import { decryptSecretConfig, encryptSecretConfig } from "./secretsCrypto";
import { isMissingColumnError } from "./settingsFallback";
import {
  STATION_APPS, type StationAppCatalogItem, type StationCredentials,
} from "./stationApps";
import { savedWeatherLocations, type WeatherLocation } from "./weatherLocations";
import { isWeatherSource, type WeatherSourceChoice } from "./weatherSource";

export type PublicStationApp = StationAppCatalogItem & {
  connected: boolean;
  keyHint: string | null;
};

export type WeatherSettings = {
  source: WeatherSourceChoice;
  locations: WeatherLocation[];
  timezone: string;
  state: string | null;
  apps: StationCredentials[];
};

const SECRET_FIELDS = ["applicationKey", "apiKey", "token", "apiSecret"] as const;

function hint(app: StationCredentials): string | null {
  const value = app.apiKey || app.token || app.apiSecret || app.applicationKey || "";
  if (value.length < 4) return value ? "••••" : null;
  return `••••${value.slice(-4)}`;
}

export function connectedApps(apps: StationCredentials[]): StationCredentials[] {
  return apps.filter(app => {
    const catalog = STATION_APPS.find(item => item.id === app.id);
    return !!catalog && catalog.fields.every(field => {
      const value = app[field.name];
      return typeof value === "string" && value.trim().length > 0;
    });
  });
}

export function publicStationApps(apps: StationCredentials[]): PublicStationApp[] {
  return STATION_APPS.map(item => {
    const saved = apps.find(app => app.id === item.id);
    const connected = connectedApps(saved ? [saved] : []).length > 0;
    return { ...item, connected, keyHint: saved && connected ? hint(saved) : null };
  });
}

function readApps(config: unknown): StationCredentials[] {
  const record = config && typeof config === "object" ? config as { weatherStations?: { encryptedConfig?: string } } : {};
  const secret = decryptSecretConfig(record.weatherStations?.encryptedConfig);
  const apps = Array.isArray(secret.apps) ? secret.apps : [];
  return apps.flatMap(app => {
    if (!app || typeof app !== "object") return [];
    const row = app as Record<string, unknown>;
    if (typeof row.id !== "string" || !STATION_APPS.some(item => item.id === row.id)) return [];
    const credentials: StationCredentials = { id: row.id };
    for (const field of SECRET_FIELDS) {
      if (typeof row[field] === "string" && row[field].trim()) credentials[field] = row[field].trim();
    }
    return [credentials];
  });
}

export function mergeStationApps(existing: StationCredentials[], updates: unknown): StationCredentials[] | { error: string } {
  if (updates == null) return existing;
  if (!Array.isArray(updates)) return { error: "Weather-station apps need a list." };
  const map = new Map(existing.map(app => [app.id, { ...app }]));
  for (const update of updates) {
    if (!update || typeof update !== "object") return { error: "Choose a weather-station app." };
    const row = update as Record<string, unknown>;
    const catalog = STATION_APPS.find(item => item.id === row.id);
    if (!catalog) return { error: "Choose a weather-station app the business can connect." };
    if (row.disconnect === true) {
      map.delete(catalog.id);
      continue;
    }
    const next: StationCredentials = { ...(map.get(catalog.id) ?? { id: catalog.id }) };
    for (const field of catalog.fields) {
      const value = row[field.name];
      if (typeof value === "string" && value.trim()) next[field.name] = value.trim();
    }
    if (!catalog.fields.every(field => typeof next[field.name] === "string" && next[field.name]!.trim())) {
      return { error: `Enter the ${catalog.name} keys to connect that app.` };
    }
    map.set(catalog.id, next);
  }
  return [...map.values()];
}

export async function readWeatherSettings(tenantId: number): Promise<WeatherSettings | null> {
  try {
    const [tenant] = await db.select({
      source: tenantsTable.weatherSource,
      locations: tenantsTable.scheduleWeatherLocations,
      timezone: tenantsTable.timezone,
      state: tenantsTable.businessState,
      integrationsConfig: tenantsTable.integrationsConfig,
    }).from(tenantsTable).where(eq(tenantsTable.id, tenantId));
    if (!tenant) return null;
    return {
      source: isWeatherSource(tenant.source) ? tenant.source : "estimated",
      locations: savedWeatherLocations(tenant.locations),
      timezone: tenant.timezone,
      state: tenant.state,
      apps: readApps(tenant.integrationsConfig),
    };
  } catch (error) {
    if (!isMissingColumnError(error)) throw error;
    const [tenant] = await db.select({
      locations: tenantsTable.scheduleWeatherLocations,
      timezone: tenantsTable.timezone,
      state: tenantsTable.businessState,
    }).from(tenantsTable).where(eq(tenantsTable.id, tenantId));
    if (!tenant) return null;
    return {
      source: "estimated",
      locations: savedWeatherLocations(tenant.locations),
      timezone: tenant.timezone,
      state: tenant.state,
      apps: [],
    };
  }
}

export async function writeStationApps(tenantId: number, apps: StationCredentials[]): Promise<void> {
  const [tenant] = await db.select({ integrationsConfig: tenantsTable.integrationsConfig }).from(tenantsTable).where(eq(tenantsTable.id, tenantId));
  const current = tenant?.integrationsConfig && typeof tenant.integrationsConfig === "object"
    ? { ...(tenant.integrationsConfig as Record<string, unknown>) }
    : {};
  current.weatherStations = apps.length === 0
    ? { connected: false }
    : { connected: true, encryptedConfig: encryptSecretConfig({ apps }) };
  await db.update(tenantsTable).set({ integrationsConfig: current }).where(eq(tenantsTable.id, tenantId));
}
