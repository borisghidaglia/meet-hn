// A city's page, from its data file: the rules every writer shares (the
// sign-up's publish, hybrid/deploy.ts, the tests). Plain TypeScript with
// relative imports only, so plain Node runs it too.
//
// The data file (members/<cityId>.json on R2) is each city's one versioned
// source: its members, ready for the page (socials and interests parsed once,
// at sign-up), in the page's order. A publish patches it (each changed member
// set from their row as it is now: listed if their row is on this city,
// absent otherwise), writes it on condition it is still the version read,
// then renders the page's three files from it with no table reads.

export type StoredSocial = { name: string; value: string; url?: string };
export type Entry = { username: string; socials: StoredSocial[] | null; tags: string[] | null; updatedAt: number };
// `rev`: new at every write, so no two versions share an ETag (R2's ETag is
// the content's MD5: without it, a file back to an earlier content would let
// a write conditioned on that earlier version through).
export type MembersFile = { v: 1; cityId: string; builtAt: number; rev: string; members: Entry[] };
// A USER row, as far as a page needs it.
export type Row = { username: string; cityId: string; about: string; updatedAt: number };
export type ParseAbout = (about: string) => { socials: StoredSocial[] | null; tags: string[] | null };

export const membersKey = (cityId: string) => `members/${cityId}.json`;
// A data file older than this is rebuilt from the table at its next publish,
// so a patch that went wrong can't outlive it.
export const REBUILD_AFTER_MS = 30 * 24 * 3600_000;

// The live page's order: its members as the city index returns them, oldest
// change first (app/_db/User.ts getUsers); the name breaks a tie.
export const byPageOrder = (a: Entry, b: Entry) =>
  a.updatedAt - b.updatedAt || (a.username < b.username ? -1 : a.username > b.username ? 1 : 0);

export const entryOf = (row: Row, parse: ParseAbout): Entry => ({ username: row.username, ...parse(row.about), updatedAt: row.updatedAt });

// The members with each changed person set from their row as it is now: on
// this city's list if their row is here, off it otherwise (`row` null: no
// row, they left). Setting, never adding, makes a repeat harmless.
export function applyChanges(members: Entry[], cityId: string, changes: { username: string; row: Row | null }[], parse: ParseAbout): Entry[] {
  const changed = new Set(changes.map((c) => c.username));
  const out = members.filter((m) => !changed.has(m.username));
  for (const { row } of changes) if (row && row.cityId === cityId) out.push(entryOf(row, parse));
  return out.sort(byPageOrder);
}

// A rebuild: the city's rows from the city index (eventually consistent)
// against the members the file says. Where they disagree on someone (on one
// list only, or not at the same change), only a strongly consistent read of
// that row can tell: those names are returned to be read.
export function toConfirm(indexRows: Row[], members: Entry[]): string[] {
  const fromIndex = new Map(indexRows.map((r) => [r.username, r.updatedAt]));
  const fromFile = new Map(members.map((m) => [m.username, m.updatedAt]));
  const names = new Set<string>();
  for (const [u, t] of fromIndex) if (fromFile.get(u) !== t) names.add(u);
  for (const [u, t] of fromFile) if (fromIndex.get(u) !== t) names.add(u);
  return [...names].sort();
}

// The members after a rebuild: the index's rows, with each confirmed row (or
// its absence) in place of what the index said.
export function rebuilt(cityId: string, indexRows: Row[], confirmed: Map<string, Row | null>, parse: ParseAbout): Entry[] {
  const rows = new Map(indexRows.filter((r) => r.cityId === cityId).map((r) => [r.username, r]));
  for (const [u, row] of confirmed) {
    if (row && row.cityId === cityId) rows.set(u, row);
    else rows.delete(u);
  }
  return [...rows.values()].map((r) => entryOf(r, parse)).sort(byPageOrder);
}

export const sameMembers = (a: Entry[], b: Entry[]) => JSON.stringify(a) === JSON.stringify(b);

// --- the page's files ---

// A city page is three files, one per request the browser makes for it: the
// HTML, the router's navigation (RSC: 1) and its first prefetch, the route
// tree (_tree). The router asks for nothing else, since the tree answer isn't
// marked postponed (src/edge.ts; the Cloudflare header rule).
export const pageKeys = (urlPath: string) => {
  const key = decodeURIComponent(urlPath).slice(1);
  return { html: `${key}.html`, rsc: `${key}.rsc`, tree: `${key}.segments/_tree.segment.rsc` };
};
export const HTML = { contentType: "text/html; charset=utf-8", cacheControl: "public, max-age=0, must-revalidate" };
export const RSC = { contentType: "text/x-component", cacheControl: "public, max-age=0, must-revalidate" };
export const JSON_FILE = { contentType: "application/json", cacheControl: "public, max-age=0, must-revalidate" };

// Nobody here (any more): the map at the place, as the live page redirects.
const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
export const stubHtml = (to: string) =>
  `<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><meta http-equiv="refresh" content="0;url=${attr(to)}"><link rel="canonical" href="${attr(to)}">`;
export const mapAt = (geo: { lat: number; lon: number } | null) =>
  geo && Number.isFinite(geo.lat) && Number.isFinite(geo.lon) ? `/?at=${geo.lat},${geo.lon}` : "/";

// --- the map's list, from the map files ---

type Spot = { id: string; name: string; lat: number; lon: number };
// The places with members as the map shows them (map/base.json's places and
// map/counts.json's counts and added places): the list a page's map zoom is
// measured against, as the live page measures it against the table's.
export function mapList(base: { places: Spot[] }, counts: { counts: Record<string, number>; added: Spot[] }) {
  const out: (Spot & { hackers: number })[] = [];
  const seen = new Set<string>();
  for (const p of [...base.places, ...counts.added]) {
    if (seen.has(p.id)) continue;
    seen.add(p.id);
    const n = counts.counts[p.id] ?? 0;
    if (n > 0) out.push({ ...p, hackers: n });
  }
  return out;
}
