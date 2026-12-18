// The deploy's two steps that race with live publishes (hosting/deploy.ts: the
// data files and the city pages), written against a store so the tests can
// run them on a fake one (hosting/test/deploySteps.test.ts). Plain TypeScript
// with relative imports only.
//
// What they keep from the one-file-at-a-time deploy, and how:
//   - Every write is still conditional on the version read before the data
//     it holds (If-Match; If-None-Match: * for a file not there), each file
//     on its own: a batch is several such writes in one request, not one step.
//   - A page's versions are read (one listing) BEFORE its data file and the
//     map's counts, so a publish between the listing and a write changes an
//     ETag and the write is refused.
//   - After the writes, each city's data file must still be the version its
//     page was rendered from (one listing, in place of a HEAD per city), and
//     the map's counts must give the page the zoom it was rendered with (the
//     counts are read once before the renders and once after the writes, in
//     place of once per page). A city that fails either, or had a write
//     refused, is redone alone, exactly as the deploy did every city before:
//     its three versions, its data file, the counts, the three writes, the
//     data file checked again, up to 6 tries in all.
//   - A file whose bytes, content type and cache control are already what
//     this run would write is not written again. R2's ETag is the MD5 of a
//     file put in one piece (checked on the test bucket; another kind of ETag
//     only fails to match, and the file is written). The check that its data
//     and counts still hold is made all the same.
import { createHash } from "node:crypto";

import { COUNTS, type CountsFile } from "../app/_hybrid/mapFiles.ts";
import * as P from "../app/_hybrid/pages.ts";

export type Meta = { contentType: string; cacheControl: string };
export type Listed = { key: string; etag: string; size: number; contentType?: string; cacheControl?: string };
// etag: undefined = unconditional; null = only if missing; a string = only if still that version.
export type PutFile = { key: string; body: string | Uint8Array; meta: Meta; etag?: string | null };
export type Got = { text: string; etag: string };
export type Store = {
  // Every key under the prefix (with a delimiter: not those further down),
  // page after page: `each` sees every one, none is kept here.
  list(prefix: string, delimiter: string | undefined, each: (o: Listed) => void): Promise<void>;
  head(key: string): Promise<string | null>;
  get(key: string): Promise<Got | null>;
  getMany(files: { key: string; size: number }[]): Promise<Map<string, Got | null>>;
  // false: refused (the file is not the version asked for). A failure throws.
  put(f: PutFile): Promise<boolean>;
  putMany(files: PutFile[]): Promise<boolean[]>;
  del(key: string): Promise<void>;
};

export const etagOf = (body: string | Uint8Array) => `"${createHash("md5").update(body).digest("hex")}"`;
export const same = (cur: Listed | undefined, f: { body: string | Uint8Array; meta: Meta }) =>
  !!cur && cur.contentType === f.meta.contentType && cur.cacheControl === f.meta.cacheControl
  && cur.size === (typeof f.body === "string" ? Buffer.byteLength(f.body) : f.body.byteLength) && cur.etag === etagOf(f.body);

// What the bucket holds of these keys, in as few listings as their names
// allow: one per top folder, from the longest prefix its keys share (so old
// builds' files next to them cost a listing page, not a HEAD each), and one,
// not going into folders, for the keys at the root. Only the keys asked for
// are kept: the memory is theirs, however much else the bucket holds.
export async function listFor(store: Store, keys: Iterable<string>): Promise<Map<string, Listed>> {
  const want = new Set(keys);
  const groups = new Map<string, string>(); // top folder ("" = the root) → its keys' shared prefix
  for (const k of want) {
    const top = k.includes("/") ? k.slice(0, k.indexOf("/") + 1) : "";
    const cur = groups.get(top);
    if (cur === undefined) groups.set(top, k);
    else {
      let n = 0;
      while (n < cur.length && n < k.length && cur[n] === k[n]) n++;
      groups.set(top, cur.slice(0, n));
    }
  }
  const out = new Map<string, Listed>();
  for (const [top, prefix] of groups)
    await store.list(prefix, top === "" ? "/" : undefined, (o) => void (want.has(o.key) && out.set(o.key, o)));
  return out;
}

export const pool = async <T>(items: T[], n: number, fn: (t: T) => Promise<unknown>) => {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) await fn(items[i++]!); }));
};
export const rounds = <T>(items: T[], n: number) => Array.from({ length: Math.ceil(items.length / n) }, (_, i) => items.slice(i * n, (i + 1) * n));
// Cities read, made and written together: what one round holds in memory.
const ROUND = 30;

// --- the data files ---

export type City = { id: string; name: string; hackers?: number };
export type DataDeps = {
  refresh: boolean;
  concurrency: number; // city queries at once
  rows(cityId: string): Promise<P.Row[]>; // the city index (eventually consistent)
  userRow(username: string): Promise<P.Row | null>; // strongly consistent
  parseAbout: P.ParseAbout;
};

// A data file for each city with members that has none; `refresh`: every
// city's, rebuilt from the table. Which files are there comes from one
// listing; a refresh reads each (it is what the index is checked against).
// A refresh writes every file even when its members are the same: the file's
// `builtAt` is when it was last checked against the table, which a publish
// reads to rebuild a file older than 30 days (app/_hybrid/publish.ts).
export async function dataStep(store: Store, cities: City[], d: DataDeps) {
  let made = 0, had = 0, refreshed = 0, confirmedRows = 0;
  const listed = await listFor(store, cities.map((c) => P.membersKey(c.id)));
  const todo: City[] = [];
  for (const c of cities) {
    const there = listed.has(P.membersKey(c.id));
    if (!d.refresh && (there || (c.hackers ?? 0) === 0)) there && had++;
    else if (d.refresh && !there && (c.hackers ?? 0) === 0) continue; // an empty city with no file: nothing to refresh
    else todo.push(c);
  }
  for (const round of rounds(todo, ROUND)) {
    const cur = d.refresh ? await store.getMany(round.flatMap((c) => listed.get(P.membersKey(c.id)) ?? [])) : new Map<string, Got | null>();
    const puts: PutFile[] = [];
    const wasThere: boolean[] = [];
    await pool(round, d.concurrency, async (c) => {
      const file = cur.get(P.membersKey(c.id)) ?? null;
      const rows = await d.rows(c.id);
      // The index lags the table: where it and the file disagree (a sign-up or
      // delete the file has and the index not yet, or the reverse), the user's
      // own row, read strongly, decides, as a publish does (app/_hybrid/publish.ts).
      const confirmed = new Map<string, P.Row | null>();
      if (file) {
        const names = P.toConfirm(rows, (JSON.parse(file.text) as P.MembersFile).members);
        for (const u of names) confirmed.set(u, await d.userRow(u));
        confirmedRows += names.length;
      }
      const next: P.MembersFile = { v: 1, cityId: c.id, builtAt: Date.now(), rev: crypto.randomUUID(), members: P.rebuilt(c.id, rows, confirmed, d.parseAbout) };
      // Missing: only if still missing. Refresh: only if still the version read.
      puts.push({ key: P.membersKey(c.id), body: JSON.stringify(next), meta: P.JSON_FILE, etag: file?.etag ?? null });
      wasThere.push(!!file);
    });
    const ok = await store.putMany(puts);
    ok.forEach((done, i) => {
      if (!done) had++; // a publish wrote it meanwhile: its version is newer
      else if (wasThere[i]) refreshed++;
      else made++;
    });
  }
  return { made, refreshed, had, confirmedRows };
}

// --- the city pages ---

export type Geo = { lat: number; lon: number };
export type Renderer<C extends City> = {
  cityPath(c: C): string;
  cityGeo(c: C): Geo | null;
  // The map zoom of a page at `geo`, from the places the counts put on the map.
  zoomWith(counts: CountsFile): (geo: Geo) => number;
  // The page's three files; throws when it can't be rendered.
  page(c: C, members: P.Entry[], geo: Geo | null, zoom: number | undefined): { html: string; rsc: string; tree: string };
};
export type PagesOptions = { sleep?: (ms: number) => Promise<unknown>; redoConcurrency?: number; concurrency?: number };

const NO_COUNTS = '{"counts":{},"added":[]}';
const MAX_TRIES = 6;

export async function pagesStep<C extends City>(store: Store, cities: C[], r: Renderer<C>, o: PagesOptions = {}) {
  const sleep = o.sleep ?? ((ms: number) => new Promise((res) => setTimeout(res, ms)));
  let rendered = 0, stubs = 0, redone = 0, written = 0, unchanged = 0;
  const noData: string[] = [];
  const keysOf = (c: C) => P.pageKeys(c.id);

  // One city alone, as every city was done before: used for a city whose
  // write was refused or whose data or zoom moved (from try 2: a redo), and
  // for the few the pass below leaves aside (from try 1).
  const alone = async (c: C, from: number) => {
    const urlPath = r.cityPath(c);
    const keys = P.pageKeys(c.id);
    const geo = r.cityGeo(c);
    for (let tries = from; tries <= MAX_TRIES; tries++) {
      if (tries > 1) await sleep(300 * tries + Math.random() * 300);
      const [eHtml, eRsc, eTree] = await Promise.all([store.head(keys.html), store.head(keys.rsc), store.head(keys.tree)]);
      const file = await store.get(P.membersKey(c.id));
      // A city with members and no data file: never a stub over its page (the "data" step makes the file).
      if (!file && (c.hackers ?? 0) > 0) return void noData.push(c.id);
      const members = file ? (JSON.parse(file.text) as P.MembersFile).members : [];
      // After the page's versions, as a publish reads them: a neighbour's
      // publish that changed this page's zoom since is either seen here or
      // refuses the writes below.
      const settled = async () => !file || (await store.head(P.membersKey(c.id))) === file.etag;
      if (!members.length) {
        // As publish.ts: the stub first, on its version; then the other two
        // files; if the stub was replaced meanwhile, start again.
        if (!(await store.put({ key: keys.html, body: P.stubHtml(P.mapAt(geo)), meta: P.HTML, etag: eHtml }))) { redone++; continue; }
        const stub = await store.head(keys.html);
        await Promise.all([eRsc ? store.del(keys.rsc) : null, eTree ? store.del(keys.tree) : null]);
        if ((await store.head(keys.html)) !== stub || !(await settled())) { redone++; continue; }
        return void stubs++;
      }
      const counts = JSON.parse((await store.get(COUNTS))?.text ?? NO_COUNTS) as CountsFile;
      const page = r.page(c, members, geo, geo ? r.zoomWith(counts)(geo) : undefined);
      const ok = await Promise.all([
        store.put({ key: keys.rsc, body: page.rsc, meta: P.RSC, etag: eRsc }),
        store.put({ key: keys.tree, body: page.tree, meta: P.RSC, etag: eTree }),
        store.put({ key: keys.html, body: page.html, meta: P.HTML, etag: eHtml }),
      ]);
      if (ok.includes(false) || !(await settled())) { redone++; continue; } // a publish got there first: redo from its data
      return void rendered++;
    }
    throw new Error(`${urlPath}: not settled`);
  };

  // 1. Every page's versions, first. Then which data files are there, and
  //    the map's counts.
  const pages = await listFor(store, cities.flatMap((c) => Object.values(keysOf(c))));
  const data = await listFor(store, cities.map((c) => P.membersKey(c.id)));
  const counts = await store.get(COUNTS);
  const zoomOf = r.zoomWith(JSON.parse(counts?.text ?? NO_COUNTS) as CountsFile);

  // 2. Each city rendered from its data file; the files that differ written,
  //    each on the version listed.
  type Done = { c: C; fileEtag: string | null; stub: boolean; geo: Geo | null; zoom: number | undefined };
  const done: Done[] = [];
  const first: C[] = []; // left to `alone`, from its first try
  const again: C[] = []; // a write refused, or not settled: redone
  await pool(rounds(cities, ROUND), o.concurrency ?? 4, async (round) => {
    const files = await store.getMany(round.flatMap((c) => data.get(P.membersKey(c.id)) ?? []));
    const puts: (PutFile & { of: Done })[] = [];
    const mine: Done[] = [];
    for (const c of round) {
      const file = files.get(P.membersKey(c.id)) ?? null;
      // No file listed (one may have come since) and members to show: `alone`
      // reads it, and stops the deploy if it is still not there.
      if (!file && ((c.hackers ?? 0) > 0 || data.has(P.membersKey(c.id)))) { first.push(c); continue; }
      const members = file ? (JSON.parse(file.text) as P.MembersFile).members : [];
      const keys = keysOf(c);
      const geo = r.cityGeo(c);
      const cur = { html: pages.get(keys.html), rsc: pages.get(keys.rsc), tree: pages.get(keys.tree) };
      if (!members.length) {
        // Already the redirect to the map, and nothing else: left as it is.
        // Otherwise `alone` writes it (the stub, then the two deletes).
        if (same(cur.html, { body: P.stubHtml(P.mapAt(geo)), meta: P.HTML }) && !cur.rsc && !cur.tree) mine.push({ c, fileEtag: file?.etag ?? null, stub: true, geo, zoom: undefined });
        else first.push(c);
        continue;
      }
      const zoom = geo ? zoomOf(geo) : undefined;
      const page = r.page(c, members, geo, zoom);
      const d: Done = { c, fileEtag: file!.etag, stub: false, geo, zoom };
      mine.push(d);
      for (const f of [
        { key: keys.rsc, body: page.rsc, meta: P.RSC, cur: cur.rsc },
        { key: keys.tree, body: page.tree, meta: P.RSC, cur: cur.tree },
        { key: keys.html, body: page.html, meta: P.HTML, cur: cur.html },
      ]) {
        if (same(f.cur, f)) unchanged++;
        else puts.push({ key: f.key, body: f.body, meta: f.meta, etag: f.cur?.etag ?? null, of: d });
      }
    }
    const ok = await store.putMany(puts);
    const refused = new Set<Done>();
    ok.forEach((x, i) => (x ? written++ : refused.add(puts[i]!.of)));
    for (const d of mine) (refused.has(d) ? again.push(d.c) : done.push(d));
  });

  // 3. After the writes: each data file still the version rendered from, and
  //    the counts still giving each page its zoom.
  const dataNow = await listFor(store, done.flatMap((d) => (d.fileEtag ? [P.membersKey(d.c.id)] : [])));
  const countsNow = await store.get(COUNTS);
  // The counts file's every write differs (its updatedAt): the same ETag, no write since.
  const zoomNow = (countsNow?.etag ?? null) === (counts?.etag ?? null) ? null : r.zoomWith(JSON.parse(countsNow?.text ?? NO_COUNTS) as CountsFile);
  for (const d of done) {
    if (d.fileEtag && dataNow.get(P.membersKey(d.c.id))?.etag !== d.fileEtag) again.push(d.c);
    else if (zoomNow && !d.stub && d.geo && zoomNow(d.geo) !== d.zoom) again.push(d.c);
    else d.stub ? stubs++ : rendered++;
  }

  // 4. The cities left aside, and the ones to redo, each alone.
  redone += again.length;
  await pool([...first.map((c) => [c, 1] as const), ...again.map((c) => [c, 2] as const)], o.redoConcurrency ?? 16, ([c, from]) => alone(c, from));
  return { rendered, stubs, redone, written, unchanged, noData };
}

// --- the old ids' redirect files ---

// Each REDIRECT row (entityId: an old id; to: the page it is now) as a
// redirect file at the old id's page key, to that page's own path. Never at a
// live page's id (its page wins), nor to a page that isn't there.
// An old id with an apostrophe or a bracket ("it-Reggio-nell'Emilia",
// "fr-Lille)"): HN ends a link there, so bios link to the part before it.
// That part gets the same file, when it is no id itself and every old id
// cut to it goes to the same page; otherwise its key is in `withdraw` (a file
// an earlier deploy wrote there, when it was unambiguous).
export function redirectPlan<C extends City>(rows: { entityId: string; to: string }[], live: Map<string, C>, cityPath: (c: C) => string) {
  const files: { from: string; key: string; body: string }[] = [];
  let onLivePage = 0, noTarget = 0;
  for (const row of rows) {
    if (live.has(row.entityId)) { onLivePage++; continue; }
    const target = live.get(row.to);
    if (!target) { noTarget++; continue; }
    files.push({ from: row.entityId, key: P.redirectKey(row.entityId), body: P.stubHtml(cityPath(target)) });
  }
  const ids = new Set(rows.map((row) => row.entityId));
  const cuts = new Map<string, { from: string; key: string; body: string } | null>();
  for (const f of [...files]) {
    const cut = f.from.split(/['()]/)[0]!;
    if (cut === f.from || !cut || live.has(cut) || ids.has(cut)) continue;
    const had = cuts.get(cut);
    cuts.set(cut, had === undefined ? { from: cut, key: P.redirectKey(cut), body: f.body } : had && had.body === f.body ? had : null);
  }
  const withdraw: string[] = [];
  for (const [cut, f] of cuts) f ? files.push(f) : withdraw.push(P.redirectKey(cut));
  return { files, withdraw, onLivePage, noTarget, cutShort: files.length - (rows.length - onLivePage - noTarget) };
}
