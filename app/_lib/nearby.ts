// What a city page shows of the other places (docs/adr/0002, decision 11).
// Every place is a point: a page lists its own hackers and, under "Part of",
// the pages its OSM parent chain names (its containers; for the country, the
// page with its country code, since the chain's country row has no OSM id).
// No list of places inside it or nearby: the map shows what is around.

// Region types (Nominatim addresstype). The sign-up rules use them
// (app/_lib/resolvePlace.ts); the page doesn't.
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

export function distanceKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }) {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h =
    Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 2 * 6371.0088 * Math.asin(Math.sqrt(h));
}

const cc = (p: GeoPlace) => p.countryCode?.toLowerCase();
const isCountry = (p: GeoPlace) => p.placeType === "country" && !!cc(p);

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
