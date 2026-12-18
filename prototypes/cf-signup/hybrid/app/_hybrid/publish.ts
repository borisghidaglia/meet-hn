import "server-only";

// Publishing a city: its open notes applied to its data file, and its page's
// three files written from that file, each write on condition that nothing
// newer got there first (R2 If-Match). One publish applies every open note of
// the city in one write of its data file (R2 takes about one write a second
// per key), so a busy city costs no more writes than a quiet one.
//
//  1. The page files' versions, then everything they are made from (the
//     city row, the data file, the notes, the map's counts). A write that
//     lost a race to a newer one is refused; this publish then starts again
//     from fresh data, so the last write is always from the newest data.
//  2. Each person with a note: listed if their row (as it is now) is on this
//     city, absent otherwise. The request's own user, whose change this
//     request just saved, is taken as saved if under REUSE_MS have passed
//     since (the profile limit allows no newer change for 10 s); a retry, a
//     later request and the sweep read the row.
//  3. Integrity: the members listed must be the city's count (read strongly).
//     When they differ with nothing in flight, the file is rebuilt from the
//     table's rows (the city index, any disagreement settled by strongly
//     consistent reads) and an alert is sent; if the rows then differ from
//     the count, the count is the one set to the rows (only if still the
//     value read). A file missing, or older than 30 days, is rebuilt too.
//  4. The data file, the page's files (an empty city: the redirect to the
//     map), the map's counts; the URL purged; the notes applied deleted.
// Reads per publish do not grow with the city: the city row, one notes query,
// the rows of people with notes. Only a rebuild reads the whole city.

import { QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";

import { docClient } from "@/app/_db/Client";
import { getCityFromDb, getUserFromDb } from "@/app/_db/Membership";
import type { City, DbUser } from "@/app/_db/schema";

import { alert } from "./alerts";
import { BASE, COUNTS, CountsFile, MapBase, patchCounts } from "./mapFiles";
import { cityNotes, deleteNote, OpenNote, owesPeople, sameNotes } from "./notes";
import * as P from "./pages";
import { getRenderer, lib } from "./render";
import * as store from "./store";

const TABLE = () => process.env.DYNAMODB_TABLE!;
export const REUSE_MS = 8_000;
const MAX_TRIES = 8;

// The request's own change, as it saved it (`row` null: the row was deleted).
export type Own = { username: string; row: P.Row | null; now: number };
export type Published = {
  cityId: string; ok: boolean; tries?: number; ms: number; page?: string; error?: string;
  idle?: true; gone?: true; emptied?: true; rebuilt?: true; countFixed?: true; applied?: number; waiting?: number;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const toRow = (u: DbUser | undefined | null): P.Row | null =>
  u ? { username: u.username, cityId: u.cityId, about: u.about, updatedAt: u.updatedAt } : null;

// --- purges ---

// The site's host (meet.hn; the test: meethn-test.0m.studio). A page is purged
// by the URL visitors ask for, not the key it is rewritten to.
const site = () => process.env.SITE_HOST ?? "meet.hn";
export const siteUrl = (urlPath: string) => `https://${site()}${urlPath}`;
// Each file twice: as asked plainly, and as asked with the site's Origin. The
// map's files are preloaded with crossorigin (next/MapComponent.tsx), so the
// browser sends Origin, and Cloudflare keeps that answer under its own cache
// key: a purge by URL alone leaves it, cached for a year (the map showed a
// count from before the last sign-ups).
export const purgeFiles = (files: string[], origin: string) =>
  files.flatMap((url) => [url, { url, headers: { Origin: origin } }]);
export async function purge(files: string[]) {
  if (!process.env.PURGE_API) return; // local: no cache in front
  if (!files.every((f) => f.startsWith(`https://${site()}/`))) throw new Error("purge: not this site's URL");
  const r = await fetch(process.env.PURGE_API, {
    method: "POST", cache: "no-store",
    headers: { "content-type": "application/json", ...(process.env.PURGE_TOKEN ? { authorization: `Bearer ${process.env.PURGE_TOKEN}` } : {}) },
    body: JSON.stringify({ files: purgeFiles(files, `https://${site()}`) }),
  });
  if (!r.ok) throw new Error(`purge: ${r.status}`);
}

// --- the map files ---

// Changes with a deploy only; checked again (one HEAD) at most once a minute,
// so an instance that read it before a deploy rewrote it catches up.
let base: { places: MapBase[]; ids: Set<string>; etag: string; checkedAt: number } | null = null;
async function readBase() {
  if (base && Date.now() - base.checkedAt < 60_000) return base;
  if (base && (await store.head(BASE)) === base.etag) return ((base.checkedAt = Date.now()), base);
  const f = await store.get(BASE);
  if (!f) throw new Error(`no ${BASE}`);
  const places = (JSON.parse(f.text) as { places: MapBase[] }).places;
  return (base = { places, ids: new Set(places.map((p) => p.id)), etag: f.etag, checkedAt: Date.now() });
}
const readCounts = async (): Promise<{ file: CountsFile; etag: string | null }> => {
  const f = await store.get(COUNTS);
  return f ? { file: JSON.parse(f.text) as CountsFile, etag: f.etag } : { file: { updatedAt: 0, counts: {}, added: [] }, etag: null };
};

// The places on the map now, from its files (no table read).
export async function mapListNow() {
  const [b, { file }] = await Promise.all([readBase(), readCounts()]);
  return P.mapList(b, file);
}

// The counts file with these cities' counts as the table holds them now:
// read strongly AFTER the file, so of two patches racing, the one written
// last holds the newer count. Unchanged: no write.
export async function patchCountsFor(ids: string[]) {
  const { ids: inBase } = await readBase();
  for (let tries = 1; tries <= 10; tries++) {
    const cur = await readCounts();
    const pages = (await Promise.all(ids.map((id) => getCityFromDb(id)))).filter((p): p is City => p !== undefined);
    const next = patchCounts(cur.file, (id) => inBase.has(id), pages);
    if (JSON.stringify(next.counts) === JSON.stringify(cur.file.counts) && next.added.length === cur.file.added.length) return { tries, written: false };
    if (await store.put(COUNTS, JSON.stringify(next), P.JSON_FILE, cur.etag)) {
      await purge([siteUrl(`/${COUNTS}`)]);
      return { tries, written: true };
    }
    // Another publish wrote it first (or within R2's second per key): patch the newer file.
    await sleep(200 + Math.random() * Math.min(800 * tries, 2000)); // ≤ 22 s in all
  }
  throw new Error("counts: not settled");
}

// --- the table, for a rebuild ---

// The city's rows from the city index (eventually consistent): what a
// rebuild starts from, before the strongly consistent reads settle it.
async function cityRows(cityId: string): Promise<P.Row[]> {
  const out: P.Row[] = [];
  let start: Record<string, unknown> | undefined;
  do {
    const r = await docClient.send(new QueryCommand({
      TableName: TABLE(), IndexName: "cityId-updatedAt-index", ExclusiveStartKey: start,
      KeyConditionExpression: "cityId = :c", ExpressionAttributeValues: { ":c": cityId },
      ProjectionExpression: "username, cityId, about, updatedAt",
    }));
    out.push(...((r.Items ?? []) as P.Row[]));
    start = r.LastEvaluatedKey;
  } while (start);
  return out;
}

async function rebuildMembers(cityId: string, patched: P.Entry[] | null, confirmed: Map<string, P.Row | null>) {
  const rows = await cityRows(cityId);
  // Without a file there is nothing to settle against: the index's rows, and
  // the people with notes as just read.
  const names = patched ? P.toConfirm(rows, patched).filter((u) => !confirmed.has(u)) : [];
  for (let i = 0; i < names.length; i += 10)
    await Promise.all(names.slice(i, i + 10).map(async (u) => confirmed.set(u, toRow(await getUserFromDb(u)))));
  return P.rebuilt(cityId, rows, confirmed, lib.parseAbout);
}

// The count set to the rows' number, only if it is still the value read.
async function setCount(cityId: string, from: number, to: number) {
  try {
    await docClient.send(new UpdateCommand({
      TableName: TABLE(), Key: { entityType: "CITY", entityId: cityId }, UpdateExpression: "SET hackers = :to",
      ConditionExpression: from === 0 ? "attribute_exists(entityId) AND (attribute_not_exists(hackers) OR hackers = :from)" : "hackers = :from",
      ExpressionAttributeValues: { ":to": to, ":from": from },
    }));
    return true;
  } catch (e) {
    if ((e as { name?: string })?.name === "ConditionalCheckFailedException") return false;
    throw e;
  }
}

// --- one city ---

export type PublishOptions = { rebuild?: boolean; force?: boolean };

export async function publishCity(cityId: string, own?: Own, opts: PublishOptions = {}): Promise<Published> {
  const t0 = performance.now();
  const ms = () => Math.round(performance.now() - t0);
  let rebuiltOnce = false;
  let countFixed = false;
  for (let tries = 1; tries <= MAX_TRIES; tries++) {
    if (tries > 1) await sleep(100 * tries + Math.random() * 200 * tries);
    const city = await getCityFromDb(cityId); // strongly consistent: the count as it is now
    if (!city) {
      // No such page any more (merged away): its notes have nothing to apply to.
      await Promise.all((await cityNotes(cityId)).map(deleteNote));
      return { cityId, ok: true, tries, ms: ms(), gone: true };
    }
    const urlPath = lib.cityPath(city);
    const keys = P.pageKeys(city.id);

    // 1. The page files' versions first, then what they are made from.
    const [eHtml, eRsc, eTree] = await Promise.all([store.head(keys.html), store.head(keys.rsc), store.head(keys.tree)]);
    const file = await store.get(P.membersKey(cityId));
    const notes: OpenNote[] = await cityNotes(cityId);
    const cur = file ? (JSON.parse(file.text) as P.MembersFile) : null;

    // 2. The people with notes, each as their row is now. A zoom note is
    //    applied only once the cities whose change it follows have published
    //    their counts (the zoom is read from them); until then it stays.
    const people = [...new Set(notes.flatMap((n) => (n.mark.kind === "page" && n.mark.username ? [n.mark.username] : [])))];
    const zoomNotes = notes.filter((n) => n.mark.kind === "page" && !n.mark.username);
    const sources = [...new Set(zoomNotes.flatMap((n) => (n.mark.kind === "page" ? (n.mark.after ?? []) : [])))].filter((id) => id !== cityId);
    const waitingOn = new Set((await Promise.all(sources.map(async (id) => ((await owesPeople(id)) ? id : null)))).filter((id): id is string => id !== null));
    const applied = notes.filter((n) => n.mark.kind !== "page" || n.mark.username || !(n.mark.after ?? []).some((id) => waitingOn.has(id)));
    const ownNote = own && notes.find((n) => n.mark.kind === "page" && n.mark.username === own.username);
    const reuse = !!own && tries === 1 && ownNote?.markedAt === own.now && Date.now() - own.now < REUSE_MS;
    const confirmed = new Map<string, P.Row | null>(await Promise.all(people.map(async (u) =>
      [u, reuse && u === own!.username ? own!.row : toRow(await getUserFromDb(u))] as const)));
    let members = P.applyChanges(cur?.members ?? [], cityId, [...confirmed].map(([username, row]) => ({ username, row })), lib.parseAbout);
    let hackers = city.hackers ?? 0;

    // 3. Integrity.
    let rebuild = !cur || Date.now() - cur.builtAt > P.REBUILD_AFTER_MS || !!opts.rebuild;
    if (!rebuild && members.length !== hackers) {
      // Real, or did a change land while this publish read? Read again what could have moved.
      const [again, notesAgain, fileAgain] = await Promise.all([getCityFromDb(cityId), cityNotes(cityId), store.head(P.membersKey(cityId))]);
      if ((again?.hackers ?? 0) !== hackers || !sameNotes(notes, notesAgain) || fileAgain !== file?.etag) continue;
      await alert({ kind: "mismatch", cityId, page: urlPath, listed: members.length, count: hackers });
      rebuild = true;
    }
    if (rebuild) {
      members = await rebuildMembers(cityId, cur ? members : null, confirmed);
      rebuiltOnce = true;
    }
    if (members.length !== hackers) {
      // The rows are the truth; the count follows them.
      if (!(await setCount(cityId, hackers, members.length))) continue; // it changed meanwhile: start again
      await alert({ kind: "countFixed", cityId, page: urlPath, from: hackers, to: members.length });
      hackers = members.length;
      countFixed = true;
    }

    // 4a. The data file, when it changed.
    const changed = !cur || rebuild || !P.sameMembers(cur.members, members);
    let dataEtag = file?.etag ?? null;
    if (changed) {
      const next: P.MembersFile = { v: 1, cityId, builtAt: rebuild || !cur ? Date.now() : cur.builtAt, rev: crypto.randomUUID(), members };
      const written = await store.put(P.membersKey(cityId), JSON.stringify(next), P.JSON_FILE, file?.etag ?? null);
      if (!written) continue;
      dataEtag = written;
    } else if (!applied.length && !countFixed && !opts.force && eHtml) {
      return { cityId, ok: true, tries, ms: ms(), page: urlPath, idle: true, ...(notes.length ? { waiting: notes.length } : {}) }; // nothing owed yet
    }

    // 4b. The page's files.
    const geo = lib.cityGeo(city);
    let emptied = false;
    if (members.length === 0) {
      // The redirect to the map: its HTML first, on its version (the lock); the
      // other two files go after it. R2 has no conditional delete, so a newer
      // publish could lose a file to these deletes: if the HTML is no longer
      // this one afterwards, start again (that rewrites them from fresh data).
      const stub = await store.put(keys.html, P.stubHtml(P.mapAt(geo)), P.HTML, eHtml);
      if (!stub) continue;
      await Promise.all([eRsc ? store.del(keys.rsc) : null, eTree ? store.del(keys.tree) : null]);
      if ((await store.head(keys.html)) !== stub) continue;
      emptied = true;
    } else {
      const [{ file: counts }, b, r] = await Promise.all([readCounts(), readBase(), getRenderer()]);
      const zoom = geo ? lib.placeZoom(geo, lib.mapPlaces(P.mapList(b, counts))) : undefined;
      const html = r.renderCityPage({ ...city, hackers, lat: geo?.lat ?? 0, lon: geo?.lon ?? 0, ...(zoom === undefined ? {} : { zoom }) }, members);
      const rsc = lib.flightOf(html);
      if (rsc === null) throw new Error(`render ${urlPath}: no flight in the HTML`);
      const ok = await Promise.all([
        store.put(keys.rsc, rsc, P.RSC, eRsc),
        store.put(keys.tree, r.routeTree(urlPath), P.RSC, eTree),
        store.put(keys.html, P.withOwnAddress(html, urlPath), P.HTML, eHtml),
      ]);
      if (ok.includes(false)) continue;
    }
    // A newer publish of this city may have written its files between our
    // reads and our writes, with content equal to what we read (so our
    // If-Match passed). If the data file is no longer ours, start again from it.
    if (dataEtag !== "written" && (await store.head(P.membersKey(cityId))) !== dataEtag) continue;

    // 4c. The map's counts (a member joined or left, or the count was set),
    //     the purge, and the notes applied.
    if (people.length || countFixed || rebuild) await patchCountsFor([cityId]);
    // The page's own address, and the bare one its links and old bios use.
    await purge([siteUrl(urlPath), siteUrl(`/city/${encodeURIComponent(cityId)}`)]);
    await Promise.all(applied.map(deleteNote));
    return {
      cityId, ok: true, tries, ms: ms(), page: urlPath, applied: applied.length, ...(applied.length < notes.length ? { waiting: notes.length - applied.length } : {}),
      ...(emptied ? { emptied: true as const } : {}), ...(rebuiltOnce ? { rebuilt: true as const } : {}), ...(countFixed ? { countFixed: true as const } : {}),
    };
  }
  throw new Error(`not settled after ${MAX_TRIES} tries`);
}

// Several cities, each on its own, PARALLEL at a time (a long list, like a
// place's neighbours, doesn't burst the table's read cap); a failure is
// reported, not thrown.
const PARALLEL = 4;
export async function publishCities(ids: string[], own?: Own, opts?: PublishOptions): Promise<Published[]> {
  const list = [...new Set(ids)];
  const out: Published[] = new Array(list.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(PARALLEL, list.length) }, async () => {
    while (next < list.length) {
      const i = next++;
      const id = list[i]!;
      const t0 = performance.now();
      try {
        out[i] = await publishCity(id, own, opts);
      } catch (e) {
        console.error("publish", id, e);
        out[i] = { cityId: id, ok: false, ms: Math.round(performance.now() - t0), error: String((e as Error)?.message ?? e) };
      }
    }
  }));
  return out;
}

// What a request tells its user when the page they land on couldn't be
// updated: the change is saved, and its note waits for the sweep.
export const NOT_PUBLISHED = "You're signed up, but your page couldn't be updated right now. If it doesn't appear shortly, email hi@meet.hn and we'll fix it.";
export const reportFailed = (failed: Published[], username: string) =>
  Promise.all(failed.map((p) => alert({ kind: "failed", cityId: p.cityId, ...(p.page ? { page: p.page } : {}), usernames: [username], reason: p.error ?? "unknown" })));
