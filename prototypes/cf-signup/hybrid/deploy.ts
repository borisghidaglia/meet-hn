// The hybrid's deploy, LOCAL ONLY: the build's files onto "R2" (the edge
// Worker's /__s3, src/edge.ts), in the order a real deploy needs:
//   1. the build's JS, CSS and public files (new names; the old ones stay, for
//      pages still cached or open in a tab);
//   2. every page as the build prerendered it: the pages a sign-up never
//      changes, and each city page's six files (hybrid/app/_hybrid/redo.ts
//      pageFiles), so every page points at this build's scripts; an empty
//      page gets the pointer to the map that a sign-up writes when one empties;
//   3. the map files, from the table.
// A sign-up during a real deploy: its page may be overwritten by the build's
// older copy; a redo of the pages changed since the build started closes that
// (not built here).
//   DYNAMODB_ENDPOINT=http://localhost:<port> DYNAMODB_TABLE=<name>-local EDGE=http://localhost:8796 node --experimental-strip-types hybrid/deploy.ts
// The test (hybrid/TEST.md): TARGET=test, the test table copy with the test
// user's key, EDGE the test's writer Worker; robots.txt disallows all.
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { baseFile, BASE, COUNTS, countsFile } from "./app/_hybrid/mapFiles.ts";

const APP = ".hybrid-app";
const SERVER = `${APP}/.next/server/app`;
const EDGE = process.env.EDGE ?? "http://localhost:8796";
const TOKEN = process.env.SHIM_TOKEN ?? "local-dev-only";
const SEGMENTS = ["/_tree", "/_full", "/_index", "/!KG5vdC1yb290KQ/city/$d$id/$oc$name/__PAGE__"]; // as redo.ts
const { DYNAMODB_ENDPOINT = "", DYNAMODB_TABLE = "" } = process.env;
const TEST = process.env.TARGET === "test";
if (TEST) {
  if (DYNAMODB_TABLE !== "CityUserTable-hybrid-test" || DYNAMODB_ENDPOINT || !process.env.AWS_ACCESS_KEY_ID) throw new Error("TARGET=test: the test table copy only, with the test user's key");
  if (EDGE !== "https://meethn-test-writer.<subdomain>.workers.dev" || TOKEN.length < 32) throw new Error("TARGET=test: EDGE must be the test's writer, with its token");
} else {
  if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(DYNAMODB_ENDPOINT) || !DYNAMODB_TABLE.endsWith("-local") || /prod|analysis/i.test(DYNAMODB_TABLE))
    throw new Error("set DYNAMODB_ENDPOINT to a local DynamoDB and DYNAMODB_TABLE to a local copy");
  if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(EDGE)) throw new Error("EDGE must be the local edge Worker");
}

const TYPES: Record<string, string> = {
  ".js": "application/javascript", ".css": "text/css", ".woff2": "font/woff2", ".svg": "image/svg+xml", ".png": "image/png",
  ".jpg": "image/jpeg", ".ico": "image/x-icon", ".json": "application/json", ".txt": "text/plain", ".xml": "application/xml",
  ".html": "text/html; charset=utf-8", ".rsc": "text/x-component", ".map": "application/json",
};
const PAGE_CACHE = "public, max-age=0, must-revalidate";
const IMMUTABLE = "public, max-age=31536000, immutable";

type Up = { key: string; file?: string; body?: string; type: string; cache: string };
const uploads: Up[] = [];
const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const typeOf = (f: string) => TYPES[path.extname(f)] ?? "application/octet-stream";

// 1. Static files.
for (const f of walk(`${APP}/.next/static`)) uploads.push({ key: `_next/static/${path.relative(`${APP}/.next/static`, f)}`, file: f, type: typeOf(f), cache: IMMUTABLE });
for (const f of walk(`${APP}/public`)) uploads.push({ key: path.relative(`${APP}/public`, f), file: f, type: typeOf(f), cache: "public, max-age=3600" });
for (const f of fs.readdirSync(SERVER)) {
  if (!f.endsWith(".body")) continue; // the metadata routes: favicon, robots, sitemap, places.json
  const meta = JSON.parse(fs.readFileSync(`${SERVER}/${f.slice(0, -5)}.meta`, "utf8"));
  uploads.push({ key: f.slice(0, -5), file: `${SERVER}/${f}`, type: meta.headers?.["content-type"] ?? typeOf(f.slice(0, -5)), cache: "public, max-age=3600" });
}
if (TEST) {
  const i = uploads.findIndex((u) => u.key === "robots.txt");
  const robots: Up = { key: "robots.txt", body: "User-agent: *\nDisallow: /\n", type: "text/plain", cache: "public, max-age=3600" };
  if (i >= 0) uploads[i] = robots;
  else uploads.push(robots);
}
const assets = uploads.length;

// 2. Pages.
const pageUploads = (src: string, key: string) => {
  uploads.push({ key: `${key}.html`, file: `${src}.html`, type: TYPES[".html"]!, cache: PAGE_CACHE });
  uploads.push({ key: `${key}.rsc`, file: `${src}.rsc`, type: TYPES[".rsc"]!, cache: PAGE_CACHE });
  for (const f of walk(`${src}.segments`)) uploads.push({ key: `${key}.segments/${path.relative(`${src}.segments`, f)}`, file: f, type: TYPES[".rsc"]!, cache: PAGE_CACHE });
};
for (const p of ["index", "feedback", "delete", "_not-found"]) pageUploads(`${SERVER}/${p}`, p);
const prerendered = new Set<string>();
for (const id of fs.readdirSync(`${SERVER}/city`)) {
  const dir = `${SERVER}/city/${id}`;
  if (!fs.statSync(dir).isDirectory()) continue;
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith(".html")) continue;
    const src = `${dir}/${f.slice(0, -5)}`;
    const meta = JSON.parse(fs.readFileSync(`${src}.meta`, "utf8"));
    if (JSON.stringify(meta.segmentPaths) !== JSON.stringify(SEGMENTS)) throw new Error(`${src}: segments ${JSON.stringify(meta.segmentPaths)}, not redo.ts's`);
    pageUploads(src, `city/${id}/${f.slice(0, -5)}`);
    prerendered.add(id);
  }
}

// 3. The table: empty pages and the map files.
const require = createRequire(path.resolve("../../package.json"));
const { DynamoDBClient } = require("@aws-sdk/client-dynamodb");
const { DynamoDBDocumentClient, QueryCommand } = require("@aws-sdk/lib-dynamodb");
const db = DynamoDBDocumentClient.from(new DynamoDBClient(TEST ? { region: "us-east-1" } : { region: "us-east-1", endpoint: DYNAMODB_ENDPOINT, credentials: { accessKeyId: "local", secretAccessKey: "local" } }));
const cities: any[] = [];
let start: unknown;
do {
  const r = await db.send(new QueryCommand({ TableName: DYNAMODB_TABLE, KeyConditionExpression: "entityType = :c", ExpressionAttributeValues: { ":c": "CITY" }, ExclusiveStartKey: start }));
  cities.push(...r.Items);
  start = r.LastEvaluatedKey;
} while (start);
let empty = 0;
for (const c of cities) {
  if ((c.hackers ?? 0) > 0 || prerendered.has(c.id) || !Number.isFinite(c.lat) || !Number.isFinite(c.lon)) continue;
  const to = `/?at=${c.lat},${c.lon}`;
  const slug = c.name.split(" ").join("-");
  uploads.push({ key: `city/${c.id}${slug ? `/${slug}` : ""}.html`, body: `<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><meta http-equiv="refresh" content="0;url=${to}"><link rel="canonical" href="${to}">`, type: TYPES[".html"]!, cache: PAGE_CACHE });
  empty++;
}
uploads.push({ key: BASE, body: JSON.stringify(baseFile(cities)), type: "application/json", cache: PAGE_CACHE });
uploads.push({ key: COUNTS, body: JSON.stringify(countsFile(cities)), type: "application/json", cache: PAGE_CACHE });

// Upload, assets first.
const t0 = Date.now();
const put = async (u: Up) => {
  const r = await fetch(`${EDGE}/__s3/${encodeURIComponent(u.key)}`, {
    method: "PUT", headers: { authorization: `Bearer ${TOKEN}`, "content-type": u.type, "x-cache-control": u.cache },
    body: u.body ?? fs.readFileSync(u.file!),
  });
  if (!r.ok) throw new Error(`PUT ${u.key}: ${r.status}`);
};
const putRetry = async (u: Up) => {
  for (let tries = 1; ; tries++) {
    try {
      return await put(u);
    } catch (e) {
      if (tries >= 4) throw e;
      await new Promise((r) => setTimeout(r, 500 * tries));
    }
  }
};
const run = async (list: Up[]) => {
  let i = 0;
  await Promise.all(Array.from({ length: 24 }, async () => { while (i < list.length) await putRetry(list[i++]!); }));
};
await run(uploads.slice(0, assets));
await run(uploads.slice(assets));
console.log(JSON.stringify({ files: uploads.length, assets, cityPages: prerendered.size, emptyPages: empty, places: cities.length, seconds: (Date.now() - t0) / 1000 }));
