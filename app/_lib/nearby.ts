// What a city page lists below its own hackers (docs/adr/0002, decision 11).
// Pages are never merged for being close (only true duplicates merge, see
// docs/adr/0001-osm-place-identity.md); nearness and containment are shown.
//
// - NEAREST: one list of at most LIST_ROWS places, on every page. First the
//   pages inside this one (other pages' OSM parent chains name it; a country
//   by country code, since the chain's country row carries no OSM id), most
//   hackers first. Then, in the rows left, the nearest other pages, closest
//   first, each with its distance. No radius and no switch: a big area fills
//   the list from inside (Germany), a city gets its neighbours (San Francisco
//   → Oakland), a page with nothing near still gets its nearest.
// - PART OF: any page lists the pages its own chain names (its containers).
//
// "Inside" needs no classification: a page contains others when the data says
// so, never because of its type.

export const LIST_ROWS = 10;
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

export type Lists = { rows: ListRow[]; partOf: GeoPlace[] };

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

export function placeLists(self: GeoPlace, places: GeoPlace[], max = LIST_ROWS): Lists {
  const up = partOf(self, places);
  const inside = insideOf(self, places);
  const rows: ListRow[] = inside.slice(0, max).map((place) => ({ place, inside: true }));
  if (rows.length < max) {
    // Containers are listed under "Part of"; inside pages are already above.
    const skip = new Set([self.id, ...up.map((p) => p.id), ...inside.map((p) => p.id)]);
    const near = places
      .filter((p) => p.hackers > 0 && !skip.has(p.id))
      .map((place) => ({ place, inside: false as const, km: distanceKm(self, place) }))
      .sort((a, b) => a.km - b.km || byHackers(a.place, b.place));
    rows.push(...near.slice(0, max - rows.length));
  }
  return { rows, partOf: up };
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
