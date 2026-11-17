// What a city page lists below its own hackers (docs/adr/0002, decision 11).
// Pages are never merged for being close (only true duplicates merge, see
// docs/adr/0001-osm-place-identity.md); nearness and containment are shown.
//
// - NEAREST: one list of at most LIST_ROWS places. First the places inside
//   this one, most hackers first: pages whose OSM parent chain names it (a
//   country: pages with its country code, since the chain's country row has
//   no OSM id), and pages whose pin is inside this page's outline and whose
//   own outline, if they have one, fits inside it. Then, in the rows left,
//   the other places within REACH_KM, closest first, each with its distance:
//   from this page's outline (from its pin if it has none) to their pin.
//   Nothing beyond REACH_KM is ever listed; a page with nothing inside and
//   nothing in reach lists nothing.
// - PART OF: any page lists the pages its own chain names (its containers).
//
// "Inside" needs no classification: a page contains others when the data says
// so, never because of its type.

import { contains, fitsInside, kmAtLeast, kmFromOutline, Outline } from "@/app/_lib/outline";

export const LIST_ROWS = 10;
export const REACH_KM = 100;
// Region types (Nominatim addresstype). The sign-up rules use them
// (app/_lib/resolvePlace.ts); the lists on this page don't.
export const REGION_TYPES = new Set(["country", "state", "province", "region", "state_district", "county", "territory"]);

export type ChainLink = { id: string; name: string };

export type GeoPlace = {
  id: string;
  name: string;
  country?: string;
  countryCode?: string;
  hackers: number;
  lat: number;
  lon: number;
  placeType?: string | null; // Nominatim addresstype of the place
  // The OSM areas containing the place, nearest first, from Nominatim's
  // details (its address). The country is not in it: it has no OSM id there.
  parents?: ChainLink[];
};

// A row of the list: a place inside this page (no distance), or a place
// outside it with its distance from this page's point.
export type ListRow = { place: GeoPlace; inside: true } | { place: GeoPlace; inside: false; km: number };

// `inside`: how many places are inside in all (the rows may show fewer).
export type Lists = { rows: ListRow[]; inside: number; partOf: GeoPlace[] };

export function distanceKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }) {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h =
    Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 2 * 6371.0088 * Math.asin(Math.sqrt(h));
}

const cc = (p: GeoPlace) => p.countryCode?.toLowerCase();
const isCountry = (p: GeoPlace) => p.placeType === "country" && !!cc(p);
const byHackers = (a: GeoPlace, b: GeoPlace) => b.hackers - a.hackers || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);

// Pages whose chain names `area` (or, for a country, that share its code).
export function insideOf(area: GeoPlace, places: GeoPlace[]): GeoPlace[] {
  const inside = (p: GeoPlace) =>
    (p.parents ?? []).some((l) => l.id === area.id) || (isCountry(area) && cc(p) === cc(area));
  return places.filter((p) => p.id !== area.id && p.hackers > 0 && inside(p)).sort(byHackers);
}

// Pages that `self`'s chain names, nearest first, then its country's page.
export function partOf(self: GeoPlace, places: GeoPlace[]): GeoPlace[] {
  const byId = new Map(places.map((p) => [p.id, p]));
  const out: GeoPlace[] = [];
  for (const l of self.parents ?? []) {
    const p = byId.get(l.id);
    if (p && p.id !== self.id && p.hackers > 0 && !out.includes(p)) out.push(p);
  }
  for (const p of places)
    if (p.id !== self.id && p.hackers > 0 && isCountry(p) && cc(p) === cc(self) && !out.includes(p)) out.push(p);
  return out;
}

// The pages whose pin lies in `own`: the ones whose outline a page needs, on
// top of its own, to tell what fits inside it.
export const pinsInside = (own: Outline, places: GeoPlace[]) =>
  places.filter((p) => contains(own, p.lat, p.lon)).map((p) => p.id);

// `outlines`: this page's outline and those of the pages whose pin is inside
// it (pinsInside), by page id. A page without one is measured from its pin.
export function placeLists(
  self: GeoPlace, places: GeoPlace[], outlines: ReadonlyMap<string, Outline> = new Map(), max = LIST_ROWS,
): Lists {
  const up = partOf(self, places);
  const containers = new Set([...up.map((p) => p.id), ...(self.parents ?? []).map((l) => l.id)]);
  const own = outlines.get(self.id);
  const byChain = new Set(insideOf(self, places).map((p) => p.id));
  const fits = (p: GeoPlace) => {
    const theirs = outlines.get(p.id);
    return theirs ? fitsInside(theirs, own!) : true; // a pin-only place fits if its pin is inside
  };
  const isInside = (p: GeoPlace) =>
    byChain.has(p.id) || (!!own && !containers.has(p.id) && contains(own, p.lat, p.lon) && fits(p));
  const inside = places.filter((p) => p.id !== self.id && p.hackers > 0 && isInside(p)).sort(byHackers);
  const rows: ListRow[] = inside.slice(0, max).map((place) => ({ place, inside: true }));
  if (rows.length < max) {
    // Containers are listed under "Part of"; inside pages are already above.
    const skip = new Set([self.id, ...containers, ...inside.map((p) => p.id)]);
    const km = (p: GeoPlace) =>
      !own ? distanceKm(self, p) : kmAtLeast(own, p.lat, p.lon) > REACH_KM ? Infinity : kmFromOutline(own, p.lat, p.lon);
    const near = places
      .filter((p) => p.hackers > 0 && !skip.has(p.id))
      .map((place) => ({ place, inside: false as const, km: km(place) }))
      .filter((r) => r.km <= REACH_KM)
      .sort((a, b) => a.km - b.km || byHackers(a.place, b.place));
    rows.push(...near.slice(0, max - rows.length));
  }
  return { rows, inside: inside.length, partOf: up };
}

// Coordinates of a stored city: explicit fields (OSM-keyed records) or the
// legacy `${lat},${lon}` id itself.
export function cityGeo(c: {
  id: string; name: string; country?: string; countryCode?: string; hackers: number;
  lat?: number; lon?: number; placeType?: string; parents?: ChainLink[];
}): GeoPlace | null {
  let lat = c.lat, lon = c.lon;
  if (lat === undefined || lon === undefined) {
    const m = c.id.match(/^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/);
    if (!m) return null;
    lat = Number(m[1]);
    lon = Number(m[2]);
  }
  return {
    id: c.id, name: c.name, country: c.country, countryCode: c.countryCode, hackers: c.hackers, lat, lon,
    placeType: c.placeType ?? null, parents: c.parents,
  };
}
