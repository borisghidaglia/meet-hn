// What a city page lists below its own hackers (docs/adr/0002, decision 11).
// Pages are never merged for being close (only true duplicates merge, see
// docs/adr/0001-osm-place-identity.md); nearness and containment are shown.
//
// - INSIDE: a page that other pages' OSM parent chains name (Occitanie, Germany,
//   London) lists every page inside it, most hackers first, grouped by the next
//   area down when the list is long. Countries are matched by country code: the
//   chain's country row carries no OSM id.
// - NEARBY: every other page (islands included: no chain ever names them) lists
//   the pages within NEARBY_KM of its pin, closest first.
// - PART OF: any page lists the pages its own chain names (its containers).
//
// "Inside" needs no classification: a page contains others when the data says
// so, never because of its type.

export const NEARBY_KM = 25;
// Region types (Nominatim addresstype). The sign-up rules use them
// (app/_lib/resolvePlace.ts); the lists on this page don't.
export const REGION_TYPES = new Set(["country", "state", "province", "region", "state_district", "county", "territory"]);
// An inside list longer than this is grouped by the next area down.
export const GROUP_OVER = 12;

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

export type InsideGroup = { area: ChainLink | null; hackers: number; places: GeoPlace[] };

export type Lists =
  | { kind: "inside"; groups: InsideGroup[]; places: number; hackers: number; partOf: GeoPlace[] }
  | { kind: "nearby"; near: { place: GeoPlace; km: number }[]; hackers: number; partOf: GeoPlace[] };

export function distanceKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }) {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h =
    Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 2 * 6371.0088 * Math.asin(Math.sqrt(h));
}

const cc = (p: GeoPlace) => p.countryCode?.toLowerCase();
const isCountry = (p: GeoPlace) => p.placeType === "country" && !!cc(p);
const byHackers = (a: GeoPlace, b: GeoPlace) => b.hackers - a.hackers || a.name.localeCompare(b.name);

// Where `area` sits in `p`'s chain; a country sits past its end.
function depth(area: GeoPlace, p: GeoPlace): number {
  const chain = p.parents ?? [];
  const i = chain.findIndex((l) => l.id === area.id);
  if (i >= 0) return i;
  return isCountry(area) && cc(p) === cc(area) ? chain.length : -1;
}

// Pages whose chain names `area` (or, for a country, that share its code).
export function insideOf(area: GeoPlace, places: GeoPlace[]): GeoPlace[] {
  return places.filter((p) => p.id !== area.id && p.hackers > 0 && depth(area, p) >= 0).sort(byHackers);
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

// Groups an inside list by the area one level below `area` in each chain
// (Germany → its states). A page that IS that area heads its own group. If
// everything falls in one group (France → Metropolitan France), go a level
// deeper.
export function groupInside(area: GeoPlace, inside: GeoPlace[], pageName: (id: string) => string | undefined): InsideGroup[] {
  const flat = (): InsideGroup[] => [{ area: null, hackers: inside.reduce((s, p) => s + p.hackers, 0), places: inside }];
  if (inside.length <= GROUP_OVER) return flat();
  for (let up = 1; up <= 3; up++) {
    const groups = new Map<string, InsideGroup>();
    for (const p of inside) {
      const at = depth(area, p) - up;
      const link: ChainLink = at >= 0 ? p.parents![at]! : { id: p.id, name: p.name };
      const key = link.id;
      const g = groups.get(key) ?? { area: { id: key, name: pageName(key) ?? link.name }, hackers: 0, places: [] };
      g.hackers += p.hackers;
      g.places.push(p);
      groups.set(key, g);
    }
    if (groups.size > 1 || up === 3)
      return [...groups.values()]
        .map((g) => ({ ...g, places: g.places.sort(byHackers) }))
        .sort((a, b) => b.hackers - a.hackers || a.area!.name.localeCompare(b.area!.name));
  }
  return flat();
}

export function placeLists(self: GeoPlace, places: GeoPlace[], km = NEARBY_KM): Lists {
  const up = partOf(self, places);
  const inside = insideOf(self, places);
  if (inside.length > 0) {
    const names = new Map(places.map((p) => [p.id, p.name]));
    return {
      kind: "inside",
      groups: groupInside(self, inside, (id) => names.get(id)),
      places: inside.length,
      hackers: inside.reduce((s, p) => s + p.hackers, 0),
      partOf: up,
    };
  }
  const near: { place: GeoPlace; km: number }[] = [];
  for (const p of places) {
    if (p.id === self.id || p.hackers <= 0 || up.includes(p)) continue;
    const d = distanceKm(self, p);
    if (d <= km) near.push({ place: p, km: d });
  }
  near.sort((a, b) => a.km - b.km || b.place.hackers - a.place.hackers);
  return { kind: "nearby", near, hackers: near.reduce((s, n) => s + n.place.hackers, 0), partOf: up };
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
