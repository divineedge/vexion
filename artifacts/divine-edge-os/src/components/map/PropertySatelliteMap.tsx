/**
 * PropertySatelliteMap
 * Interactive satellite map. Dots stay draggable after they are placed and after a save.
 * Features: draggable pin, polygon measurement zones, geofence circle, quick quote.
 */
import React, { useEffect, useRef, useCallback, useState } from 'react';
import 'leaflet/dist/leaflet.css';
import { geofenceRadiusForDisplay, geofenceRadiusToMeters } from '@/lib/geofenceUnits';
import { appendPlacedVertex, canSaveSection, clickClosesShape, copyVertex, formatArea, formatLinearFeet, measureSection, replaceVertex, savedMeasurementZones, withoutLastVertex, type MeasurementCapture } from '@/lib/satelliteMeasurements';
import { addSatelliteTileLayer, addStreetNameLayer, type SatelliteStatus } from '@/lib/satelliteTiles';

export interface MeasurementZone {
  id: string;
  label: string;
  zoneTypeId?: string;
  /** Array of [lat, lng] pairs. Open polyline path when mode is 'linear', closed polygon ring otherwise. */
  vertices: [number, number][];
  /** Polygon area in sqft. 0 for linear zones. */
  areaSqft: number;
  /** Perimeter or path length in feet. */
  lengthFt?: number | null;
  /** Same area, stored under the measurement record name. */
  area_sqft?: number;
  /** Same perimeter, stored under the measurement record name. */
  perimeter_linear_feet?: number;
  /** What this section was captured for. Absent means 'area' on older zones. */
  mode?: MeasurementCapture;
  /** Linear only. True when the drawer closed the path back to the first dot. Absent stays an open line. */
  closed?: boolean;
  enabled: boolean;
  color: string;
}

export interface ZoneType {
  id: string;
  name: string;
  color: string;
  /** Default measurement mode when drawing a zone of this type. Defaults to 'area' when absent. */
  mode?: MeasurementCapture;
}

interface PropertySatelliteMapProps {
  lat?: number | null;
  lng?: number | null;
  address?: string;
  measurementPolygons?: MeasurementZone[];
  geofenceRadius?: number;
  geofenceLat?: number | null;
  geofenceLng?: number | null;
  /** Unit used to display and edit the geofence radius. The radius prop and all callbacks always use meters. */
  geofenceUnit?: 'm' | 'ft';
  preferredAreaUnit?: 'sqft' | 'acres';
  /** Structured zone types from tenant settings — preferred over defaultZoneLabels */
  zoneTypes?: ZoneType[];
  /** @deprecated use zoneTypes instead */
  defaultZoneLabels?: string[];
  onPinChange?: (lat: number, lng: number) => void;
  /** Company default for a new section: area, linear perimeter, or both. */
  defaultMeasurementMode?: MeasurementCapture;
  onMeasurementsChange?: (zones: MeasurementZone[], totalSqft: number, totalPerimeterFt?: number) => void;
  onGeofenceChange?: (lat: number, lng: number, radius: number) => void;
  readonly?: boolean;
  /** Keep the property pin and geofence as they are. Measurement drawing stays available. */
  lockLocation?: boolean;
}

const ZONE_COLORS = [
  '#3B82F6', '#10B981', '#F59E0B', '#EF4444', '#8B5CF6',
  '#06B6D4', '#84CC16', '#F97316', '#EC4899', '#6366F1',
];

function formatZoneMeasurement(zone: MeasurementZone, areaUnit: 'sqft' | 'acres'): string {
  const area = zone.area_sqft ?? zone.areaSqft ?? 0;
  const perimeter = zone.perimeter_linear_feet ?? zone.lengthFt ?? 0;
  if (zone.mode === 'both' || (area > 0 && perimeter > 0)) {
    return `${formatArea(area, areaUnit)} · ${formatLinearFeet(perimeter)}`;
  }
  if (zone.mode === 'linear') return formatLinearFeet(perimeter);
  return formatArea(area, areaUnit);
}

function sectionTotals(zones: MeasurementZone[]) {
  return zones.filter(zone => zone.enabled).reduce((totals, zone) => ({
    area: totals.area + (zone.area_sqft ?? zone.areaSqft ?? 0),
    perimeter: totals.perimeter + (zone.perimeter_linear_feet ?? zone.lengthFt ?? 0),
  }), { area: 0, perimeter: 0 });
}

function generateId(): string {
  return Math.random().toString(36).slice(2, 9);
}

function vertexIcon(L: typeof import('leaflet'), color: string) {
  const safe = /^#[0-9A-Fa-f]{6}$/.test(color) ? color : '#F59E0B';
  return L.divIcon({
    className: 'property-measure-vertex',
    html: `<span style="display:block;box-sizing:border-box;width:16px;height:16px;border-radius:9999px;background:#fff;border:3px solid ${safe};box-shadow:0 1px 3px rgba(0,0,0,.55);cursor:grab"></span>`,
    iconSize: [16, 16],
    iconAnchor: [8, 8],
  });
}

const DEFAULT_ZONE_TYPES: ZoneType[] = [
  { id: '1', name: 'Front Lawn', color: '#3B82F6', mode: 'area' },
  { id: '2', name: 'Back Yard', color: '#10B981', mode: 'area' },
  { id: '3', name: 'Bed Areas', color: '#F59E0B', mode: 'area' },
  { id: '4', name: 'Side Yard', color: '#EF4444', mode: 'area' },
  { id: '5', name: 'Common Area', color: '#8B5CF6', mode: 'area' },
  { id: '6', name: 'Fence Line', color: '#06B6D4', mode: 'linear' },
];

export default function PropertySatelliteMap({
  lat,
  lng,
  address,
  measurementPolygons = [],
  geofenceRadius = 100,
  geofenceLat,
  geofenceLng,
  geofenceUnit = 'm',
  preferredAreaUnit = 'sqft',
  defaultMeasurementMode = 'both',
  zoneTypes,
  defaultZoneLabels,
  onPinChange,
  onMeasurementsChange,
  onGeofenceChange,
  readonly = false,
  lockLocation = false,
}: PropertySatelliteMapProps) {
  // Resolve effective zone types: prefer structured zoneTypes, fall back to legacy labels, then built-in defaults.
  // Legacy labels carry no mode info, so they always resolve to 'area'.
  const effectiveZoneTypes: ZoneType[] = React.useMemo(() => {
    if (zoneTypes && zoneTypes.length > 0) return zoneTypes.map(zt => ({ ...zt, mode: zt.mode ?? 'area' }));
    if (defaultZoneLabels && defaultZoneLabels.length > 0) {
      return defaultZoneLabels.map((name, i) => ({
        id: String(i + 1),
        name,
        color: ZONE_COLORS[i % ZONE_COLORS.length],
        mode: 'area' as const,
      }));
    }
    return DEFAULT_ZONE_TYPES;
  }, [zoneTypes, defaultZoneLabels]);
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<import('leaflet').Map | null>(null);
  const markersRef = useRef<{
    pin?: import('leaflet').Marker;
    geofenceCircle?: import('leaflet').Circle;
    polygons: Array<{ id: string; layer: import('leaflet').Polygon | import('leaflet').Polyline }>;
    drawingLayer?: import('leaflet').Polygon;
    tempPoints?: import('leaflet').Polyline;
    tempDots?: import('leaflet').LayerGroup;
    vertexHandles?: import('leaflet').LayerGroup;
  }>({ polygons: [] });

  const [zones, setZones] = useState<MeasurementZone[]>(() => savedMeasurementZones<MeasurementZone>(measurementPolygons));
  const [drawingMode, setDrawingMode] = useState(false);
  const [drawingPoints, setDrawingPoints] = useState<[number, number][]>([]);
  const drawingPointsRef = useRef<[number, number][]>([]);
  const [selectedZoneTypeId, setSelectedZoneTypeId] = useState<string>('');
  const [areaLabel, setAreaLabel] = useState('');
  const areaLabelTouchedRef = useRef(false);
  const [editingGeofence, setEditingGeofence] = useState(false);
  const [currentLat, setCurrentLat] = useState(lat ?? 25.7617);
  const [currentLng, setCurrentLng] = useState(lng ?? -80.1918);
  // localGeofenceRadius is in the display unit (ft or m); geofenceRadius prop is always meters
  const [satelliteStatus, setSatelliteStatus] = useState<SatelliteStatus>('loading');
  const [localGeofenceRadius, setLocalGeofenceRadius] = useState(() =>
    geofenceRadiusForDisplay(geofenceRadius, geofenceUnit)
  );
  const [mapReady, setMapReady] = useState(false);
  const [editingZoneId, setEditingZoneId] = useState<string | null>(null);
  const onPinChangeRef = useRef(onPinChange);
  const onGeofenceChangeRef = useRef(onGeofenceChange);
  const onMeasurementsChangeRef = useRef(onMeasurementsChange);
  const geofenceRadiusMRef = useRef(geofenceRadius);
  const zonesRef = useRef(zones);
  const draggingVertexRef = useRef(false);
  const draggingPinRef = useRef(false);
  const pendingPinRef = useRef<{ lat: number; lng: number } | null>(null);
  const suppressMapClickRef = useRef(false);
  const isDrawingRef = useRef(false);
  const commitZoneVertexRef = useRef<(zoneId: string, index: number, point: [number, number]) => void>(() => {});

  // Leaflet event handlers are registered once when the map is initialized. Keep their
  // dependencies current so a pin drag never calls an old callback or sends display feet
  // to an API that always stores meters.
  useEffect(() => {
    onPinChangeRef.current = onPinChange;
    onGeofenceChangeRef.current = onGeofenceChange;
    onMeasurementsChangeRef.current = onMeasurementsChange;
  }, [onPinChange, onGeofenceChange, onMeasurementsChange]);

  useEffect(() => {
    const displayRadius = geofenceRadiusForDisplay(geofenceRadius, geofenceUnit);
    setLocalGeofenceRadius(displayRadius);
    geofenceRadiusMRef.current = geofenceRadius;
  }, [geofenceRadius, geofenceUnit]);

  useEffect(() => {
    geofenceRadiusMRef.current = geofenceRadiusToMeters(localGeofenceRadius, geofenceUnit);
  }, [localGeofenceRadius, geofenceUnit]);

  zonesRef.current = zones;

  // Sync zones from props when they change externally. A drag in progress keeps
  // the dot under the pointer until it is released and saved.
  useEffect(() => {
    if (draggingVertexRef.current) return;
    setZones(savedMeasurementZones<MeasurementZone>(measurementPolygons));
  }, [measurementPolygons]);

  // The saved property pin is the source of truth. Keep both the marker and viewport
  // centered on it when coordinates load or change after a drag/save.
  useEffect(() => {
    if (
      !mapReady
      || !mapRef.current
      || !markersRef.current.pin
      || lat == null
      || lng == null
    ) return;

    // A drag saves immediately. A slower geofence reload can still carry the
    // previous pin. Keep the dropped point until the saved coordinates match it.
    if (draggingPinRef.current) return;
    const pending = pendingPinRef.current;
    if (pending && (Math.abs(lat - pending.lat) > 1e-7 || Math.abs(lng - pending.lng) > 1e-7)) {
      markersRef.current.pin.setLatLng([pending.lat, pending.lng]);
      markersRef.current.geofenceCircle?.setLatLng([pending.lat, pending.lng]);
      setCurrentLat(pending.lat);
      setCurrentLng(pending.lng);
      return;
    }
    if (pending) pendingPinRef.current = null;

    const nextPosition: [number, number] = [lat, lng];
    markersRef.current.pin.setLatLng(nextPosition);
    // Recentering while a section is being drawn slides the first dot toward
    // the middle of the satellite. The dot stays on the ground point that was placed.
    if (!isDrawingRef.current) {
      mapRef.current.setView(nextPosition, Math.max(mapRef.current.getZoom(), 18), { animate: false });
    }
    setCurrentLat(lat);
    setCurrentLng(lng);
  }, [lat, lng, mapReady]);

  // Keep selectedZoneTypeId in sync with effectiveZoneTypes (default to first)
  useEffect(() => {
    if (effectiveZoneTypes.length > 0) {
      setSelectedZoneTypeId(prev => {
        const stillExists = effectiveZoneTypes.some(z => z.id === prev);
        return stillExists ? prev : effectiveZoneTypes[0].id;
      });
    }
  }, [effectiveZoneTypes]);

  useEffect(() => {
    const selected = effectiveZoneTypes.find(zone => zone.id === selectedZoneTypeId);
    if (!selected || areaLabelTouchedRef.current) return;
    setAreaLabel(selected.name);
  }, [effectiveZoneTypes, selectedZoneTypeId]);

  // Initialize map
  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;

    let isMounted = true;
    let resizeObserver: ResizeObserver | null = null;
    import('leaflet').then(async (L) => {
      if (!isMounted || !mapContainerRef.current || mapRef.current) return;

      // Fix default marker icons
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      delete (L.Icon.Default.prototype as any)._getIconUrl;
      L.Icon.Default.mergeOptions({
        iconRetinaUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/images/marker-icon-2x.png',
        iconUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/images/marker-icon.png',
        shadowUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/images/marker-shadow.png',
      });

      const initLat = lat ?? 25.7617;
      const initLng = lng ?? -80.1918;

      // Window resizes are handled below. Leaflet's own handler pans, which
      // slides a dot that was just placed toward the middle of the frame.
      const map = L.map(mapContainerRef.current!, { zoomControl: true, maxZoom: 22, trackResize: false }).setView([initLat, initLng], 20);
      mapRef.current = map;
      // The first mousedown focuses this container. Leaflet then restores only
      // the window scroll, but the property page scrolls inside the app shell.
      // That focus scroll slides the satellite under the cursor, so the first
      // vertex is stored toward the middle of the map. Later clicks skip the
      // focus. Keep the shell where it is.
      const container = map.getContainer();
      const focusWithoutScroll = container.focus.bind(container);
      container.focus = (options?: FocusOptions) => {
        focusWithoutScroll({ ...(options ?? {}), preventScroll: true });
      };

      addSatelliteTileLayer(L, map, setSatelliteStatus);
      addStreetNameLayer(L, map);

      // Property pin stays draggable. Street names are a non-interactive overlay.
      const pin = L.marker([initLat, initLng], { draggable: !readonly && !lockLocation })
        .addTo(map)
        .bindPopup(address ?? 'Property');
      markersRef.current.pin = pin;
      const pinElement = pin.getElement();
      if (pinElement) pinElement.dataset.testid = 'property-pin';

      if (!readonly) {
        pin.on('dragstart', () => {
          draggingPinRef.current = true;
        });
        pin.on('drag', () => {
          const pos = pin.getLatLng();
          // Geofence is locked to the pin — follow it live while dragging.
          markersRef.current.geofenceCircle?.setLatLng(pos);
        });
        pin.on('dragend', () => {
          const pos = pin.getLatLng();
          draggingPinRef.current = false;
          pendingPinRef.current = { lat: pos.lat, lng: pos.lng };
          setCurrentLat(pos.lat);
          setCurrentLng(pos.lng);
          markersRef.current.geofenceCircle?.setLatLng(pos);
          // One save writes the pin and the geofence center together.
          onPinChangeRef.current?.(pos.lat, pos.lng);
        });
      }

      // Geofence circle
      const gLat = geofenceLat ?? initLat;
      const gLng = geofenceLng ?? initLng;
      const circle = L.circle([gLat, gLng], {
        radius: geofenceRadius,
        color: '#3B82F6',
        fillColor: '#3B82F6',
        fillOpacity: 0.08,
        weight: 2,
        dashArray: '6 4',
        interactive: false,
      }).addTo(map);
      markersRef.current.geofenceCircle = circle;

      // The frame is sized with CSS after this map is created. Clicks stay
      // disabled until that size is real, so the first dot is not stored at the
      // center of a map Leaflet still thinks is tiny. Once a dot is down, or
      // the user is about to place one, a later size change must not pan:
      // Leaflet's pan keeps the old center and slides that dot toward the middle.
      const publishReady = () => {
        const frame = mapContainerRef.current;
        if (!isMounted || !frame) return;
        if (frame.clientWidth < 2 || frame.clientHeight < 2) return;
        const dotIsDown = isDrawingRef.current || drawingPointsRef.current.length > 0;
        map.invalidateSize({ animate: false, pan: !dotIsDown });
        setMapReady(true);
      };
      if (mapContainerRef.current) {
        resizeObserver = new ResizeObserver(() => publishReady());
        resizeObserver.observe(mapContainerRef.current);
      }
      publishReady();
      requestAnimationFrame(publishReady);
    });

    return () => {
      isMounted = false;
      resizeObserver?.disconnect();
      if (mapRef.current) {
        mapRef.current.remove();
        mapRef.current = null;
        markersRef.current = { polygons: [] };
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep Leaflet's circle aligned with the persisted geofence after a save, refetch, or
  // tenant display-unit change. Its radius is always meters, independent of the editor.
  useEffect(() => {
    const circle = markersRef.current.geofenceCircle;
    if (!mapReady || !circle) return;
    const pending = pendingPinRef.current;
    circle.setLatLng(pending
      ? [pending.lat, pending.lng]
      : [
        geofenceLat ?? lat ?? 25.7617,
        geofenceLng ?? lng ?? -80.1918,
      ]).setRadius(geofenceRadius);
  }, [mapReady, geofenceLat, geofenceLng, geofenceRadius, lat, lng]);

  // Draw stored zones (polygons or open polylines) whenever map is ready or zones change
  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    import('leaflet').then((L) => {
      const map = mapRef.current;
      if (!map) return;

      // Remove old zone layers
      markersRef.current.polygons.forEach(({ layer }) => map.removeLayer(layer));
      markersRef.current.polygons = [];

      zones.forEach((zone, i) => {
        const vertices = Array.isArray(zone.vertices) ? zone.vertices : [];
        const color = zone.color || ZONE_COLORS[i % ZONE_COLORS.length];
        const popup = `<b>${zone.label}</b><br/>${formatZoneMeasurement(zone, preferredAreaUnit)}`;
        const linearClosed = zone.mode === 'linear' && zone.closed === true;
        if (zone.mode === 'linear' && !linearClosed) {
          if (vertices.length < 2) return;
          const line = L.polyline(vertices, {
            interactive: !drawingMode,
            color,
            weight: zone.enabled ? 4 : 2,
            opacity: zone.enabled ? 1 : 0.4,
            dashArray: zone.enabled ? undefined : '4 4',
          })
            .addTo(map)
            .bindPopup(popup);
          markersRef.current.polygons.push({ id: zone.id, layer: line });
        } else if (linearClosed) {
          if (vertices.length < 3) return;
          const ring = [...vertices, vertices[0]];
          const line = L.polyline(ring, {
            interactive: !drawingMode,
            color,
            weight: zone.enabled ? 4 : 2,
            opacity: zone.enabled ? 1 : 0.4,
            dashArray: zone.enabled ? undefined : '4 4',
          })
            .addTo(map)
            .bindPopup(popup);
          markersRef.current.polygons.push({ id: zone.id, layer: line });
        } else {
          if (vertices.length < 3) return;
          const poly = L.polygon(vertices, {
            interactive: !drawingMode,
            color,
            fillColor: color,
            fillOpacity: zone.enabled ? 0.25 : 0.05,
            weight: 2,
            opacity: zone.enabled ? 1 : 0.4,
          })
            .addTo(map)
            .bindPopup(popup);
          markersRef.current.polygons.push({ id: zone.id, layer: poly });
        }
      });
    });
  }, [mapReady, zones, preferredAreaUnit, drawingMode]);

  // Distance (in screen pixels) between two lat/lng points, using the current map projection.
  const pixelDistance = useCallback(
    (a: [number, number], b: [number, number]) => {
      const map = mapRef.current;
      if (!map) return Infinity;
      const pa = map.latLngToContainerPoint(a);
      const pb = map.latLngToContainerPoint(b);
      return Math.hypot(pa.x - pb.x, pa.y - pb.y);
    },
    []
  );

  const FIRST_POINT_HIT_RADIUS_PX = 16;

  // Area, linear, or both comes from the Settings zone type. The area name
  // does not switch it. Linear can close on the first dot the same way a ring can.
  const selectedZoneType = effectiveZoneTypes.find(z => z.id === selectedZoneTypeId);
  const drawMode: MeasurementCapture = selectedZoneType?.mode ?? defaultMeasurementMode;
  const drawModeRef = useRef(drawMode);
  useEffect(() => {
    drawModeRef.current = drawMode;
  });
  isDrawingRef.current = drawingMode;

  // The dot is the ground point under the cursor after the map size matches the frame.
  // A stale map size otherwise stores that click toward the middle of the satellite.
  const latLngWhereClicked = useCallback((e: import('leaflet').LeafletMouseEvent): [number, number] => {
    const map = mapRef.current;
    if (!map) return copyVertex([e.latlng.lat, e.latlng.lng]);
    const frame = map.getContainer();
    const size = map.getSize();
    if (size.x !== frame.clientWidth || size.y !== frame.clientHeight) {
      // Sync the size without moving the ground under the cursor.
      map.invalidateSize({ animate: false, pan: false });
    }
    const pixel = e.originalEvent
      ? map.mouseEventToContainerPoint(e.originalEvent)
      : map.latLngToContainerPoint(e.latlng);
    const atCursor = map.containerPointToLatLng(pixel);
    return copyVertex([atCursor.lat, atCursor.lng]);
  }, []);

  // Handle map clicks for drawing
  const handleMapClick = useCallback((e: import('leaflet').LeafletMouseEvent) => {
    if (suppressMapClickRef.current) return;
    const points = drawingPointsRef.current;
    const placed = latLngWhereClicked(e);
    // Save outside a state updater: React may replay updaters, but a closing click
    // must persist exactly one zone. The first dot is not moved.
    if (points.length > 0 && clickClosesShape(points.length, pixelDistance(points[0], placed), FIRST_POINT_HIT_RADIUS_PX)) {
      finishZoneRef.current(points, true);
      return;
    }
    const next = appendPlacedVertex(points, placed);
    drawingPointsRef.current = next;
    setDrawingPoints(next);
  }, [latLngWhereClicked, pixelDistance]);

  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    const map = mapRef.current;
    const pin = markersRef.current.pin;
    const pinElement = pin?.getElement();
    if (pinElement) pinElement.style.pointerEvents = drawingMode ? 'none' : '';
    if (drawingMode || readonly) pin?.dragging?.disable();
    else pin?.dragging?.enable();
    // Saved outlines sit above the map. While drawing, let the click through
    // immediately. The redraw that follows is async and would otherwise swallow
    // the first dot of the next area.
    markersRef.current.polygons.forEach(({ layer }) => {
      const element = layer.getElement?.();
      if (element instanceof SVGElement || element instanceof HTMLElement) {
        element.style.pointerEvents = drawingMode ? 'none' : '';
      }
    });
    if (drawingMode) {
      map.closePopup();
      map.getContainer().style.cursor = 'crosshair';
      map.on('click', handleMapClick);
    } else {
      map.getContainer().style.cursor = '';
      map.off('click', handleMapClick);
      // Clear temporary drawing visuals
      import('leaflet').then((L) => {
        if (markersRef.current.tempPoints) {
          map.removeLayer(markersRef.current.tempPoints);
          markersRef.current.tempPoints = undefined;
        }
        if (markersRef.current.tempDots) {
          map.removeLayer(markersRef.current.tempDots);
          markersRef.current.tempDots = undefined;
        }
      });
    }
    return () => {
      map.off('click', handleMapClick);
    };
  }, [drawingMode, handleMapClick, mapReady, readonly]);

  // Draw temporary polyline while drawing. Dots are markers so each one can be dragged.
  useEffect(() => {
    if (!mapReady || !mapRef.current || !drawingMode) return;
    const map = mapRef.current;
    let cancelled = false;
    import('leaflet').then((L) => {
      if (cancelled || mapRef.current !== map) return;
      if (markersRef.current.tempPoints) map.removeLayer(markersRef.current.tempPoints);
      if (markersRef.current.tempDots) map.removeLayer(markersRef.current.tempDots);
      markersRef.current.tempPoints = undefined;
      markersRef.current.tempDots = undefined;
      if (drawingPoints.length === 0) return;
      const line = L.polyline(drawingPoints, { color: '#F59E0B', weight: 2, dashArray: '6 3', interactive: false }).addTo(map);
      markersRef.current.tempPoints = line;
      const dots = L.layerGroup().addTo(map);
      drawingPoints.forEach((point, index) => {
        const marker = L.marker(point, {
          draggable: true,
          autoPan: false,
          icon: vertexIcon(L, '#F59E0B'),
          zIndexOffset: 700,
          keyboard: false,
        });
        marker.on('add', () => {
          const placed = drawingPointsRef.current[index] ?? point;
          marker.setLatLng(placed);
          const element = marker.getElement();
          if (!element) return;
          element.dataset.testid = 'measurement-draft-vertex';
          element.dataset.lat = String(placed[0]);
          element.dataset.lng = String(placed[1]);
          element.setAttribute('aria-label', `Move placed dot ${index + 1}`);
        });
        let dragged = false;
        marker.on('dragstart', () => {
          dragged = false;
          draggingVertexRef.current = true;
          suppressMapClickRef.current = true;
        });
        marker.on('drag', () => {
          dragged = true;
          const latLng = marker.getLatLng();
          const next = replaceVertex(drawingPointsRef.current, index, [latLng.lat, latLng.lng]);
          drawingPointsRef.current = next;
          markersRef.current.tempPoints?.setLatLngs(next);
        });
        marker.on('dragend', () => {
          draggingVertexRef.current = false;
          const latLng = marker.getLatLng();
          const next = replaceVertex(drawingPointsRef.current, index, [latLng.lat, latLng.lng]);
          drawingPointsRef.current = next;
          setDrawingPoints(next);
          window.setTimeout(() => { suppressMapClickRef.current = false; }, 0);
        });
        marker.on('click', (event) => {
          L.DomEvent.stopPropagation(event);
          if (dragged) {
            dragged = false;
            return;
          }
          if (index === 0 && clickClosesShape(drawingPointsRef.current.length, 0, FIRST_POINT_HIT_RADIUS_PX)) {
            finishZoneRef.current(drawingPointsRef.current, true);
          }
        });
        dots.addLayer(marker);
      });
      markersRef.current.tempDots = dots;
    });
    return () => { cancelled = true; };
  }, [drawingPoints, drawingMode, mapReady]);

  // Saved outlines keep a handle on every dot so a later property change can be traced again.
  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    const map = mapRef.current;
    let cancelled = false;
    if (markersRef.current.vertexHandles) {
      map.removeLayer(markersRef.current.vertexHandles);
      markersRef.current.vertexHandles = undefined;
    }
    if (drawingMode || readonly) return;
    import('leaflet').then((L) => {
      if (cancelled || mapRef.current !== map) return;
      const handles = L.layerGroup().addTo(map);
      zones.forEach((zone) => {
        const vertices = Array.isArray(zone.vertices) ? zone.vertices : [];
        vertices.forEach((point, index) => {
          const marker = L.marker(point, {
            draggable: true,
            autoPan: false,
            icon: vertexIcon(L, zone.color),
            zIndexOffset: 800,
            keyboard: false,
          });
          marker.on('add', () => {
            marker.setLatLng(point);
            const element = marker.getElement();
            if (!element) return;
            element.dataset.testid = 'measurement-vertex';
            element.dataset.lat = String(point[0]);
            element.dataset.lng = String(point[1]);
            element.setAttribute('aria-label', `Move dot ${index + 1} on ${zone.label}`);
          });
          marker.on('dragstart', () => { draggingVertexRef.current = true; });
          marker.on('drag', () => {
            const latLng = marker.getLatLng();
            const current = zonesRef.current.find(item => item.id === zone.id);
            const layer = markersRef.current.polygons.find(item => item.id === zone.id)?.layer;
            if (!current || !layer) return;
            layer.setLatLngs(replaceVertex(current.vertices, index, [latLng.lat, latLng.lng]));
          });
          marker.on('dragend', () => {
            draggingVertexRef.current = false;
            const latLng = marker.getLatLng();
            commitZoneVertexRef.current(zone.id, index, [latLng.lat, latLng.lng]);
          });
          handles.addLayer(marker);
        });
      });
      markersRef.current.vertexHandles = handles;
    });
    return () => {
      cancelled = true;
      if (markersRef.current.vertexHandles && mapRef.current) {
        mapRef.current.removeLayer(markersRef.current.vertexHandles);
        markersRef.current.vertexHandles = undefined;
      }
    };
  }, [zones, drawingMode, mapReady, readonly]);

  const finishZone = (pointsOverride?: [number, number][], closedOverride?: boolean) => {
    const source = pointsOverride ?? drawingPointsRef.current;
    const points = source.map(copyVertex);
    const mode = drawModeRef.current;
    const closed = closedOverride ?? mode !== 'linear';
    if (!canSaveSection(mode, points.length)) return;
    if (closed && points.length < 3) return;
    // Resolve the selected zone type (fall back to index-based color if not found).
    // The typed name is only a label. Area, linear, or both stays the Settings zone type.
    const selectedType = effectiveZoneTypes.find(z => z.id === selectedZoneTypeId) ?? effectiveZoneTypes[zones.length % effectiveZoneTypes.length];
    const measured = measureSection(points, mode, closed);
    const newZone: MeasurementZone = {
      id: generateId(),
      label: areaLabel.trim() || selectedType?.name || 'Zone',
      zoneTypeId: selectedType?.id,
      vertices: points,
      ...measured,
      mode,
      ...(mode === 'linear' && closed ? { closed: true } : {}),
      enabled: true,
      color: selectedType?.color ?? ZONE_COLORS[zones.length % ZONE_COLORS.length],
    };
    const next = [...zones, newZone];
    zonesRef.current = next;
    setZones(next);
    setDrawingMode(false);
    drawingPointsRef.current = [];
    setDrawingPoints([]);
    const totals = sectionTotals(next);
    onMeasurementsChange?.(next, totals.area, totals.perimeter);
  };

  // Assigned during render so a click on the first dot closes the outline the user just drew.
  const finishZoneRef = useRef(finishZone);
  finishZoneRef.current = finishZone;

  const cancelDrawing = () => {
    setDrawingMode(false);
    drawingPointsRef.current = [];
    setDrawingPoints([]);
  };

  const undoLastPoint = () => {
    const next = withoutLastVertex(drawingPointsRef.current);
    drawingPointsRef.current = next;
    setDrawingPoints(next);
  };

  const commitZoneVertex = (zoneId: string, index: number, point: [number, number]) => {
    const next = zonesRef.current.map(zone => {
      if (zone.id !== zoneId) return zone;
      const vertices = replaceVertex(zone.vertices, index, point);
      const mode = zone.mode ?? 'area';
      return { ...zone, vertices, ...measureSection(vertices, mode, zone.closed === true) };
    });
    zonesRef.current = next;
    setZones(next);
    const totals = sectionTotals(next);
    onMeasurementsChangeRef.current?.(next, totals.area, totals.perimeter);
  };
  commitZoneVertexRef.current = commitZoneVertex;

  const startDrawing = (typeId = selectedZoneTypeId) => {
    if (readonly || !mapReady) return;
    const typeChanged = typeId !== selectedZoneTypeId;
    setSelectedZoneTypeId(typeId);
    // The area name does not change the Settings measurement type.
    if (typeChanged) {
      const nextType = effectiveZoneTypes.find(type => type.id === typeId);
      areaLabelTouchedRef.current = false;
      if (nextType) setAreaLabel(nextType.name);
    }
    setEditingGeofence(false);
    drawingPointsRef.current = [];
    setDrawingPoints([]);
    setDrawingMode(true);
  };

  const removeZone = (id: string) => {
    const next = zones.filter(z => z.id !== id);
    setZones(next);
    const totals = sectionTotals(next);
    onMeasurementsChange?.(next, totals.area, totals.perimeter);
  };

  const toggleZone = (id: string) => {
    const next = zones.map(z => z.id === id ? { ...z, enabled: !z.enabled } : z);
    setZones(next);
    const totals = sectionTotals(next);
    onMeasurementsChange?.(next, totals.area, totals.perimeter);
  };

  const renameZone = (id: string, label: string) => {
    if (!label.trim()) return;
    const next = zones.map(z => z.id === id ? { ...z, label: label.trim() } : z);
    setZones(next);
    const totals = sectionTotals(next);
    onMeasurementsChange?.(next, totals.area, totals.perimeter);
  };

  const clearAll = () => {
    setZones([]);
    onMeasurementsChange?.([], 0, 0);
  };

  const startOver = () => {
    clearAll();
    cancelDrawing();
  };

  const saveGeofence = () => {
    if (!mapRef.current) return;
    const pin = markersRef.current.pin;
    const pos = pin?.getLatLng();
    const cLat = pos?.lat ?? currentLat;
    const cLng = pos?.lng ?? currentLng;
    // Always store/callback in meters regardless of display unit
    const radiusM = geofenceRadiusToMeters(localGeofenceRadius, geofenceUnit);
    import('leaflet').then((_L) => {
      markersRef.current.geofenceCircle?.setLatLng([cLat, cLng]).setRadius(radiusM);
    });
    onGeofenceChange?.(cLat, cLng, radiusM);
    setEditingGeofence(false);
  };

  const enabledTotals = sectionTotals(zones);
  const totalEnabledSqft = enabledTotals.area;
  const totalEnabledLengthFt = enabledTotals.perimeter;
  const liveMeasurement = drawingPoints.length > 0 ? measureSection(drawingPoints, drawMode) : null;

  return (
    <div className="flex flex-col gap-3">
      {!readonly && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2" data-testid="measurement-controls">
          {/* Long zone names stay inside this box. A native select's min content
              width would otherwise paint over Measure. */}
          <div className="flex min-w-[9rem] max-w-[22rem] flex-1 basis-[22rem] items-center gap-1.5 overflow-hidden">
            {selectedZoneType ? (
              <div className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: selectedZoneType.color }} />
            ) : null}
            <select
              aria-label="Measurement type"
              title={selectedZoneType
                ? `${selectedZoneType.name}. Measures ${selectedZoneType.mode === 'linear' ? 'linear feet' : selectedZoneType.mode === 'both' ? 'area and linear feet' : 'area'} from Settings.`
                : 'Zone type for the next measurement. Area, linear, or both comes from Settings.'}
              className="min-w-0 flex-1 truncate rounded border bg-background px-2 py-1.5 text-sm"
              value={selectedZoneTypeId}
              onChange={e => {
                startDrawing(e.target.value);
              }}
            >
              {effectiveZoneTypes.map(zt => (
                <option key={zt.id} value={zt.id}>{zt.name}</option>
              ))}
            </select>
          </div>
          <input
            aria-label="Area label"
            data-testid="measurement-area-label"
            title="What this area is, such as front lawn or push mower area. The name does not change the Settings measurement type."
            placeholder="Front lawn, push mower area"
            className="min-w-[10rem] max-w-[16rem] flex-1 rounded border bg-background px-2 py-1.5 text-sm"
            value={areaLabel}
            onChange={e => {
              areaLabelTouchedRef.current = true;
              setAreaLabel(e.target.value);
            }}
          />
          <div
            className="flex max-w-full flex-wrap items-center gap-2"
          >
            <button
              type="button"
              disabled={!mapReady || !selectedZoneTypeId}
              className="shrink-0 whitespace-nowrap rounded bg-primary px-3 py-1.5 text-sm text-primary-foreground transition hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
              onClick={() => startDrawing()}
            >
              Measure new area
            </button>
            {drawingMode && (
              <button
                type="button"
                data-testid="measurement-undo"
                title="Remove the last dot"
                disabled={drawingPoints.length === 0}
                className="shrink-0 whitespace-nowrap rounded border px-3 py-1.5 text-sm hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
                onClick={undoLastPoint}
              >
                Undo
              </button>
            )}
            {drawingMode && (
              <button
                type="button"
                data-testid="measurement-save"
                title="Save this measurement"
                disabled={!canSaveSection(drawMode, drawingPoints.length)}
                className="shrink-0 whitespace-nowrap rounded bg-primary px-3 py-1.5 text-sm text-primary-foreground hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
                onClick={() => finishZone()}
              >
                Save
              </button>
            )}
          </div>
          {zones.length > 0 && (
            <button
              className="shrink-0 whitespace-nowrap rounded border px-3 py-1.5 text-sm transition hover:border-destructive hover:bg-destructive/10 hover:text-destructive"
              title="Clear all drawn zones and start fresh"
              onClick={startOver}
            >
              Start Over
            </button>
          )}
          {!lockLocation && (
            <button
              className="ml-auto shrink-0 whitespace-nowrap rounded border px-3 py-1.5 text-sm transition hover:bg-muted"
              title={editingGeofence ? 'Cancel geofence editing' : 'Edit the property geofence radius'}
              onClick={() => { cancelDrawing(); setEditingGeofence(v => !v); }}
            >
              {editingGeofence ? 'Cancel Geofence' : 'Edit Geofence'}
            </button>
          )}
        </div>
      )}

      <div
        className="relative aspect-square w-full max-h-[1040px] overflow-hidden rounded-lg border"
        data-testid="property-measure-map"
      >
        <div ref={mapContainerRef} style={{ height: '100%', width: '100%' }} />

        {drawingMode && (
          <div className="absolute top-3 left-3 z-[1000] max-w-[16rem] bg-amber-600 text-white px-3 py-1.5 rounded-md shadow-lg flex flex-col items-start gap-1 text-xs font-medium">
            <span>
              {drawMode === 'linear'
                ? `Line points: ${drawingPoints.length}`
                : `Area points: ${drawingPoints.length}`}
            </span>
            <span className="flex items-center gap-2">
              <button
                type="button"
                className="bg-white text-amber-700 px-2 py-0.5 rounded font-semibold disabled:opacity-50"
                title="Remove the last dot"
                disabled={drawingPoints.length === 0}
                onClick={undoLastPoint}
              >
                Undo
              </button>
              {canSaveSection(drawMode, drawingPoints.length) && (
                <button type="button" className="bg-white text-amber-700 px-2 py-0.5 rounded font-semibold" title="Save this measurement" onClick={() => finishZone()}>Save</button>
              )}
              <button type="button" className="underline" onClick={cancelDrawing}>Cancel</button>
            </span>
          </div>
        )}

        <div className="absolute bottom-2 left-2 z-[1000] bg-black/60 text-white text-[10px] px-2 py-0.5 rounded font-mono pointer-events-none" data-testid="property-satellite-status">
          {satelliteStatus === 'loaded' ? 'Satellite loaded' : satelliteStatus === 'failed' ? 'Satellite failed' : 'Satellite'}
        </div>
      </div>

      {/* Geofence editor */}
      {editingGeofence && !readonly && (
        <div className="flex items-center gap-3 p-3 border rounded-lg bg-muted/30">
          <label className="text-sm font-medium whitespace-nowrap">Geofence radius:</label>
          <input
            type="number"
            min={geofenceUnit === 'ft' ? 33 : 10}
            max={geofenceUnit === 'ft' ? 16404 : 5000}
            title={`Geofence radius in ${geofenceUnit === 'ft' ? 'feet' : 'meters'} — technicians inside this circle are considered on-site`}
            className="text-sm border rounded px-2 py-1 w-24 bg-background"
            value={localGeofenceRadius}
            onChange={e => setLocalGeofenceRadius(parseInt(e.target.value, 10) || (geofenceUnit === 'ft' ? 328 : 100))}
          />
          <span className="text-sm text-muted-foreground">{geofenceUnit === 'ft' ? 'feet' : 'meters'}</span>
          <button
            className="text-sm px-3 py-1 bg-primary text-primary-foreground rounded hover:bg-primary/90 transition"
            title="Save the geofence radius for this property"
            onClick={saveGeofence}
          >
            Save Geofence
          </button>
        </div>
      )}

      {(liveMeasurement || zones.length > 0) && (
        <div className="rounded-lg border bg-muted/30 p-3" data-testid="measurement-summary">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Measurement summary</p>
          <div className="mt-1 flex flex-wrap gap-x-6 gap-y-1 text-sm">
            <span>Area: <span className="font-semibold">{formatArea(liveMeasurement?.areaSqft ?? totalEnabledSqft, preferredAreaUnit)}</span></span>
            <span>Linear footage: <span className="font-semibold">{formatLinearFeet(liveMeasurement?.perimeter_linear_feet ?? totalEnabledLengthFt)}</span></span>
          </div>
        </div>
      )}

      {/* Zone list */}
      {zones.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-sm font-semibold">Measurement Zones</p>
            <p className="text-sm text-muted-foreground">
              Total: <span className="font-semibold text-foreground">{formatArea(totalEnabledSqft, preferredAreaUnit)}</span>
              {totalEnabledLengthFt > 0 && (
                <> · <span className="font-semibold text-foreground">{formatLinearFeet(totalEnabledLengthFt)}</span></>
              )}
            </p>
          </div>
          {!readonly && !drawingMode && (
            <p className="text-xs text-muted-foreground">Drag a dot on the outline to adjust this saved measurement.</p>
          )}
          {zones.map((zone) => (
            <div
              key={zone.id}
              data-testid="measured-zone"
              className={`flex items-center gap-3 px-3 py-2 rounded-lg border text-sm transition-opacity ${!zone.enabled ? 'opacity-50' : ''}`}
            >
              <div className="w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: zone.color }} />
              {!readonly && editingZoneId === zone.id ? (
                <input
                  autoFocus
                  title="Zone label — press Enter to save, Escape to cancel"
                  className="flex-1 font-medium text-sm border-b border-primary bg-transparent outline-none"
                  defaultValue={zone.label}
                  onBlur={e => { renameZone(zone.id, e.target.value); setEditingZoneId(null); }}
                  onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') setEditingZoneId(null); }}
                />
              ) : (
                <span
                  className={`flex-1 font-medium ${!readonly ? 'cursor-pointer hover:text-primary' : ''}`}
                  title={!readonly ? 'Click to rename' : undefined}
                  onClick={() => { if (!readonly) setEditingZoneId(zone.id); }}
                >{zone.label}</span>
              )}
              <span className="text-muted-foreground">{formatZoneMeasurement(zone, preferredAreaUnit)}</span>
              {!readonly && (
                <>
                  <button
                    title={zone.enabled ? 'Exclude this zone from estimates and billing calculations' : 'Include this zone in estimates and billing calculations'}
                    className="text-muted-foreground hover:text-foreground text-xs underline"
                    onClick={() => toggleZone(zone.id)}
                  >
                    {zone.enabled ? 'Exclude' : 'Include'}
                  </button>
                  <button
                    title="Remove this zone permanently"
                    className="text-muted-foreground hover:text-destructive text-xs"
                    onClick={() => removeZone(zone.id)}
                  >
                    ✕
                  </button>
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
