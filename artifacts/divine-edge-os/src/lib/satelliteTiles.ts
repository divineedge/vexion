/**
 * Property and plan maps use Google satellite tiles. At yard zoom they are real
 * image/jpeg tiles through native zoom 21 (lawns, trees, fences), while Esri
 * World Imagery above zoom 19 is a gray "Map data not yet available" JPEG.
 *
 * The request must include x, y, and z. Do not append a Maps API key: a keyed
 * `https://mt{s}.google.com/vt/lyrs=s` request came back as an HTML error page.
 * If a Google tile fails to decode, that tile is hidden and Esri World Imagery
 * (native zoom capped at 19) shows through, so a 404 never becomes the map.
 */
export const GOOGLE_SATELLITE_TILE_URL = 'https://mt{s}.google.com/vt/lyrs=s&x={x}&y={y}&z={z}';
/** Transparent road and street-name overlay. Same imagery contract as the satellite tiles, with no Maps key. */
export const GOOGLE_STREET_LABEL_TILE_URL = 'https://mt{s}.google.com/vt/lyrs=h&x={x}&y={y}&z={z}';
export const GOOGLE_SATELLITE_MAX_NATIVE_ZOOM = 21;

export const ESRI_SATELLITE_TILE_URL = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
export const ESRI_SATELLITE_MAX_NATIVE_ZOOM = 19;

/** Active imagery template. Same contract as the Google satellite URL above. */
export const SATELLITE_TILE_URL = GOOGLE_SATELLITE_TILE_URL;

export const SATELLITE_TILE_ATTRIBUTION = 'Imagery &copy; Google, Esri, Maxar, Earthstar Geographics';

export type SatelliteStatus = 'loading' | 'loaded' | 'failed';

export function addSatelliteTileLayer(
  L: typeof import('leaflet'),
  map: import('leaflet').Map,
  onStatus?: (status: SatelliteStatus) => void,
) {
  let loaded = false;
  let googleErrors = 0;
  let esriErrors = 0;
  let esri: import('leaflet').TileLayer | null = null;

  const markLoaded = () => {
    if (loaded) return;
    loaded = true;
    onStatus?.('loaded');
  };

  const markFailed = () => {
    if (!loaded && googleErrors >= 4 && esriErrors >= 4) onStatus?.('failed');
  };

  const ensureEsri = () => {
    if (esri) return esri;
    esri = L.tileLayer(ESRI_SATELLITE_TILE_URL, {
      attribution: 'Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics',
      maxZoom: 22,
      maxNativeZoom: ESRI_SATELLITE_MAX_NATIVE_ZOOM,
    });
    esri.on('tileload', markLoaded);
    esri.on('tileerror', () => {
      esriErrors += 1;
      markFailed();
    });
    esri.addTo(map);
    google.bringToFront();
    return esri;
  };

  const google = L.tileLayer(GOOGLE_SATELLITE_TILE_URL, {
    attribution: 'Imagery &copy; Google',
    subdomains: '0123',
    maxZoom: 22,
    maxNativeZoom: GOOGLE_SATELLITE_MAX_NATIVE_ZOOM,
  });
  google.on('tileload', markLoaded);
  google.on('tileerror', (event) => {
    googleErrors += 1;
    const tile = (event as { tile?: HTMLElement }).tile;
    if (tile) {
      tile.style.opacity = '0';
      tile.style.pointerEvents = 'none';
    }
    ensureEsri();
    markFailed();
  });
  google.addTo(map);
  return google;
}

/** Street names sit above the imagery and below the pin and measurement dots. They do not take clicks. */
export function addStreetNameLayer(
  L: typeof import('leaflet'),
  map: import('leaflet').Map,
) {
  if (!map.getPane('street-names')) {
    const pane = map.createPane('street-names');
    pane.style.zIndex = '450';
    pane.style.pointerEvents = 'none';
  }
  const labels = L.tileLayer(GOOGLE_STREET_LABEL_TILE_URL, {
    attribution: 'Street names &copy; Google',
    subdomains: '0123',
    maxZoom: 22,
    maxNativeZoom: GOOGLE_SATELLITE_MAX_NATIVE_ZOOM,
    pane: 'street-names',
  });
  labels.addTo(map);
  return labels;
}
