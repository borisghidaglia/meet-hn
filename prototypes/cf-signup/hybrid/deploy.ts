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
//   5. the site's whole host purged from the CDN (pages are cached there for
//      a year and purged one by one on change: without this a deploy's pages
//      would wait for their next sign-up). PURGE_API (the zone's purge_cache
//      URL), PURGE_TOKEN and SITE_HOST; locally (no Cloudflare) nothing to do.
// The function must be deployed after step 1 (it reads its template) and
// before step 4 (so no older function renders after it).
//   DYNAMODB_ENDPOINT=http://localhost:<port> DYNAMODB_TABLE=<name>-local EDGE=http://localhost:8796 node --experimental-strip-types hybrid/deploy.ts [steps]
// steps: "assets,map,data,pages,purge" (default: all). The test (hybrid/TEST.md):
// TARGET=test, the test table copy with the test user's key, EDGE the test's
// writer Worker; robots.txt disallows all. Production: TARGET=prod, the live
// table, EDGE the production writer (wrangler.writer.prod.toml), SITE_HOST
// meet.hn; the build's own robots.txt.
// REFRESH=1: the "data" step rebuilds every city's data file from the table
// (each on condition it is still the version read), not only missing ones:
// the go-live deploy, so files written before it can't be stale.
// DATA_CONCURRENCY (default 4; prod 2): city queries at once, so the live
// app keeps most of the table's read cap during a deploy.
// The last line logged (also when a run fails) counts the requests sent to the writer, by step and
// method (each is one Worker request; the free plan allows 100,000 a day,
// shared by every Worker of the account).
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { baseFile, BASE, COUNTS, patchCounts, type CountsFile, type MapBase } from "./app/_hybrid/mapFiles.ts";
import * as P from "./app/_hybrid/pages.ts";

const APP = ".hybrid-app";
const SERVER = `${APP}/.next/server/app`;
const EDGE = process.env.EDGE ?? "http://localhost:8796";
const TOKEN = process.env.SHIM_TOKEN ?? "local-dev-only";
const STEPS = new Set((process.argv[2] ?? "assets,map,data,pages,purge").split(","));
const { DYNAMODB_ENDPOINT = "", DYNAMODB_TABLE = "" } = process.env;
const TEST = process.env.TARGET === "test";
const PROD = process.env.TARGET === "prod";
const LIVE_TABLE = "CityUserTable-prod-2024-09-21-1-restored-2024-10-8";
if (PROD) {
  if (DYNAMODB_TABLE !== LIVE_TABLE || DYNAMODB_ENDPOINT || !process.env.AWS_ACCESS_KEY_ID) throw new Error("TARGET=prod: the live table, with its key");
  if (EDGE !== "https://meethn-writer.<subdomain>.workers.dev" || TOKEN.length < 32) throw new Error("TARGET=prod: EDGE must be the production writer, with its token");
} else if (TEST) {
  if (DYNAMODB_TABLE !== "CityUserTable-hybrid-test" || DYNAMODB_ENDPOINT || !process.env.AWS_ACCESS_KEY_ID) throw new Error("TARGET=test: the test table copy only, with the test user's key");
  if (EDGE !== "https://meethn-test-writer.<subdomain>.workers.dev" || TOKEN.length < 32) throw new Error("TARGET=test: EDGE must be the test's writer, with its token");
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
      const m = init.method ?? "GET";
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
async function put(key: string, body: string | Buffer, type: string, cache: string, etag?: string | null) {
  for (let tries = 1; ; tries++) {
    const cond: Record<string, string> = etag === undefined ? {} : etag === null ? { "if-none-match": "*" } : { "if-match": etag };
    const r = await fetch(s3(key), { method: "PUT", headers: { ...auth, ...cond, "content-type": type, "x-cache-control": cache }, body });
    if (r.status === 412) return false;
    if (r.ok) return true;
    if (tries >= 4) throw new Error(`PUT ${key}: ${r.status}`);
    await new Promise((res) => setTimeout(res, 500 * tries)); // a 429 (one write a second per key) or a network error
  }
}
async function del(key: string) {
  const r = await fetch(s3(key), { method: "DELETE", headers: auth });
  if (!r.ok && r.status !== 404) throw new Error(`DELETE ${key}: ${r.status}`);
}
const pool = async <T>(items: T[], n: number, fn: (t: T) => Promise<unknown>) => {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) await fn(items[i++]!); }));
};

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
  const up = (u: Up) => put(u.key, u.body ?? fs.readFileSync(u.file!), u.type, u.cache);
  await pool(assets, 24, up); // the scripts before any page that loads them
  await pool(pages, 24, up);
  log({ step: "assets", files: assets.length, pages: pages.length, build: BUILD });
}

// --- 2. the map files ---
const cities: any[] = await query({ KeyConditionExpression: "entityType = :c", ExpressionAttributeValues: { ":c": "CITY" } });
if (STEPS.has("map")) {
  step = "map";
  await put(BASE, JSON.stringify(baseFile(cities)), "application/json", P.JSON_FILE.cacheControl);
  for (let tries = 1; ; tries++) {
    const cur = await head(COUNTS); // first: the counts are read after it
    // Strongly consistent, so a count a publish just wrote isn't read as before it.
    const fresh = await query({ ConsistentRead: true, KeyConditionExpression: "entityType = :c", ExpressionAttributeValues: { ":c": "CITY" } });
    // Pages created since the base was read go in `added`, as a publish would.
    const inBase = new Set(baseFile(cities).places.map((p) => p.id));
    const next = patchCounts({ updatedAt: 0, counts: {}, added: [] }, (id) => inBase.has(id), fresh);
    if (await put(COUNTS, JSON.stringify(next), "application/json", P.JSON_FILE.cacheControl, cur)) break;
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
  let made = 0, had = 0, refreshed = 0, confirmedRows = 0;
  await pool(cities, DATA_CONCURRENCY, async (c) => {
    // REFRESH reads the file itself: it is what the index is checked against.
    const cur = REFRESH ? await get(P.membersKey(c.id)) : null;
    const etag = REFRESH ? (cur?.etag ?? null) : await head(P.membersKey(c.id));
    if (!REFRESH && (etag || (c.hackers ?? 0) === 0)) return void (etag && had++);
    if (REFRESH && !etag && (c.hackers ?? 0) === 0) return; // an empty city with no file: nothing to refresh
    const rows = (await query({ IndexName: "cityId-updatedAt-index", KeyConditionExpression: "cityId = :c", ExpressionAttributeValues: { ":c": c.id } })).map(toRow);
    // The index lags the table: where it and the file disagree (a sign-up or
    // delete the file has and the index not yet, or the reverse), the user's
    // own row, read strongly, decides, as a publish does (app/_hybrid/publish.ts).
    const confirmed = new Map<string, P.Row | null>();
    if (cur) {
      const names = P.toConfirm(rows, (JSON.parse(cur.text) as P.MembersFile).members);
      for (const u of names) {
        const r = await db.send(new GetCommand({ TableName: DYNAMODB_TABLE, Key: { entityType: "USER", entityId: u }, ConsistentRead: true }));
        confirmed.set(u, r.Item ? toRow(r.Item) : null);
      }
      confirmedRows += names.length;
    }
    const file: P.MembersFile = { v: 1, cityId: c.id, builtAt: Date.now(), rev: crypto.randomUUID(), members: P.rebuilt(c.id, rows, confirmed, lib.parseAbout) };
    // Missing: only if still missing. REFRESH: only if still the version read.
    if (await put(P.membersKey(c.id), JSON.stringify(file), "application/json", P.JSON_FILE.cacheControl, etag ?? null)) etag ? refreshed++ : made++;
    else had++; // a publish wrote it meanwhile: its version is newer
  });
  log({ step: "data", made, refreshed, had, refresh: REFRESH, confirmedRows });
}

// --- 4. every city page, from its data file ---
if (STEPS.has("pages")) {
  step = "pages";
  const r = lib.createRenderer(template);
  let rendered = 0, stubs = 0, redone = 0;
  const noData: string[] = [];
  await pool(cities, 16, async (c) => {
    const urlPath = lib.cityPath(c);
    const keys = P.pageKeys(urlPath);
    const geo = lib.cityGeo(c);
    for (let tries = 1; tries <= 6; tries++) {
      if (tries > 1) await new Promise((res) => setTimeout(res, 300 * tries + Math.random() * 300));
      const [eHtml, eRsc, eTree] = await Promise.all([head(keys.html), head(keys.rsc), head(keys.tree)]);
      const file = await get(P.membersKey(c.id));
      // A city with members and no data file: never a stub over its page (the "data" step makes the file).
      if (!file && (c.hackers ?? 0) > 0) return void noData.push(c.id);
      const members = file ? (JSON.parse(file.text) as P.MembersFile).members : [];
      // After the page's versions, as a publish reads them: a neighbour's
      // publish that changed this page's zoom since is either seen here or
      // refuses the writes below.
      const settled = async () => !file || (await head(P.membersKey(c.id))) === file.etag;
      if (!members.length) {
        // As publish.ts: the stub first, on its version; then the other two
        // files; if the stub was replaced meanwhile, start again.
        if (!(await put(keys.html, P.stubHtml(P.mapAt(geo)), P.HTML.contentType, P.HTML.cacheControl, eHtml))) { redone++; continue; }
        const stub = await head(keys.html);
        await Promise.all([eRsc ? del(keys.rsc) : null, eTree ? del(keys.tree) : null]);
        if ((await head(keys.html)) !== stub || !(await settled())) { redone++; continue; }
        return void stubs++;
      }
      const counts = JSON.parse((await get(COUNTS))?.text ?? '{"counts":{},"added":[]}') as CountsFile;
      const zoom = geo ? lib.placeZoom(geo, lib.mapPlaces(P.mapList(base, counts))) : undefined;
      const html = r.renderCityPage({ ...c, hackers: members.length, lat: geo?.lat ?? 0, lon: geo?.lon ?? 0, ...(zoom === undefined ? {} : { zoom }) }, members);
      const rsc = lib.flightOf(html);
      if (rsc === null) throw new Error(`render ${urlPath}: no flight in the HTML`);
      const ok = await Promise.all([
        put(keys.rsc, rsc, P.RSC.contentType, P.RSC.cacheControl, eRsc),
        put(keys.tree, r.routeTree(urlPath), P.RSC.contentType, P.RSC.cacheControl, eTree),
        put(keys.html, html, P.HTML.contentType, P.HTML.cacheControl, eHtml),
      ]);
      if (ok.includes(false) || !(await settled())) { redone++; continue; } // a publish got there first: redo from its data
      return void rendered++;
    }
    throw new Error(`${urlPath}: not settled`);
  });
  if (noData.length) throw new Error(`no data file for ${noData.length} cities with members (run the "data" step): ${noData.slice(0, 5).join(", ")}`);
  log({ step: "pages", rendered, stubs, redone });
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
