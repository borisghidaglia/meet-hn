// The map's two files on R2, as the Cloudflare prototype has them (src/rows.ts,
// next/MapFromFiles.tsx reads them):
//   map/base.json   every page's name and spot: written by the deploy only
//   map/counts.json the count of each place with members, and the pages
//                   created since the deploy: the only map file a sign-up changes
// Plain TypeScript (no app imports): hybrid/deploy.ts uses it in plain Node.

export const BASE = "map/base.json";
export const COUNTS = "map/counts.json";

type Page = {
  id: string; name: string; fullName?: string; country?: string; countryCode?: string;
  lat?: number; lon?: number; placeType?: string; wikidata?: string; communityLinks?: unknown[]; hackers?: number;
};
export type MapBase = { id: string; name: string; fullName: string; lat: number; lon: number; country?: string; countryCode?: string; placeType?: string; wikidata?: string; links?: number };
export type CountsFile = { updatedAt: number; counts: Record<string, number>; added: MapBase[] };

export const toMapBase = (c: Page): MapBase | null => {
  if (c.lat === undefined || c.lon === undefined || !Number.isFinite(c.lat) || !Number.isFinite(c.lon)) return null;
  return {
    id: c.id, name: c.name, fullName: c.fullName || [c.name, c.country].filter(Boolean).join(", "), lat: c.lat, lon: c.lon,
    ...(c.country ? { country: c.country } : {}), ...(c.countryCode ? { countryCode: c.countryCode } : {}),
    ...(c.placeType ? { placeType: c.placeType } : {}), ...(c.wikidata ? { wikidata: c.wikidata } : {}),
    ...(c.communityLinks?.length ? { links: c.communityLinks.length } : {}),
  };
};

export const baseFile = (pages: Page[]) => ({ updatedAt: Date.now(), places: pages.flatMap((p) => toMapBase(p) ?? []) });

export const countsFile = (pages: Page[]): CountsFile => ({
  updatedAt: Date.now(),
  counts: Object.fromEntries(pages.filter((p) => (p.hackers ?? 0) > 0).map((p) => [p.id, p.hackers!]).sort((x, y) => (x[0]! < y[0]! ? -1 : 1))),
  added: [],
});

// The counts file with these pages' rows as the table holds them now: their
// count (none when 0), and a page the base file lacks in `added`. Setting the
// value read now, never adding to it, makes a repeat harmless.
export function patchCounts(file: CountsFile, inBase: (id: string) => boolean, pages: Page[]): CountsFile {
  const counts = { ...file.counts };
  const added = [...file.added];
  for (const p of pages) {
    if ((p.hackers ?? 0) > 0) counts[p.id] = p.hackers!;
    else delete counts[p.id];
    const m = toMapBase(p);
    if (m && !inBase(p.id) && !added.some((a) => a.id === p.id)) added.push(m);
  }
  return { updatedAt: Date.now(), counts, added };
}
