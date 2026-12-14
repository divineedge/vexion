import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useGetWeatherLocations, useUpdateWeatherLocations, getGetWeatherLocationsQueryKey } from "@workspace/api-client-react";
import type { WeatherLocationsSettings as WeatherSettings } from "@workspace/api-client-react";
import { useSettingsAutosave, useAutosaveFields } from "@/hooks/use-settings-autosave";
import { AutosaveIndicator } from "@/components/settings/AutosaveIndicator";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { useAuth } from "@/contexts/AuthContext";

type Source = "estimated" | "combined" | "stations";

export function WeatherLocationsSettings() {
  const { user } = useAuth();
  const key = [...getGetWeatherLocationsQueryKey(), { tenantId: user?.tenantId }];
  const query = useGetWeatherLocations({ query: { queryKey: key, enabled: !!user } });
  const mutation = useUpdateWeatherLocations();
  const qc = useQueryClient();
  const [text, setText] = useState("");
  const [source, setSource] = useState<Source>("estimated");
  const [ready, setReady] = useState(false);
  const [keys, setKeys] = useState<Record<string, Record<string, string>>>({});
  const [connectError, setConnectError] = useState("");
  const ids = useRef(new Map<string, string>());
  const outsideAccess = query.data?.outsideAccess !== false;
  useEffect(() => {
    if (!ready && query.data) {
      for (const location of query.data.locations) ids.current.set(location.query.toLowerCase(), location.id);
      setText(query.data.locations.map(location => location.query).join("\n"));
      const saved = query.data.source ?? "estimated";
      setSource(saved === "combined" && query.data.outsideAccess === false ? "estimated" : saved);
      setReady(true);
    }
  }, [query.data, ready]);
  const locations = useMemo(() => text.split("\n").map(value => value.trim()).filter(Boolean).map(queryText => {
    const savedKey = queryText.toLowerCase();
    if (!ids.current.has(savedKey)) ids.current.set(savedKey, crypto.randomUUID());
    return { id: ids.current.get(savedKey)!, label: queryText, query: queryText };
  }), [text]);
  const valid = locations.length <= 30 && locations.every(item => item.query.length >= 2 && item.query.length <= 160)
    && new Set(locations.map(item => item.query.toLowerCase())).size === locations.length;
  const autosave = useSettingsAutosave(async patch => {
    const saved = await mutation.mutateAsync({ data: patch as unknown as WeatherSettings });
    qc.setQueryData(key, saved);
  });
  useAutosaveFields({ locations, source }, ready, autosave.queue, valid);
  async function saveApps(stationApps: NonNullable<WeatherSettings["stationApps"]>) {
    setConnectError("");
    try {
      const saved = await mutation.mutateAsync({ data: { locations, source, stationApps } as WeatherSettings });
      qc.setQueryData(key, saved);
    } catch (error) {
      setConnectError(error instanceof Error ? error.message.replace(/^HTTP \d+ [^:]+:\s*/, "") : "The weather-station app could not be saved.");
    }
  }
  return <Card data-testid="settings-weather-locations">
    <CardHeader>
      <CardTitle>Scheduler forecast locations</CardTitle>
      <CardDescription>Choose where weather is pulled from for the schedule and for chemical application records. Customer properties do not fill the forecast selector.</CardDescription>
    </CardHeader>
    <CardContent className="space-y-4">
      {query.isError ? <div className="text-sm text-destructive">Forecast locations could not load. <Button variant="link" onClick={() => query.refetch()}>Retry</Button></div> : <>
        <div className="grid gap-4 md:grid-cols-2">
          <div className="space-y-3">
            <label htmlFor="forecast-towns" className="text-sm font-medium">Towns or ZIP codes</label>
            <Textarea id="forecast-towns" data-testid="input-forecast-towns" disabled={!ready} value={text} onChange={event => setText(event.target.value)} rows={4} placeholder={"Denver, CO\n80202\nLongmont, CO"} />
            <p className="text-xs text-muted-foreground">One per line, up to 30. Include the state with a town. The first location is the default. Changes save automatically.</p>
            {!valid && <p role="alert" className="text-sm text-destructive">Use unique locations, 2–160 characters each, and no more than 30 lines.</p>}
          </div>
          <fieldset className="space-y-3" data-testid="fieldset-weather-source">
            <legend className="text-sm font-medium">Weather source</legend>
            <RadioGroup value={source} onValueChange={value => { if (value === "estimated" || value === "stations" || (value === "combined" && outsideAccess)) setSource(value); }}>
              <label className="flex items-start gap-2 text-sm">
                <RadioGroupItem value="estimated" id="weather-source-estimated" data-testid="radio-weather-estimated" />
                <span><span className="font-medium">Estimated weather</span><span className="block text-xs text-muted-foreground">The Open-Meteo feed already used for planning.</span></span>
              </label>
              <label className={`flex items-start gap-2 text-sm ${outsideAccess ? "" : "opacity-70"}`}>
                <RadioGroupItem value="combined" id="weather-source-combined" disabled={!outsideAccess} data-testid="radio-weather-combined" />
                <span>
                  <span className="font-medium">Combined stations</span>
                  <span className="block text-xs text-muted-foreground">
                    {outsideAccess
                      ? "Read more than one station and show the average for what is coming."
                      : "Combined stations need outside weather access."}
                  </span>
                </span>
              </label>
              <label className="flex items-start gap-2 text-sm">
                <RadioGroupItem value="stations" id="weather-source-stations" data-testid="radio-weather-stations" />
                <span><span className="font-medium">Weather-station apps</span><span className="block text-xs text-muted-foreground">Each connected app supplies the nearest station to the application. If none is connected, the average estimated weather is used.</span></span>
              </label>
            </RadioGroup>
          </fieldset>
        </div>
        <div className="space-y-3" data-testid="panel-station-apps">
          <p className="text-sm font-medium">Connected weather-station apps</p>
          {(query.data?.stationApps ?? []).map(app => (
            <div key={app.id} className="rounded-md border p-3 space-y-2" data-testid={`station-app-${app.id}`}>
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-medium">{app.name}</p>
                <p className="text-xs text-muted-foreground">{app.connected ? `Connected ${app.keyHint ?? ""}` : "Not connected"}</p>
              </div>
              {app.connected ? (
                <Button type="button" variant="outline" size="sm" data-testid={`button-disconnect-${app.id}`} onClick={() => void saveApps([{ id: app.id, name: app.name, connected: false, fields: app.fields, disconnect: true }])}>Disconnect</Button>
              ) : (
                <div className="flex flex-wrap items-end gap-2">
                  {app.fields.map(field => (
                    <label key={field.name} className="space-y-1 text-xs">
                      {field.label}
                      <Input
                        type="password"
                        autoComplete="off"
                        className="h-8 w-44"
                        data-testid={`input-${app.id}-${field.name}`}
                        value={keys[app.id]?.[field.name] ?? ""}
                        onChange={event => setKeys(current => ({ ...current, [app.id]: { ...current[app.id], [field.name]: event.target.value } }))}
                      />
                    </label>
                  ))}
                  <Button
                    type="button"
                    size="sm"
                    data-testid={`button-connect-${app.id}`}
                    onClick={() => void saveApps([{ id: app.id, name: app.name, connected: true, fields: app.fields, ...keys[app.id] }])}
                  >Connect</Button>
                </div>
              )}
            </div>
          ))}
          {connectError && <p role="alert" className="text-sm text-destructive">{connectError}</p>}
        </div>
        <AutosaveIndicator status={autosave.status} hasUnsaved={autosave.hasUnsaved} onRetry={() => void autosave.retry()} />
      </>}
    </CardContent>
  </Card>;
}
