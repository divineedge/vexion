/** Read-only Esri World Imagery slippy-tile view with measurement overlay (Web Mercator, no dependencies). */
import { useState } from "react";
import type { MeasurementZone } from "@workspace/api-client-react";
import { customerHoverShare, customerHoverText, type CustomerHoverShare } from "@/lib/measurementHover";

const TILE = 256;
const W = 640;
const H = 400;
const TILE_URL = (z: number, x: number, y: number) =>
  `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
/** Same transparent street-name overlay the office satellite map uses. No Maps key. */
const STREET_LABEL_URL = (z: number, x: number, y: number) =>
  `https://mt${(Math.abs(x + y) % 4)}.google.com/vt/lyrs=h&x=${x}&y=${y}&z=${z}`;

function project(lat: number, lng: number, z: number): [number, number] {
  const scale = TILE * 2 ** z;
  const clamped = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const s = Math.sin((clamped * Math.PI) / 180);
  return [((lng + 180) / 360) * scale, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * scale];
}

export function usableZones(zones: MeasurementZone[]) {
  return zones.filter(z => z.enabled !== false && Array.isArray(z.vertices) && z.vertices.length >= 2);
}

export function SatelliteMeasurementMap({
  lat, lng, zones, address, hoverShare,
}: { lat: number; lng: number; zones: MeasurementZone[]; address: string; hoverShare?: CustomerHoverShare }) {
  const share = customerHoverShare(hoverShare);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const pts = [[lat, lng], ...zones.flatMap(z => z.vertices)];
  // Pick the highest zoom (max 20) at which everything fits with padding.
  let zoom = 20;
  for (; zoom > 3; zoom--) {
    const p = pts.map(v => project(v[0], v[1], zoom));
    const xs = p.map(q => q[0]), ys = p.map(q => q[1]);
    if (Math.max(...xs) - Math.min(...xs) <= W - 80 && Math.max(...ys) - Math.min(...ys) <= H - 80) break;
  }
  if (zones.length === 0) zoom = Math.min(zoom, 19);
  const proj = pts.map(v => project(v[0], v[1], zoom));
  const xs = proj.map(q => q[0]), ys = proj.map(q => q[1]);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  const x0 = cx - W / 2, y0 = cy - H / 2;
  const n = 2 ** zoom;

  const tiles: { x: number; y: number; key: string }[] = [];
  for (let ty = Math.floor(y0 / TILE); ty <= Math.floor((y0 + H) / TILE); ty++) {
    if (ty < 0 || ty >= n) continue;
    for (let tx = Math.floor(x0 / TILE); tx <= Math.floor((x0 + W) / TILE); tx++) {
      tiles.push({ x: tx, y: ty, key: `${tx}:${ty}` });
    }
  }
  const local = (la: number, ln: number) => {
    const [px, py] = project(la, ln, zoom);
    return [px - x0, py - y0] as const;
  };
  const pin = local(lat, lng);

  return (
    <figure className="space-y-2">
      <div
        className="relative w-full overflow-hidden rounded-xl border bg-[hsl(160_30%_15%)]"
        style={{ aspectRatio: `${W} / ${H}` }}
        role="img"
        aria-label={`Satellite view of ${address} with ${zones.length} measured area${zones.length === 1 ? "" : "s"}`}
        data-testid="map-satellite"
      >
        {tiles.map(t => {
          const x = ((t.x % n) + n) % n;
          const style = {
            left: `${((t.x * TILE - x0) / W) * 100}%`,
            top: `${((t.y * TILE - y0) / H) * 100}%`,
            width: `${(TILE / W) * 100 + 0.1}%`,
            height: `${(TILE / H) * 100 + 0.1}%`,
          };
          return (
            <span key={t.key}>
              <img
                src={TILE_URL(zoom, x, t.y)}
                alt=""
                referrerPolicy="no-referrer"
                loading="lazy"
                draggable={false}
                className="absolute select-none max-w-none"
                style={style}
              />
              <img
                src={STREET_LABEL_URL(zoom, x, t.y)}
                alt=""
                referrerPolicy="no-referrer"
                loading="lazy"
                draggable={false}
                className="absolute select-none max-w-none pointer-events-none"
                style={style}
                data-testid="street-name-tile"
                onError={event => { event.currentTarget.style.display = "none"; }}
              />
            </span>
          );
        })}
        <svg viewBox={`0 0 ${W} ${H}`} className="absolute inset-0 h-full w-full">
          {zones.map(z => {
            const p = z.vertices.map(v => local(v[0], v[1]).join(",")).join(" ");
            const color = z.color || "#f5d76e";
            const hover = () => setHoveredId(z.id);
            const leave = () => setHoveredId(current => current === z.id ? null : current);
            const closedLinear = z.mode === "linear" && (z as { closed?: boolean }).closed === true && z.vertices.length >= 3;
            const drawPoints = closedLinear ? [...z.vertices, z.vertices[0]] : z.vertices;
            const outline = drawPoints.map(v => local(v[0], v[1]).join(",")).join(" ");
            return z.mode === "linear" ? (
              <g key={z.id}>
                <polyline points={outline} fill="none" stroke="transparent" strokeWidth={18} strokeLinejoin="round" strokeLinecap="round" className="cursor-pointer" data-testid={`measurement-area-${z.id}`} onMouseEnter={hover} onMouseLeave={leave} />
                <polyline points={outline} fill="none" stroke={color} strokeWidth={4} strokeLinejoin="round" strokeLinecap="round" className="pointer-events-none" />
              </g>
            ) : (
              <polygon key={z.id} points={p} fill={color} fillOpacity={0.3} stroke={color} strokeWidth={2.5} className="cursor-pointer" data-testid={`measurement-area-${z.id}`} onMouseEnter={hover} onMouseLeave={leave} />
            );
          })}
          {zones.flatMap(z => z.vertices.map((vertex, index) => {
            const [x, y] = local(vertex[0], vertex[1]);
            return (
              <circle
                key={`${z.id}-dot-${index}`}
                cx={x}
                cy={y}
                r={5}
                fill="#fff"
                stroke={z.color || "#f5d76e"}
                strokeWidth={2.5}
                className="pointer-events-none"
                data-testid="measurement-dot"
              />
            );
          }))}
          {zones.map(z => {
            const c = z.vertices.map(v => local(v[0], v[1]));
            const mx = c.reduce((s, q) => s + q[0], 0) / c.length;
            const my = c.reduce((s, q) => s + q[1], 0) / c.length;
            const text = z.label || "Measured area";
            const w = text.length * 6.6 + 14;
            return (
              <g key={`l-${z.id}`} transform={`translate(${mx},${my})`} className="pointer-events-none">
                <rect x={-w / 2} y={-11} width={w} height={22} rx={6} fill="rgba(14,32,26,0.82)" />
                <text textAnchor="middle" y={4} fontSize={12} fontWeight={600} fill="#f4f8f2" fontFamily="Outfit, sans-serif" data-testid={`measurement-area-label-${z.id}`}>{text}</text>
              </g>
            );
          })}
          <g transform={`translate(${pin[0]},${pin[1]})`} data-testid="property-pin" className="pointer-events-none">
            <path d="M0 0 C -9 -12 -11 -16 -11 -21 A 11 11 0 1 1 11 -21 C 11 -16 9 -12 0 0 Z" fill="hsl(210 90% 42%)" stroke="#fff" strokeWidth={2} />
            <circle cy={-21} r={4} fill="#fff" />
          </g>
        </svg>
        {zones.map(z => {
          if (hoveredId !== z.id) return null;
          const size = customerHoverText(z, share);
          if (!size) return null;
          const c = z.vertices.map(v => local(v[0], v[1]));
          const mx = c.reduce((s, q) => s + q[0], 0) / c.length;
          const my = c.reduce((s, q) => s + q[1], 0) / c.length;
          return (
            <div
              key={`hover-${z.id}`}
              data-testid="measurement-hover"
              className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full rounded-md bg-black/80 px-2 py-1 text-xs font-medium text-white"
              style={{ left: `${(mx / W) * 100}%`, top: `${((my - 18) / H) * 100}%` }}
            >
              {size}
            </div>
          );
        })}
        <span className="absolute bottom-1 right-1 rounded bg-black/55 px-1.5 py-0.5 text-[10px] text-white/90">
          Imagery: Esri, Maxar. Street names: Google
        </span>
      </div>
      <figcaption className="text-xs text-muted-foreground">
        The blue pin is the same saved property pin the office uses. Street names are on the imagery so you can tell which house it marks. Not a survey.
      </figcaption>
    </figure>
  );
}
