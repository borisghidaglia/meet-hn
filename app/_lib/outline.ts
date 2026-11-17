// A place's OSM outline, simplified by Nominatim to about 500 m
// (app/_lib/nominatim.ts, outlineLookupUrl), and the little geometry a place
// page needs from it (docs/adr/0002, decision 11): is a pin inside it, how far
// is a pin from it, does another outline fit inside it. Pure: shared by the
// page, the sign-up and scripts/places/outlines.ts.
//
// Kept apart from the map's marker payload: an outline is stored in its own
// OUTLINE item (app/_db/Outline.ts) and never sent to the browser.

import { OUTLINE_TOLERANCE_DEG } from "@/app/_lib/nominatim";

// GeoJSON MultiPolygon coordinates: polygons → rings (the first one outer,
// the rest holes) → [lon, lat] points, each ring closed.
export type Outline = number[][][][];

const R = 6371.0088;
const KM_PER_DEG = (Math.PI * R) / 180;
// Two simplified outlines of one shared border can each stray this far from
// the true line: a place on the edge of another still fits inside it.
export const FIT_TOLERANCE_KM = 2 * OUTLINE_TOLERANCE_DEG * KM_PER_DEG;

const round = (x: number) => Math.round(x * 1e5) / 1e5; // ~1 m

// A Nominatim geojson → an outline; null for a point or a line (no area).
export function outlineOf(geojson: unknown): Outline | null {
  const g = geojson as { type?: string; coordinates?: unknown } | null;
  const polys =
    g?.type === "Polygon" ? [g.coordinates] : g?.type === "MultiPolygon" ? (g.coordinates as unknown[]) : null;
  if (!Array.isArray(polys) || polys.length === 0) return null;
  const out: Outline = [];
  for (const p of polys) {
    if (!Array.isArray(p) || p.length === 0) continue;
    const rings = (p as number[][][])
      .filter((r) => Array.isArray(r) && r.length >= 4)
      .map((r) => r.map(([lon, lat]) => [round(lon!), round(lat!)]));
    if (rings.length > 0) out.push(rings);
  }
  return out.length > 0 ? out : null;
}

export const encodeOutline = (o: Outline) => JSON.stringify(o);
export function decodeOutline(s: unknown): Outline | null {
  if (typeof s !== "string") return null;
  try {
    return outlineOf({ type: "MultiPolygon", coordinates: JSON.parse(s) });
  } catch {
    return null;
  }
}

// [south, north, west, east] of the outer rings. `wide` when it spans more
// than half the globe in longitude (it crosses the antimeridian): no bbox
// shortcut is taken then.
type Box = { s: number; n: number; w: number; e: number; wide: boolean };
const boxes = new WeakMap<Outline, Box>();
function box(o: Outline): Box {
  let b = boxes.get(o);
  if (!b) {
    b = { s: 90, n: -90, w: 180, e: -180, wide: false };
    for (const p of o)
      for (const [lon, lat] of p[0]!) {
        b.s = Math.min(b.s, lat!); b.n = Math.max(b.n, lat!); b.w = Math.min(b.w, lon!); b.e = Math.max(b.e, lon!);
      }
    b.wide = b.e - b.w > 180;
    boxes.set(o, b);
  }
  return b;
}

function inRing(lon: number, lat: number, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!, [xj, yj] = ring[j]!;
    if (yi! > lat !== yj! > lat && lon < ((xj! - xi!) * (lat - yi!)) / (yj! - yi!) + xi!) inside = !inside;
  }
  return inside;
}

export function contains(o: Outline, lat: number, lon: number): boolean {
  const b = box(o);
  if (!b.wide && (lat < b.s || lat > b.n || lon < b.w || lon > b.e)) return false;
  return o.some((p) => inRing(lon, lat, p[0]!) && !p.slice(1).some((h) => inRing(lon, lat, h)));
}

const wrap = (d: number) => (d > 180 ? d - 360 : d < -180 ? d + 360 : d);

// Straight-line km from a point to the outline: 0 inside it, else to its
// nearest edge (a flat projection centred on the point: well within a
// kilometre at the distances a page lists).
export function kmFromOutline(o: Outline, lat: number, lon: number): number {
  if (contains(o, lat, lon)) return 0;
  const kx = Math.cos((lat * Math.PI) / 180) * KM_PER_DEG;
  let best = Infinity;
  for (const p of o)
    for (const ring of p)
      for (let i = 0; i + 1 < ring.length; i++) {
        const ax = wrap(ring[i]![0]! - lon) * kx, ay = (ring[i]![1]! - lat) * KM_PER_DEG;
        const bx = wrap(ring[i + 1]![0]! - lon) * kx, by = (ring[i + 1]![1]! - lat) * KM_PER_DEG;
        const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
        const t = l === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l));
        const cx = ax + t * dx, cy = ay + t * dy;
        best = Math.min(best, cx * cx + cy * cy);
      }
  return Math.sqrt(best);
}

// A cheap lower bound of kmFromOutline, from the bounding box alone (0 when
// unsure): lets a page skip the exact measure for pins clearly out of reach.
export function kmAtLeast(o: Outline, lat: number, lon: number): number {
  const b = box(o);
  if (b.wide) return 0;
  const dLat = Math.max(0, b.s - lat, lat - b.n);
  const dLon = lon < b.w || lon > b.e ? Math.min(Math.abs(wrap(b.w - lon)), Math.abs(wrap(lon - b.e))) : 0;
  const cos = Math.cos((Math.min(89, Math.max(Math.abs(lat), Math.abs(b.s), Math.abs(b.n))) * Math.PI) / 180);
  return Math.max(dLat, dLon * cos) * KM_PER_DEG;
}

// Every point of `inner`'s outer rings lies in `outer`, or on its edge give
// or take the simplification.
export function fitsInside(inner: Outline, outer: Outline, tolKm = FIT_TOLERANCE_KM): boolean {
  const a = box(inner), b = box(outer);
  const cos = Math.cos((Math.min(89, Math.max(Math.abs(a.s), Math.abs(a.n))) * Math.PI) / 180);
  const sLat = tolKm / KM_PER_DEG + 1e-4, sLon = tolKm / (KM_PER_DEG * cos) + 1e-4;
  if (!a.wide && !b.wide && (a.s < b.s - sLat || a.n > b.n + sLat || a.w < b.w - sLon || a.e > b.e + sLon)) return false;
  return inner.every((p) => p[0]!.every(([lon, lat]) => contains(outer, lat!, lon!) || kmFromOutline(outer, lat!, lon!) <= tolKm));
}

// Douglas–Peucker on each ring, in degrees; a ring left with under 4 points
// is dropped (a polygon losing its outer ring goes with it).
function simplifyRing(ring: number[][], tol: number): number[][] {
  if (ring.length <= 4) return ring;
  const keep = new Uint8Array(ring.length);
  keep[0] = keep[ring.length - 1] = 1;
  const stack: [number, number][] = [[0, ring.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const [ax, ay] = ring[a]!, [bx, by] = ring[b]!;
    let far = -1, at = -1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = ring[i]!;
      const dx = bx! - ax!, dy = by! - ay!, l = dx * dx + dy * dy;
      const t = l === 0 ? 0 : Math.max(0, Math.min(1, ((px! - ax!) * dx + (py! - ay!) * dy) / l));
      const d = Math.hypot(px! - (ax! + t * dx), py! - (ay! + t * dy));
      if (d > far) { far = d; at = i; }
    }
    if (far > tol) { keep[at] = 1; stack.push([a, at], [at, b]); }
  }
  return ring.filter((_, i) => keep[i]);
}

// An outline small enough for one DynamoDB item (400 KB): simplified further,
// doubling the tolerance, only when it is too big.
export function forStorage(o: Outline, maxChars = 350_000): Outline | null {
  let tol = OUTLINE_TOLERANCE_DEG;
  let cur: Outline | null = o;
  while (cur && encodeOutline(cur).length > maxChars) {
    tol *= 2;
    const t = tol;
    cur = o.flatMap((p) => {
      const outer = simplifyRing(p[0]!, t);
      if (outer.length < 4) return [];
      return [[outer, ...p.slice(1).map((h) => simplifyRing(h, t)).filter((h) => h.length >= 4)]];
    });
    if (cur.length === 0) cur = null;
  }
  return cur;
}
