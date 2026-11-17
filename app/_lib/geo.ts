// The coordinates of a stored page, and the distance between two places.

// Region types (Nominatim addresstype). The sign-up rules use them
// (app/_lib/resolvePlace.ts).
export const REGION_TYPES = new Set(["country", "state", "province", "region", "state_district", "county", "territory"]);

export type GeoPlace = {
  id: string;
  name: string;
  country?: string;
  countryCode?: string;
  hackers: number;
  lat: number;
  lon: number;
  placeType?: string | null; // Nominatim addresstype of the place
};

export function distanceKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }) {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h =
    Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 2 * 6371.0088 * Math.asin(Math.sqrt(h));
}

// Coordinates of a stored city: explicit fields (OSM-keyed records) or the
// legacy `${lat},${lon}` id itself.
export function cityGeo(c: {
  id: string; name: string; country?: string; countryCode?: string; hackers: number;
  lat?: number; lon?: number; placeType?: string;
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
    placeType: c.placeType ?? null,
  };
}
