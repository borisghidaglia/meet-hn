// Page rows and the two files built from them (no app imports: the seed script runs in plain Node).

// A page record, as the live CITY item holds it.
export type City = {
  id: string; name: string; fullName?: string; country?: string; countryCode?: string; state?: string;
  hackers: number; lat?: number; lon?: number; bbox?: [number, number, number, number]; placeType?: string;
  wikidata?: string; communityLinks?: { name: string; link: string }[]; createdAt?: number;
};
export type DirectoryFile = { updatedAt: number; pages: City[]; redirects: [string, string][] };
// The map file: what live places.json and the map's markers hold, in one file.
export type MapEntry = { id: string; name: string; fullName: string; hackers: number; lat: number; lon: number; country?: string; countryCode?: string; placeType?: string; wikidata?: string; links?: number };
export type MapFile = { updatedAt: number; places: MapEntry[] };

export const cityToRow = (c: City) => [
  c.id, c.name, c.fullName ?? null, c.country ?? null, c.countryCode ?? null, c.state ?? null, c.hackers, c.lat ?? null, c.lon ?? null,
  c.bbox ? JSON.stringify(c.bbox) : null, c.placeType ?? null, c.wikidata ?? null, c.communityLinks ? JSON.stringify(c.communityLinks) : null, c.createdAt ?? null,
];
export const INSERT_PAGE = "INSERT INTO pages VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14) ON CONFLICT(id) DO NOTHING";

// Every live page has lat/lon (checked on the export), so no "lat,lon" id fallback.
export const toMapEntry = (c: City): MapEntry[] => {
  const g = c.lat !== undefined && c.lon !== undefined ? { lat: c.lat, lon: c.lon } : null;
  if (!g || !Number.isFinite(g.lat) || !Number.isFinite(g.lon) || c.hackers <= 0) return [];
  return [{
    id: c.id, name: c.name, fullName: c.fullName || [c.name, c.country].filter(Boolean).join(", "), hackers: c.hackers, lat: g.lat, lon: g.lon,
    ...(c.country ? { country: c.country } : {}), ...(c.countryCode ? { countryCode: c.countryCode } : {}),
    ...(c.placeType ? { placeType: c.placeType } : {}), ...(c.wikidata ? { wikidata: c.wikidata } : {}),
    ...(c.communityLinks?.length ? { links: c.communityLinks.length } : {}),
  }];
};
