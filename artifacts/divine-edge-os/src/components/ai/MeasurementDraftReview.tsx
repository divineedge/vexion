import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { customFetch, useGetProperty, getGetPropertyQueryKey, useGetTenantSettings, getGetTenantSettingsQueryKey } from '@workspace/api-client-react';
import type { MeasurementZone } from '@/components/map/PropertySatelliteMap';

const PropertySatelliteMap = lazy(() => import('@/components/map/PropertySatelliteMap'));

const ZONE_COLORS = ['#3B82F6', '#10B981', '#F59E0B', '#EF4444', '#8B5CF6', '#06B6D4', '#84CC16', '#F97316', '#EC4899', '#6366F1'];

function zonesFromPayload(payload: Record<string, unknown>): MeasurementZone[] {
  if (!Array.isArray(payload.measurements)) return [];
  return payload.measurements.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const zone = item as MeasurementZone;
    if (!zone.id || !Array.isArray(zone.vertices)) return [];
    return [{
      ...zone,
      enabled: zone.enabled !== false,
      color: typeof zone.color === 'string' ? zone.color : '#3B82F6',
      areaSqft: Number(zone.areaSqft ?? zone.area_sqft ?? 0) || 0,
    }];
  });
}

function coord(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function MeasurementDraftReview({
  draftId,
  payload,
  onFlushReady,
}: {
  draftId: number;
  payload: Record<string, unknown>;
  onFlushReady?: (flush: () => Promise<void>) => void;
}) {
  const propertyId = Number(payload.propertyId);
  const { data: property } = useGetProperty(propertyId, {
    query: { enabled: Number.isInteger(propertyId) && propertyId > 0, queryKey: getGetPropertyQueryKey(propertyId) },
  });
  const { data: tenantSettings } = useGetTenantSettings({
    query: { queryKey: getGetTenantSettingsQueryKey() },
  });
  const payloadZones = useMemo(() => zonesFromPayload(payload), [payload]);
  const payloadLat = coord(payload.lat) ?? property?.lat ?? undefined;
  const payloadLng = coord(payload.lng) ?? property?.lng ?? undefined;
  const payloadGeofenceLat = coord(payload.geofenceLat) ?? payloadLat;
  const payloadGeofenceLng = coord(payload.geofenceLng) ?? payloadLng;
  const payloadGeofenceRadius = coord(payload.geofenceRadius) ?? property?.geofenceRadius ?? 100;
  const [zones, setZones] = useState<MeasurementZone[]>(payloadZones);
  const [pinLat, setPinLat] = useState<number | undefined>(payloadLat);
  const [pinLng, setPinLng] = useState<number | undefined>(payloadLng);
  const [geofenceLat, setGeofenceLat] = useState<number | undefined>(payloadGeofenceLat);
  const [geofenceLng, setGeofenceLng] = useState<number | undefined>(payloadGeofenceLng);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const pendingRef = useRef<Promise<void>>(Promise.resolve());
  const saveFailedRef = useRef(false);
  const pendingPinRef = useRef<{ lat: number; lng: number } | null>(null);

  useEffect(() => {
    setZones(payloadZones);
  }, [payloadZones]);

  useEffect(() => {
    const pending = pendingPinRef.current;
    if (pending && (
      payloadLat == null
      || payloadLng == null
      || Math.abs(payloadLat - pending.lat) > 1e-7
      || Math.abs(payloadLng - pending.lng) > 1e-7
    )) {
      setPinLat(pending.lat);
      setPinLng(pending.lng);
      setGeofenceLat(pending.lat);
      setGeofenceLng(pending.lng);
      return;
    }
    if (pending) pendingPinRef.current = null;
    setPinLat(payloadLat);
    setPinLng(payloadLng);
    setGeofenceLat(payloadGeofenceLat);
    setGeofenceLng(payloadGeofenceLng);
  }, [payloadLat, payloadLng, payloadGeofenceLat, payloadGeofenceLng]);

  const preferredAreaUnit = (tenantSettings?.preferredAreaUnit as 'sqft' | 'acres') ?? 'sqft';
  const settings = tenantSettings as Record<string, unknown> | undefined;
  const rawZoneTypes = settings?.measurementZoneTypes as Array<{ id: string; name: string; color: string; mode?: 'area' | 'linear' | 'both' }> | undefined;
  const satelliteMeasurementMode = settings?.satelliteMeasurementMode === 'area' || settings?.satelliteMeasurementMode === 'linear'
    ? settings.satelliteMeasurementMode
    : 'both';
  const zoneTypes = rawZoneTypes && rawZoneTypes.length > 0
    ? rawZoneTypes.map((zt) => ({ ...zt, mode: zt.mode ?? 'area' as const }))
    : ((tenantSettings?.measurementZoneLabels as string[] | undefined) ?? ['Front Lawn', 'Back Yard', 'Bed Areas', 'Side Yard', 'Common Area'])
      .map((name, i) => ({ id: String(i + 1), name, color: ZONE_COLORS[i % ZONE_COLORS.length], mode: 'area' as const }));

  const queueSave = (body: Record<string, unknown>, failedMessage: string) => {
    setSaving(true);
    setError('');
    saveFailedRef.current = false;
    const work = customFetch(`/api/ai-employee-drafts/${draftId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).then(() => undefined).catch((caught: unknown) => {
      const message = caught instanceof Error ? caught.message.replace(/^HTTP \d+ [^:]+:\s*/, '') : failedMessage;
      setError(message);
      saveFailedRef.current = true;
    }).finally(() => {
      setSaving(false);
    });
    pendingRef.current = pendingRef.current.then(() => work).then(() => undefined);
    return work;
  };

  const saveZones = (next: MeasurementZone[]) => {
    setZones(next);
    return queueSave({ measurements: next, replace: true }, 'Those measurements were not saved on the draft');
  };

  const savePin = (lat: number, lng: number) => {
    pendingPinRef.current = { lat, lng };
    setPinLat(lat);
    setPinLng(lng);
    setGeofenceLat(lat);
    setGeofenceLng(lng);
    return queueSave({
      pinMove: 'location',
      lat,
      lng,
      geofenceLat: lat,
      geofenceLng: lng,
    }, 'That property pin was not saved on the draft');
  };

  useEffect(() => {
    onFlushReady?.(async () => {
      await pendingRef.current;
      if (saveFailedRef.current) throw new Error(error || 'Those draft map changes were not saved');
    });
  }, [onFlushReady, error]);

  const address = property?.address
    ?? (typeof payload.address === 'string' ? payload.address : '')
    ?? '';
  const name = typeof payload.name === 'string' && payload.name.trim()
    ? payload.name.trim()
    : address;

  return (
    <div className="space-y-3" data-testid={`hub-draft-measurements-${draftId}`}>
      <div>
        <p className="text-sm font-medium">{name || 'Property measurement'}</p>
        {address && name !== address && <p className="text-xs text-muted-foreground">{address}</p>}
        <p className="text-sm text-muted-foreground">
          Drawn areas, the property pin, and the geofence stay on this draft until you Approve and Convert. Drag the pin or a dot to edit. Reject leaves the property unchanged.
          {saving && <span className="ml-2 text-primary animate-pulse">Saving...</span>}
        </p>
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
      {!propertyId && <p className="text-sm text-destructive">This draft is missing the property.</p>}
      {propertyId > 0 && (
        <Suspense fallback={<div className="h-80 flex items-center justify-center text-muted-foreground">Loading map...</div>}>
          <PropertySatelliteMap
            lat={pinLat}
            lng={pinLng}
            address={address}
            measurementPolygons={zones}
            geofenceRadius={payloadGeofenceRadius}
            geofenceLat={geofenceLat}
            geofenceLng={geofenceLng}
            preferredAreaUnit={preferredAreaUnit}
            defaultMeasurementMode={satelliteMeasurementMode}
            zoneTypes={zoneTypes}
            onPinChange={(lat, lng) => { void savePin(lat, lng); }}
            onMeasurementsChange={(next) => { void saveZones(next); }}
          />
        </Suspense>
      )}
    </div>
  );
}
