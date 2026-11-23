// Page rows and the map files built from them (no app imports: the seed script runs in plain Node).

// A page record, as the live CITY item holds it, plus its map-preview zoom.
export type City = {
  id: string; name: string; fullName?: string; country?: string; countryCode?: string; state?: string;
  hackers: number; lat?: number; lon?: number; bbox?: [number, number, number, number]; placeType?: string;
  wikidata?: string; communityLinks?: { name: string; link: string }[]; createdAt?: number;
  zoom?: number; // app/_lib/mapView.ts placeZoom among the places with members; kept up to date by the sign-up
};

// The map, in two files (src/live.ts):
//   map/base.json   every page's name and coordinates: rebuilt offline, never by a sign-up
//   map/counts.json the member count of each place with members, and the pages
//                   created since base.json was built: the only file a sign-up rewrites
// The map shows the places whose count is above 0.
export type MapBase = { id: string; name: string; fullName: string; lat: number; lon: number; country?: string; countryCode?: string; placeType?: string; wikidata?: string; links?: number };
export type BaseFile = { updatedAt: number; places: MapBase[] };
export type CountsFile = { updatedAt: number; counts: Record<string, number>; added: MapBase[] };

export const toMapBase = (c: City): MapBase[] => {
  if (c.lat === undefined || c.lon === undefined || !Number.isFinite(c.lat) || !Number.isFinite(c.lon)) return [];
  return [{
    id: c.id, name: c.name, fullName: c.fullName || [c.name, c.country].filter(Boolean).join(", "), lat: c.lat, lon: c.lon,
    ...(c.country ? { country: c.country } : {}), ...(c.countryCode ? { countryCode: c.countryCode } : {}),
    ...(c.placeType ? { placeType: c.placeType } : {}), ...(c.wikidata ? { wikidata: c.wikidata } : {}),
    ...(c.communityLinks?.length ? { links: c.communityLinks.length } : {}),
  }];
};

export const cityToRow = (c: City) => [
  c.id, c.name, c.fullName ?? null, c.country ?? null, c.countryCode ?? null, c.state ?? null, c.hackers, c.lat ?? null, c.lon ?? null,
  c.bbox ? JSON.stringify(c.bbox) : null, c.placeType ?? null, c.wikidata ?? null, c.communityLinks ? JSON.stringify(c.communityLinks) : null,
  c.createdAt ?? null, c.zoom ?? null,
];
export const INSERT_PAGE = "INSERT INTO pages VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15) ON CONFLICT(id) DO NOTHING";
