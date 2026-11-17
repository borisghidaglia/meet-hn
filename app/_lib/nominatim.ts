// The Nominatim requests the site makes, and the place shape both the picker
// (browser) and the sign-up resolver (server) work with. Kept in one module so
// the search round-trip test exercises exactly what users get.

export const NOMINATIM = "https://nominatim.openstreetmap.org";
const PARAMS = "format=jsonv2&addressdetails=1&extratags=1&accept-language=en-US";

// What the sign-up picker asks for while the user types.
export const pickerSearchUrl = (q: string) =>
  `${NOMINATIM}/search?q=${encodeURIComponent(q)}&limit=5&${PARAMS}`;
// The city (zoom 10) containing a point: where a pick that is no place (an
// address, a postcode) is rolled up to.
export const reverseCityUrl = (lat: number, lon: number) =>
  `${NOMINATIM}/reverse?lat=${lat}&lon=${lon}&zoom=10&${PARAMS}`;
// Server-side re-fetch of a picked object: never trust client-sent fields.
export const lookupUrl = (keys: string[]) => `${NOMINATIM}/lookup?osm_ids=${keys.join(",")}&${PARAMS}`;

export const OSM_KEY = /^[NWR]\d+$/;
// Outlines of up to 50 OSM areas (ways or relations; a node has none),
// simplified by Nominatim to about 500 m (0.005°). A place page measures
// distances from its outline (app/_lib/outline.ts, docs/adr/0002 decision 11).
export const OUTLINE_KEY = /^[WR]\d+$/;
export const OUTLINE_TOLERANCE_DEG = 0.005;
export const outlineLookupUrl = (keys: string[]) =>
  `${NOMINATIM}/lookup?osm_ids=${keys.join(",")}&format=jsonv2&polygon_geojson=1&polygon_threshold=${OUTLINE_TOLERANCE_DEG}`;
// The areas containing an OSM object (its address rows), for the area rule.
export const detailsUrl = (key: string) =>
  `${NOMINATIM}/details?osmtype=${key[0]}&osmid=${key.slice(1)}&addressdetails=1&format=json&accept-language=en`;
// What /details returns, the part read here.
export type Details = {
  address?: { osm_type?: string; osm_id?: number; localname?: string; type?: string }[];
  country_code?: string;
};
// The OSM areas containing a place, nearest first (address rows with an OSM
// id, itself left out; the country row has none). app/_lib/nearby.ts reads it.
export function parentsOf(id: string, d: Details): { id: string; name: string }[] {
  return (d.address ?? [])
    .filter((a) => a.osm_id && a.osm_type && `${a.osm_type}${a.osm_id}` !== id)
    .map((a) => ({ id: `${a.osm_type}${a.osm_id}`, name: a.localname ?? "" }));
}
export const osmKey = (osmType: string, osmId: number | string) =>
  `${osmType.charAt(0).toUpperCase()}${osmId}`;

export type Place = {
  id: string; // OSM short key (R71525) — or a legacy page id
  name: string;
  fullName: string; // Nominatim display_name (the label users see)
  country?: string;
  countryCode?: string;
  state?: string | null; // address.state, used to tell Kansas City MO from KS
  lat: number;
  lon: number;
  bbox?: [number, number, number, number] | null; // [south, north, west, east]
  placeType?: string | null; // Nominatim addresstype
  wikidata?: string | null; // Wikidata QID, when OSM has one
  category?: string; // OSM class (place, boundary, building, highway…); not stored
  type?: string; // OSM type within it (city, administrative, house…); not stored
};

// A raw jsonv2 search/lookup result → Place.
export function toPlace(r: any): Place | null {
  if (!r || r.osm_id == null || typeof r.osm_type !== "string") return null;
  const bb = Array.isArray(r.boundingbox) ? r.boundingbox.map(Number) : null;
  return {
    id: osmKey(r.osm_type, r.osm_id),
    name: r.name || r.display_name?.split(",")[0] || "",
    fullName: r.display_name ?? "",
    country: r.address?.country,
    countryCode: r.address?.country_code ?? r.cc ?? undefined,
    state: r.address?.state ?? r.state ?? null,
    lat: Number(r.lat),
    lon: Number(r.lon),
    bbox: bb && bb.length === 4 && bb.every(Number.isFinite) ? (bb as Place["bbox"]) : null,
    placeType: r.addresstype ?? null,
    wikidata: r.extratags?.wikidata ?? r.wikidata ?? null,
    ...(typeof r.category === "string" ? { category: r.category } : {}),
    ...(typeof r.type === "string" ? { type: r.type } : {}),
  };
}

// What the picker shows: one entry per label (Nominatim often returns several
// OSM objects with identical labels), preferring the "city" object, cities
// first. Cosmetic only; resolution happens server-side.
export function pickerList<T extends { fullName: string; addresstype: string }>(results: T[]): T[] {
  const byFullName = new Map<string, T>();
  for (const r of results) {
    const existing = byFullName.get(r.fullName);
    if (!existing || (existing.addresstype !== "city" && r.addresstype === "city")) byFullName.set(r.fullName, r);
  }
  return [...byFullName.values()].sort((a, b) => {
    const aIsCity = a.addresstype === "city";
    const bIsCity = b.addresstype === "city";
    return aIsCity === bIsCity ? 0 : aIsCity ? -1 : 1;
  });
}
