// The hybrid's deploy: the build's files onto R2 (through the writer's /__s3,
// src/edge.ts), in the order a deploy needs:
//   1. the build's JS, CSS and public files (new names; the old ones stay, for
//      pages still cached or open in a tab), the pages a sign-up never changes
//      (the map, feedback, delete, not found) as Next prerendered them, and
//      the build's city-page template (_hybrid/template-<build>.json, which
//      the sign-up function renders with: app/_hybrid/render.ts);
//   2. the map files, from the table's city rows (base.json, then counts.json
//      on condition it is still the version read, since publishes patch it);
//   3. a data file for each city with members that has none (the first
//      deploy: all of them), from the city index, on condition there is
//      still none (a sign-up's publish may have made it meanwhile);
//   4. every city page rendered anew from its data file, with this build's
//      template, so every page loads this build's scripts: no table read per
//      page. Each file is written on condition it is still the version read
//      before its data, so a sign-up's newer publish is never overwritten
//      (that city is redone from its newer data file);
//   5. a redirect file for each old id (the table's REDIRECT rows: merged
//      pages, ids from before the OSM migration, the ids of old bio links)
//      where its page would be (city/<old id>.html, pages.ts pageKeys), to
//      the page it is now; never over a live page's id;
//   6. the site's whole host purged from the CDN (pages are cached there for
//      a year and purged one by one on change: without this a deploy's pages
//      would wait for their next sign-up). PURGE_API (the zone's purge_cache
//      URL), PURGE_TOKEN and SITE_HOST; locally (no Cloudflare) nothing to do.
// The function must be deployed after step 1 (it reads its template) and
// before step 4 (so no older function renders after it).
//   DYNAMODB_ENDPOINT=http://localhost:<port> DYNAMODB_TABLE=<name>-local EDGE=http://localhost:8796 node --experimental-strip-types hybrid/deploy.ts [steps]
// steps: "assets,map,data,pages,purge" (default: all). The test (hybrid/TEST.md):
// TARGET=test, the test table copy with the test user's key, EDGE the test's
// writer Worker; robots.txt disallows all. Production: TARGET=prod, the live
// table, EDGE the production writer (wrangler.writer.prod.toml), its URL kept out of the repo
// (PROD_WRITER_URL in .env: each request counts toward the daily limit), SITE_HOST
// meet.hn; the build's own robots.txt.
// REFRESH=1: the "data" step rebuilds every city's data file from the table
// (each on condition it is still the version read), not only missing ones:
// the go-live deploy, so files written before it can't be stale.
// DATA_CONCURRENCY (default 4; prod 2): city queries at once, so the live
// app keeps most of the table's read cap during a deploy.
// What a run asks of the writer (hybrid/deploySteps.ts has the rules): what
// is there comes from listings (the writer's /__list: a page of keys with
// their ETags, in place of a HEAD per file); a file already as this run would
// write it is not written again; data files and pages travel several to a
// request (/__batch), each still written on its own condition. The writer
// must have both (src/edge.ts) before this runs.
// The last line logged (also when a run fails) counts the requests sent to the writer, by step and
// method (each is one Worker request; the free plan allows 100,000 a day,
// shared by every Worker of the account).
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { baseFile, BASE, COUNTS, patchCounts, type CountsFile, type MapBase } from "./app/_hybrid/mapFiles.ts";
import * as P from "./app/_hybrid/pages.ts";
import { dataStep, listFor, pagesStep, pool, rounds, same, type Listed, type PutFile, type Store } from "./deploySteps.ts";

const APP = ".hybrid-app";
const SERVER = `${APP}/.next/server/app`;
const EDGE = process.env.EDGE ?? "http://localhost:8796";
const TOKEN = process.env.SHIM_TOKEN ?? "local-dev-only";
const STEPS = new Set((process.argv[2] ?? "assets,map,data,pages,redirects,purge").split(","));
const { DYNAMODB_ENDPOINT = "", DYNAMODB_TABLE = "" } = process.env;
const TEST = process.env.TARGET === "test";
const PROD = process.env.TARGET === "prod";
const LIVE_TABLE = "CityUserTable-prod-2024-09-21-1-restored-2024-10-8";
if (PROD) {
  if (DYNAMODB_TABLE !== LIVE_TABLE || DYNAMODB_ENDPOINT || !process.env.AWS_ACCESS_KEY_ID) throw new Error("TARGET=prod: the live table, with its key");
  if (!process.env.PROD_WRITER_URL || EDGE !== process.env.PROD_WRITER_URL || TOKEN.length < 32) throw new Error("TARGET=prod: EDGE must be the production writer (PROD_WRITER_URL, in .env), with its token");
} else if (TEST) {
  if (DYNAMODB_TABLE !== "CityUserTable-hybrid-test" || DYNAMODB_ENDPOINT || !process.env.AWS_ACCESS_KEY_ID) throw new Error("TARGET=test: the test table copy only, with the test user's key");
  if (!process.env.TEST_WRITER_URL || EDGE !== process.env.TEST_WRITER_URL || TOKEN.length < 32) throw new Error("TARGET=test: EDGE must be the test's writer (TEST_WRITER_URL), with its token");
} else {
  if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(DYNAMODB_ENDPOINT) || !DYNAMODB_TABLE.endsWith("-local") || /prod|analysis/i.test(DYNAMODB_TABLE))
    throw new Error("set DYNAMODB_ENDPOINT to a local DynamoDB and DYNAMODB_TABLE to a local copy");
  if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(EDGE)) throw new Error("EDGE must be the local edge Worker");
}
// The build must be this target's (hybrid/build.sh writes which, and where its
// pages send the form): a test build deployed to meet.hn would send sign-ups to
// the test API, a prod build on the test site would send them to the live one.
{
  const [built = "", api = ""] = fs.readFileSync(`${APP}/HYBRID_TARGET`, "utf8").trim().split(" ");
  const want = PROD ? "prod" : TEST ? "test" : "local";
  const wantApi = PROD ? "https://api.meet.hn" : TEST ? "https://meethn-test-api.0m.studio" : null;
  if (built !== want || (wantApi && api !== wantApi)) throw new Error(`this build is TARGET=${built || "?"} (API ${api || "?"}), not ${want}: rebuild with hybrid/build.sh`);
}
const BUILD = fs.readFileSync(`${APP}/HYBRID_BUILD_ID`, "utf8").trim();
const lib = await import(path.resolve(`${APP}/app/_hybrid/render.generated.js`));
const template = JSON.parse(fs.readFileSync(`${APP}/hybrid-template.json`, "utf8"));
const t0 = Date.now();
const log = (o: object) => console.log(JSON.stringify({ s: (Date.now() - t0) / 1000, ...o }));

// --- R2, through the writer ---
const s3 = (key: string) => `${EDGE}/__s3/${encodeURIComponent(key)}`;
const auth = { authorization: `Bearer ${TOKEN}` };
// A dropped connection (seen: ECONNRESET mid-deploy) is retried, as the
// writer's answers are: every request here is safe to repeat (a conditional
// PUT that landed answers 412 the second time, which counts as "someone else").
let step = "start";
const sent: Record<string, Record<string, number>> = {};
// At exit, so a run that fails says what it sent too.
process.on("exit", () => log({ step: "requests", writer: Object.values(sent).reduce((n, m) => n + Object.values(m).reduce((a, b) => a + b, 0), 0), ...sent }));
async function fetch(url: string, init: RequestInit): Promise<Response> {
  for (let tries = 1; ; tries++) {
    if (url.startsWith(`${EDGE}/`)) {
      const m = url.startsWith(`${EDGE}/__list`) ? "LIST" : url.startsWith(`${EDGE}/__batch`) ? "BATCH" : (init.method ?? "GET");
      (sent[step] ??= {})[m] = (sent[step]![m] ?? 0) + 1; // every attempt: a retry is a Worker request too
    }
    try {
      return await globalThis.fetch(url, init);
    } catch (e) {
      if (tries >= 5) throw e;
      await new Promise((res) => setTimeout(res, 250 * 2 ** tries + Math.random() * 250));
    }
  }
}
async function head(key: string) {
  const r = await fetch(s3(key), { method: "HEAD", headers: auth });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`HEAD ${key}: ${r.status}`);
  return r.headers.get("etag");
}
async function get(key: string) {
  const r = await fetch(s3(key), { headers: auth });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`GET ${key}: ${r.status}`);
  return { text: await r.text(), etag: r.headers.get("etag")! };
}
// etag: undefined = unconditional; null = only if missing; a string = only if still that version.
async function put(f: PutFile, from = 1) {
  for (let tries = from; ; tries++) {
    const cond: Record<string, string> = f.etag === undefined ? {} : f.etag === null ? { "if-none-match": "*" } : { "if-match": f.etag };
    const r = await fetch(s3(f.key), { method: "PUT", headers: { ...auth, ...cond, "content-type": f.meta.contentType, "x-cache-control": f.meta.cacheControl }, body: f.body });
    if (r.status === 412) return false;
    if (r.ok) return true;
    if (tries >= 4) throw new Error(`PUT ${f.key}: ${r.status}`);
    await new Promise((res) => setTimeout(res, 500 * tries)); // a 429 (one write a second per key) or a network error
  }
}
async function del(key: string) {
  const r = await fetch(s3(key), { method: "DELETE", headers: auth });
  if (!r.ok && r.status !== 404) throw new Error(`DELETE ${key}: ${r.status}`);
}
// One listing in place of a HEAD per file: every key under the prefix, with
// its ETag, size, content type and cache control, page after page.
async function list(prefix: string, delimiter: string | undefined, each: (o: Listed) => void) {
  let cursor: string | undefined;
  do {
    const q = new URLSearchParams({ prefix, ...(delimiter ? { delimiter } : {}), ...(cursor ? { cursor } : {}) });
    const r = await fetch(`${EDGE}/__list?${q}`, { headers: auth });
    if (r.status === 404) throw new Error("the writer has no /__list: deploy the writer (src/edge.ts) before running this deploy");
    if (!r.ok) throw new Error(`LIST ${prefix}: ${r.status}`);
    const page = (await r.json()) as { objects: Listed[]; cursor?: string };
    page.objects.forEach(each);
    cursor = page.cursor;
  } while (cursor);
}
// Several files in one request (src/edge.ts /__batch: 4 bytes of length, the
// JSON, the files' bytes). Each file keeps its own condition and gets its own
// answer. 6 files a batch: on the writer a file costs about 0.3 ms of CPU,
// and the free plan gives an invocation 10 ms (measured on the test writer
// with 8 files: 2 ms at the median, 6 at the 99th percentile, one batch in
// 292 at 10). A file too large for a batch goes alone.
// A batch that fails whole, or a file whose answer is neither done nor
// refused, is sent again file by file, with the single request's own retries:
// a write that had landed answers 412 then, as a repeated single PUT does.
const BATCH_OPS = 6;
const BATCH_BYTES = 4 * 1024 * 1024;
type BatchResult = { status: number; etag?: string; size?: number };
async function batch(ops: object[], bodies: Uint8Array[]): Promise<{ results: BatchResult[]; rest: Buffer } | null> {
  const json = Buffer.from(JSON.stringify({ ops }));
  const len = Buffer.alloc(4);
  len.writeUInt32BE(json.length);
  const r = await fetch(`${EDGE}/__batch`, { method: "POST", headers: { ...auth, "content-type": "application/octet-stream" }, body: Buffer.concat([len, json, ...bodies]) });
  if (!r.ok) return null;
  const buf = Buffer.from(await r.arrayBuffer());
  const n = buf.readUInt32BE(0);
  const { results } = JSON.parse(buf.subarray(4, 4 + n).toString()) as { results: BatchResult[] };
  if (results.length !== ops.length) return null;
  return { results, rest: buf.subarray(4 + n) };
}
const batches = <T>(items: T[], size: (t: T) => number) => {
  const out: T[][] = [];
  let bytes = 0;
  for (const it of items) {
    const last = out[out.length - 1];
    if (!last || last.length >= BATCH_OPS || bytes + size(it) > BATCH_BYTES) (out.push([it]), (bytes = size(it)));
    else (last.push(it), (bytes += size(it)));
  }
  return out;
};
async function putMany(files: PutFile[]): Promise<boolean[]> {
  const out = new Map<PutFile, boolean>();
  const bytes = new Map(files.map((f) => [f, typeof f.body === "string" ? Buffer.from(f.body) : f.body]));
  await pool(batches(files, (f) => bytes.get(f)!.byteLength), 4, async (group) => {
    const alone = group.length === 1; // one file: the single request is the same thing
    const res = alone ? null : await batch(group.map((f) => ({
      op: "put", key: f.key, size: bytes.get(f)!.byteLength, contentType: f.meta.contentType, cacheControl: f.meta.cacheControl,
      ...(f.etag === undefined ? {} : f.etag === null ? { ifNoneMatch: true } : { ifMatch: f.etag }),
    })), group.map((f) => bytes.get(f)!));
    for (const [i, f] of group.entries()) {
      const status = res?.results[i]!.status;
      out.set(f, status === 200 ? true : status === 412 ? false : await put(f, alone ? 1 : 2));
    }
  });
  return files.map((f) => out.get(f)!);
}
async function getMany(files: { key: string; size: number }[]) {
  const out = new Map<string, { text: string; etag: string } | null>();
  await pool(batches(files, (f) => f.size), 4, async (group) => {
    const res = group.length === 1 ? null : await batch(group.map((f) => ({ op: "get", key: f.key })), []);
    let at = 0;
    for (const [i, f] of group.entries()) {
      const a = res?.results[i];
      if (a?.status === 200 && a.etag && a.size !== undefined) out.set(f.key, { text: res!.rest.subarray(at, (at += a.size)).toString(), etag: a.etag });
      else out.set(f.key, a?.status === 404 ? null : await get(f.key));
    }
  });
  return out;
}
const store: Store = { list, head, get, getMany, put, putMany, del };

// --- the table ---
const require = createRequire(path.resolve("../../package.json"));
const { DynamoDBClient } = require("@aws-sdk/client-dynamodb");
const { DynamoDBDocumentClient, GetCommand, QueryCommand } = require("@aws-sdk/lib-dynamodb");
const db = DynamoDBDocumentClient.from(new DynamoDBClient(TEST || PROD
  ? { region: "us-east-1", maxAttempts: 10, retryMode: "adaptive" } // the table's read cap: back off, don't fail
  : { region: "us-east-1", endpoint: DYNAMODB_ENDPOINT, credentials: { accessKeyId: "local", secretAccessKey: "local" } }));
async function query(params: object) {
  const out: any[] = [];
  let start: unknown;
  do {
    const r = await db.send(new QueryCommand({ TableName: DYNAMODB_TABLE, ...params, ExclusiveStartKey: start }));
    out.push(...r.Items);
    start = r.LastEvaluatedKey;
  } while (start);
  return out;
}

// --- 1. assets, fixed pages, the template ---
const TYPES: Record<string, string> = {
  ".js": "application/javascript", ".css": "text/css", ".woff2": "font/woff2", ".svg": "image/svg+xml", ".png": "image/png",
  ".jpg": "image/jpeg", ".ico": "image/x-icon", ".json": "application/json", ".txt": "text/plain", ".xml": "application/xml",
  ".html": "text/html; charset=utf-8", ".rsc": "text/x-component", ".map": "application/json",
};
const IMMUTABLE = "public, max-age=31536000, immutable";
const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const typeOf = (f: string) => TYPES[path.extname(f)] ?? "application/octet-stream";
if (STEPS.has("assets")) {
  step = "assets";
  type Up = { key: string; file?: string; body?: string; type: string; cache: string };
  const assets: Up[] = [];
  for (const f of walk(`${APP}/.next/static`)) assets.push({ key: `_next/static/${path.relative(`${APP}/.next/static`, f)}`, file: f, type: typeOf(f), cache: IMMUTABLE });
  for (const f of walk(`${APP}/public`)) assets.push({ key: path.relative(`${APP}/public`, f), file: f, type: typeOf(f), cache: "public, max-age=3600" });
  for (const f of fs.readdirSync(SERVER)) {
    if (!f.endsWith(".body")) continue; // the metadata routes: favicon, robots, sitemap, places.json
    const meta = JSON.parse(fs.readFileSync(`${SERVER}/${f.slice(0, -5)}.meta`, "utf8"));
    assets.push({ key: f.slice(0, -5), file: `${SERVER}/${f}`, type: meta.headers?.["content-type"] ?? typeOf(f.slice(0, -5)), cache: "public, max-age=3600" });
  }
  if (TEST) {
    const robots = { key: "robots.txt", body: "User-agent: *\nDisallow: /\n", type: "text/plain", cache: "public, max-age=3600" };
    const i = assets.findIndex((u) => u.key === "robots.txt");
    if (i >= 0) assets[i] = robots;
    else assets.push(robots);
  }
  assets.push({ key: `_hybrid/template-${BUILD}.json`, body: JSON.stringify(template), type: "application/json", cache: "no-store" });
  const pages: Up[] = [];
  for (const p of ["index", "feedback", "delete", "_not-found"]) {
    const src = `${SERVER}/${p}`;
    pages.push({ key: `${p}.html`, file: `${src}.html`, type: TYPES[".html"]!, cache: P.HTML.cacheControl });
    pages.push({ key: `${p}.rsc`, file: `${src}.rsc`, type: TYPES[".rsc"]!, cache: P.RSC.cacheControl });
    for (const f of walk(`${src}.segments`)) pages.push({ key: `${p}.segments/${path.relative(`${src}.segments`, f)}`, file: f, type: TYPES[".rsc"]!, cache: P.RSC.cacheControl });
  }
  // Only the files that aren't there already as this build has them (one
  // listing per folder). As before, unconditional: nothing else writes these.
  const there = await listFor(store, [...assets, ...pages].map((u) => u.key));
  let written = 0;
  const up = (ups: Up[]) => pool(rounds(ups, 30), 4, async (round) => {
    const files = round.map((u) => ({ key: u.key, body: u.body ?? fs.readFileSync(u.file!), meta: { contentType: u.type, cacheControl: u.cache } }));
    const changed = files.filter((f) => !same(there.get(f.key), f));
    written += changed.length;
    await putMany(changed);
  });
  await up(assets); // the scripts before any page that loads them
  await up(pages);
  log({ step: "assets", files: assets.length, pages: pages.length, written, build: BUILD });
}

// --- 2. the map files ---
const cities: any[] = await query({ KeyConditionExpression: "entityType = :c", ExpressionAttributeValues: { ":c": "CITY" } });
if (STEPS.has("map")) {
  step = "map";
  await put({ key: BASE, body: JSON.stringify(baseFile(cities)), meta: P.JSON_FILE });
  for (let tries = 1; ; tries++) {
    const cur = await head(COUNTS); // first: the counts are read after it
    // Strongly consistent, so a count a publish just wrote isn't read as before it.
    const fresh = await query({ ConsistentRead: true, KeyConditionExpression: "entityType = :c", ExpressionAttributeValues: { ":c": "CITY" } });
    // Pages created since the base was read go in `added`, as a publish would.
    const inBase = new Set(baseFile(cities).places.map((p) => p.id));
    const next = patchCounts({ updatedAt: 0, counts: {}, added: [] }, (id) => inBase.has(id), fresh);
    if (await put({ key: COUNTS, body: JSON.stringify(next), meta: P.JSON_FILE, etag: cur })) break;
    if (tries >= 10) throw new Error("counts: not settled");
  }
  log({ step: "map", places: cities.length });
}
step = "base";
const base = JSON.parse((await get(BASE))!.text) as { places: MapBase[] };

// --- 3. data files for the cities that have none ---
const toRow = (u: any): P.Row => ({ username: u.username, cityId: u.cityId, about: u.about, updatedAt: u.updatedAt });
const REFRESH = process.env.REFRESH === "1";
const DATA_CONCURRENCY = Number(process.env.DATA_CONCURRENCY || (PROD ? 2 : 4));
if (!Number.isInteger(DATA_CONCURRENCY) || DATA_CONCURRENCY < 1) throw new Error(`DATA_CONCURRENCY must be a whole number from 1: ${process.env.DATA_CONCURRENCY}`);
if (STEPS.has("data")) {
  step = "data";
  const out = await dataStep(store, cities, {
    refresh: REFRESH, concurrency: DATA_CONCURRENCY, parseAbout: lib.parseAbout,
    rows: async (cityId) => (await query({ IndexName: "cityId-updatedAt-index", KeyConditionExpression: "cityId = :c", ExpressionAttributeValues: { ":c": cityId } })).map(toRow),
    userRow: async (u) => {
      const r = await db.send(new GetCommand({ TableName: DYNAMODB_TABLE, Key: { entityType: "USER", entityId: u }, ConsistentRead: true }));
      return r.Item ? toRow(r.Item) : null;
    },
  });
  log({ step: "data", ...out, refresh: REFRESH });
}

// --- 4. every city page, from its data file ---
if (STEPS.has("pages")) {
  step = "pages";
  const r = lib.createRenderer(template);
  const { noData, ...out } = await pagesStep(store, cities, {
    cityPath: lib.cityPath,
    cityGeo: lib.cityGeo,
    zoomWith: (counts: CountsFile) => {
      const places = lib.mapPlaces(P.mapList(base, counts));
      return (geo) => lib.placeZoom(geo, places);
    },
    page: (c, members, geo, zoom) => {
      const urlPath = lib.cityPath(c);
      const html = r.renderCityPage({ ...c, hackers: members.length, lat: geo?.lat ?? 0, lon: geo?.lon ?? 0, ...(zoom === undefined ? {} : { zoom }) }, members);
      const rsc = lib.flightOf(html);
      if (rsc === null) throw new Error(`render ${urlPath}: no flight in the HTML`);
      return { html: P.withOwnAddress(html, urlPath), rsc, tree: r.routeTree(urlPath) };
    },
  });
  if (noData.length) throw new Error(`no data file for ${noData.length} cities with members (run the "data" step): ${noData.slice(0, 5).join(", ")}`);
  log({ step: "pages", ...out });
}

// --- 5. a redirect file at each old id ---
if (STEPS.has("redirects")) {
  step = "redirects";
  const rows: { entityId: string; to: string }[] = await query({ KeyConditionExpression: "entityType = :r", ExpressionAttributeValues: { ":r": "REDIRECT" } });
  const live = new Map(cities.map((c) => [c.id as string, c]));
  const files: (PutFile & { from: string })[] = [];
  let onLivePage = 0, noTarget = 0;
  for (const row of rows) {
    if (live.has(row.entityId)) { onLivePage++; continue; } // its page is there: it wins
    const target = live.get(row.to);
    if (!target) { noTarget++; continue; }
    files.push({ from: row.entityId, key: P.redirectKey(row.entityId), body: P.stubHtml(lib.cityPath(target)), meta: P.HTML });
  }
  // An old id with an apostrophe or a bracket ("it-Reggio-nell'Emilia",
  // "fr-Lille)"): HN ends a link there, so bios link to the part before it.
  // That part too, when it is no other id and no two old ids share it.
  const ids = new Set(rows.map((row) => row.entityId));
  const cuts = new Map<string, (typeof files)[number] | null>();
  for (const f of [...files]) {
    const cut = f.from.split(/['()]/)[0]!;
    if (cut === f.from || !cut || live.has(cut) || ids.has(cut)) continue;
    const had = cuts.get(cut);
    cuts.set(cut, had === undefined ? { ...f, from: cut, key: P.redirectKey(cut) } : had && had.body === f.body ? had : null);
  }
  for (const f of cuts.values()) if (f) files.push(f);
  // A merged page's navigation files go with it: an old id answers with the redirect only.
  const others = files.flatMap((f) => { const k = P.pageKeys(f.from); return [k.rsc, k.tree]; });
  const there = await listFor(store, [...files.map((f) => f.key), ...others]);
  const changed = files.filter((f) => !same(there.get(f.key), f)).map(({ from, ...f }) => f);
  // Unconditional: only the sweep's redirect writes these, with the same content.
  const ok = await putMany(changed);
  if (ok.includes(false)) throw new Error("redirects: a write was refused");
  const gone = others.filter((k) => there.has(k));
  await pool(gone, 4, (k) => del(k));
  log({ step: "redirects", rows: rows.length, files: files.length, cutShort: [...cuts.values()].filter(Boolean).length, written: changed.length, onLivePage, noTarget, removed: gone.length });
}

if (STEPS.has("purge")) {
  step = "purge";
  const { PURGE_API, PURGE_TOKEN, SITE_HOST } = process.env;
  if (!PURGE_API?.startsWith("https://api.cloudflare.com/")) log({ step: "purge", skipped: "no Cloudflare in front (local)" });
  else {
    if (!PURGE_TOKEN || !SITE_HOST) throw new Error("purge: set PURGE_TOKEN and SITE_HOST");
    if (TEST && SITE_HOST !== "meethn-test.0m.studio") throw new Error("TARGET=test: SITE_HOST must be the test site");
    if (PROD && SITE_HOST !== "meet.hn") throw new Error("TARGET=prod: SITE_HOST must be meet.hn");
    const r = await fetch(PURGE_API, { method: "POST", headers: { authorization: `Bearer ${PURGE_TOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ hosts: [SITE_HOST] }) });
    if (!r.ok) throw new Error(`purge ${SITE_HOST}: ${r.status} ${(await r.text()).slice(0, 200)}`);
    log({ step: "purge", host: SITE_HOST });
  }
}
