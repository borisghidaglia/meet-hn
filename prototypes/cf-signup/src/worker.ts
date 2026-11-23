// Local-only prototype of the all-Cloudflare sign-up Worker (never deployed).
//
// POST /api/signup {username, cityId}: checks the HN profile, then starts a
// Workflow instance that publishes the sign-up step by step, retrying each
// failed step (src/workflow.ts). No cron.
//
// POST /api/signup-direct is the earlier one-request version, kept to compare
// CPU. It does a whole sign-up:
//   1. read the user's HN "about" section (fetch; mocked locally) and check
//      its meet.hn link names the city,
//   2. find the pages that show this city, from the map file: the city, plus
//      each page whose "nearby" section lists it (within 25 km, or the same
//      region),
//   3. in ONE D1 transaction: save the user, update the city's count, and mark
//      those pages and the map file "to redo",
//   4. re-render the pages, write them, the city's JSON and the map file to R2,
//   5. purge their URLs from the cache (fetch; mocked locally),
//   6. clear the marks: only now is the sign-up fully published.
// If anything after step 3 fails, the marks stay. repair() re-renders every
// page still marked, from D1, the source of truth; only the next direct
// sign-up runs it (the cron job was removed: the Workflow replaces both).
// Every outgoing call is counted, so the measurement script can report them.
// Not covered: creating a new page (the OSM lookup), moving between cities,
// and R2's limit of 1 write/s to map.json (in production, one writer).

import { decodeEntities, linkedCityId, parseSocials, parseTags, type Social } from "./about.ts";
import { nearby, type GeoPlace } from "./nearby.ts";
import { cityPath, renderReact, renderTemplate, type MapCity, type PageUser } from "./render.ts";
import type { SignUpParams } from "./workflow.ts";

export { SignUpWorkflow } from "./workflow.ts";

interface Env {
  DB: D1Database;
  PAGES: R2Bucket;
  SIGNUP: Workflow<SignUpParams>;
  HN_API: string; // https://hacker-news.firebaseio.com in production
  PURGE_API: string; // https://api.cloudflare.com/client/v4/zones/<zone>/purge_cache in production
}

type Options = {
  render?: "template" | "react";
  reparse?: boolean; // parse every shown user's about again (as the Next page does) instead of reading stored socials
  dryWrites?: boolean; // measurement only: encode each file as a put would, but skip the local R2 simulator
  failAfterWrites?: number; // test only: the R2 write after this many fails
  repairAfterMs?: number; // marks older than this are repaired by the next sign-up (default 30 s)
};
type SignUp = Options & { username: string; cityId: string; maxPages?: number };

type MapFile = { updatedAt: number; cities: MapCity[] };
type Mark = { city_id: string; marked_at: number };
const MAP = "__map__"; // the mark for map.json

const PAGE_META = { contentType: "text/html; charset=utf-8", cacheControl: "public, max-age=0, must-revalidate" };
const JSON_META = { contentType: "application/json", cacheControl: "public, max-age=0, must-revalidate" };
const REPAIR_AFTER_MS = 30_000;

// Counts every call leaving the Worker: fetch (external) and D1/R2 (bindings).
class Ctx {
  calls = { fetch: 0, d1: 0, r2: 0 };
  rows = { read: 0, written: 0 };
  writes = 0;
  constructor(readonly env: Env, readonly o: Options) {}
  async batch(statements: D1PreparedStatement[]) {
    this.calls.d1++;
    return (await this.env.DB.batch(statements)).map((r) => this.count(r));
  }
  async all<T>(statement: D1PreparedStatement) {
    this.calls.d1++;
    return this.count(await statement.all<T>());
  }
  private count<T>(r: D1Result<T>) {
    this.rows.read += r.meta.rows_read ?? 0;
    this.rows.written += r.meta.rows_written ?? 0;
    return r;
  }
  private issued: Promise<unknown>[] = [];
  put(key: string, body: string, httpMetadata: R2HTTPMetadata): Promise<unknown> {
    this.calls.r2++;
    // The simulated failure lands once the earlier writes are done, so the
    // files really are half written (a bare reject would cancel them).
    if (this.o.failAfterWrites !== undefined && this.writes++ >= this.o.failAfterWrites)
      return Promise.allSettled(this.issued).then(() => Promise.reject(new Error(`simulated R2 failure on ${key}`)));
    const p = this.o.dryWrites ? Promise.resolve(new TextEncoder().encode(body)) : this.env.PAGES.put(key, body, { httpMetadata });
    this.issued.push(p);
    return p;
  }
  async get(key: string) {
    this.calls.r2++;
    return this.env.PAGES.get(key);
  }
  async fetch(url: string, init?: RequestInit) {
    this.calls.fetch++;
    return fetch(url, init);
  }
  summary() {
    const { fetch, d1, r2 } = this.calls;
    return { ...this.calls, external: fetch, bindings: d1 + r2, total: fetch + d1 + r2 };
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    try {
      if (request.method === "POST" && url.pathname === "/api/signup") return await startSignUp((await request.json()) as Omit<SignUpParams, "about">, env);
      if (request.method === "POST" && url.pathname === "/api/signup-direct") return await signUp((await request.json()) as SignUp, env);
      if (request.method === "GET" && url.pathname === "/__status") return Response.json(await (await env.SIGNUP.get(url.searchParams.get("id")!)).status());
      if (request.method === "POST" && url.pathname === "/__fault") return await armFault((await request.json()) as { name: string; times: number; after?: number }, env);
      if (request.method === "POST" && url.pathname === "/__check") return await check((await request.json()) as { cityId: string; username: string; since: number }, env);
    } catch (e) {
      return Response.json({ ok: false, error: String(e) }, { status: 500 });
    }
    return new Response("Not found", { status: 404 });
  },
};

// The request part of a sign-up: check the HN profile (so the user hears at
// once if it doesn't match), then hand the rest to a Workflow instance.
async function startSignUp(o: Omit<SignUpParams, "about">, env: Env): Promise<Response> {
  const hn = (await (await fetch(`${env.HN_API}/v0/user/${encodeURIComponent(o.username)}.json`)).json()) as { about?: string } | null;
  if (!hn?.about) return Response.json({ ok: false, message: "No about section for this HN user." }, { status: 400 });
  if (linkedCityId(decodeEntities(hn.about)) !== o.cityId) return Response.json({ ok: false, message: "City in HN profile does not match." }, { status: 400 });
  const page = await env.DB.prepare("SELECT id FROM cities WHERE id = ?").bind(o.cityId).first();
  if (!page) return Response.json({ ok: false, message: "No such page (new pages not covered)." }, { status: 404 });
  const instance = await env.SIGNUP.create({ params: { ...o, about: hn.about } });
  return Response.json({ ok: true, instanceId: instance.id });
}

// Test only: make the next `times` runs of a step fail (see takeFault).
async function armFault(f: { name: string; times: number; after?: number }, env: Env) {
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS test_faults (name TEXT PRIMARY KEY, remaining INTEGER NOT NULL, after INTEGER NOT NULL DEFAULT 0)"),
    env.DB.prepare("INSERT INTO test_faults (name, remaining, after) VALUES (?1, ?2, ?3) ON CONFLICT(name) DO UPDATE SET remaining = ?2, after = ?3").bind(f.name, f.times, f.after ?? 0),
  ]);
  return Response.json({ ok: true });
}

async function signUp(o: SignUp, env: Env): Promise<Response> {
  const c = new Ctx(env, o);

  // 1. HN check.
  const hn = (await (await c.fetch(`${env.HN_API}/v0/user/${encodeURIComponent(o.username)}.json`)).json()) as { about?: string } | null;
  if (!hn?.about) return Response.json({ ok: false, message: "No about section for this HN user." }, { status: 400 });
  const about = decodeEntities(hn.about);
  if (linkedCityId(about) !== o.cityId) return Response.json({ ok: false, message: "City in HN profile does not match." }, { status: 400 });

  // The user, the page, and any marks left by an earlier failed sign-up.
  const now = Date.now();
  const [existing, cityRow, stale] = await c.batch([
    env.DB.prepare("SELECT city_id FROM users WHERE username = ?").bind(o.username),
    env.DB.prepare("SELECT id FROM cities WHERE id = ?").bind(o.cityId),
    env.DB.prepare("SELECT city_id, marked_at FROM dirty_pages WHERE marked_at < ? ORDER BY marked_at LIMIT 100").bind(now - (o.repairAfterMs ?? REPAIR_AFTER_MS)),
  ]);
  if (!cityRow.results.length) return Response.json({ ok: false, message: "No such page (new pages not covered)." }, { status: 404 });
  let repaired: ReturnType<Ctx["summary"]> | null = null;
  if (stale.results.length) {
    const r = new Ctx(env, {});
    await repair(r, stale.results as Mark[]);
    repaired = { ...r.summary(), marks: stale.results.length } as any;
  }

  // 2. Which pages show this city (from the map file: no full table read).
  const map = (await (await c.get("map.json"))!.json()) as MapFile;
  const city = map.cities.find((x) => x.id === o.cityId)!;
  const selfNearby = nearby(city, map.cities as GeoPlace[]);
  let affected: MapCity[] = [city, ...selfNearby.near.map((n) => n.place as MapCity), ...(selfNearby.region as MapCity[])];
  if (o.maxPages) affected = affected.slice(0, o.maxPages);
  const ids = JSON.stringify([...affected.map((x) => x.id), MAP]);

  // 3. Save and mark, in one transaction: either both happen or neither.
  const isNew = existing.results.length === 0;
  const socials = parseSocials(about);
  const tags = parseTags(about);
  const [, counted] = await c.batch([
    env.DB.prepare(
      "INSERT INTO users (username, city_id, about, socials, tags, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6) " +
        "ON CONFLICT(username) DO UPDATE SET about = ?3, socials = ?4, tags = ?5, updated_at = ?6",
    ).bind(o.username, o.cityId, hn.about, JSON.stringify(socials), JSON.stringify(tags), now),
    env.DB.prepare("UPDATE cities SET hackers = hackers + ?2 WHERE id = ?1 RETURNING hackers").bind(o.cityId, isNew ? 1 : 0),
    env.DB.prepare(
      "INSERT INTO dirty_pages (city_id, marked_at) SELECT value, ?2 FROM json_each(?1) WHERE true " +
        "ON CONFLICT(city_id) DO UPDATE SET marked_at = excluded.marked_at",
    ).bind(ids, now),
  ]);
  city.hackers = (counted.results[0] as { hackers: number }).hackers;
  map.updatedAt = now;

  // 4–5. Render, write, purge.
  const out = await publish(c, affected, map, true);

  // 6. Published: clear this sign-up's marks (not newer ones from a later sign-up).
  await c.batch([env.DB.prepare("DELETE FROM dirty_pages WHERE city_id IN (SELECT value FROM json_each(?1)) AND marked_at <= ?2").bind(ids, now)]);

  return Response.json({ ok: true, pages: affected.length, ...out, calls: c.summary(), d1Rows: c.rows, repaired });
}

// Re-render everything still marked, from D1. Safe to run any number of
// times: each run writes the current state.
async function repair(c: Ctx, marks: Mark[]) {
  const env = c.env;
  let map: MapFile;
  if (marks.some((m) => m.city_id === MAP)) {
    // The map file itself may be stale: rebuild it from D1 (one full read; rare).
    const { results } = await c.all<any>(env.DB.prepare("SELECT * FROM cities"));
    map = { updatedAt: Date.now(), cities: results.flatMap(rowToMapCity) };
  } else map = (await (await c.get("map.json"))!.json()) as MapFile;
  const byId = new Map(map.cities.map((x) => [x.id, x]));
  const pages = marks.map((m) => byId.get(m.city_id)).filter((x): x is MapCity => !!x);
  await publish(c, pages, map, marks.some((m) => m.city_id === MAP));
  await c.batch(
    marks.map((m) => env.DB.prepare("DELETE FROM dirty_pages WHERE city_id = ? AND marked_at <= ?").bind(m.city_id, m.marked_at)),
  );
}

// Render pages (and the first page's JSON), write them and the map file, purge.
async function publish(c: Ctx, pages: MapCity[], map: MapFile, withMap: boolean) {
  const env = c.env;
  const { results } = await c.all<{ username: string; city_id: string; about: string; socials: string; tags: string }>(
    env.DB.prepare("SELECT username, city_id, about, socials, tags FROM users WHERE city_id IN (SELECT value FROM json_each(?)) ORDER BY updated_at").bind(
      JSON.stringify(pages.map((p) => p.id)),
    ),
  );
  const usersByCity = new Map<string, PageUser[]>();
  for (const r of results) {
    const text = c.o.reparse ? decodeEntities(r.about) : "";
    const u: PageUser = c.o.reparse
      ? { username: r.username, socials: parseSocials(text), tags: parseTags(text) }
      : { username: r.username, socials: JSON.parse(r.socials) as Social[], tags: JSON.parse(r.tags) as string[] };
    (usersByCity.get(r.city_id) ?? usersByCity.set(r.city_id, []).get(r.city_id)!).push(u);
  }

  const render = c.o.render === "react" ? renderReact : renderTemplate;
  const writes: Promise<unknown>[] = [];
  const purge: string[] = [];
  let bytes = 0;
  for (const page of pages) {
    const html = render(page, usersByCity.get(page.id) ?? [], nearby(page, map.cities as GeoPlace[]));
    bytes += html.length;
    const path = cityPath(page);
    writes.push(c.put(path.slice(1), html, PAGE_META));
    purge.push(`https://meet.hn${path}`);
  }
  if (pages.length) {
    const first = pages[0];
    writes.push(c.put(`city/${first.id}.json`, JSON.stringify({ id: first.id, hackers: first.hackers, users: usersByCity.get(first.id) ?? [] }), JSON_META));
    purge.push(`https://meet.hn/city/${encodeURIComponent(first.id)}.json`);
  }
  let mapBytes = 0;
  if (withMap) {
    const mapJson = JSON.stringify(map);
    mapBytes = mapJson.length;
    writes.push(c.put("map.json", mapJson, JSON_META));
    purge.push("https://meet.hn/map.json");
  }
  await Promise.all(writes);

  // Purge, 100 URLs per call (Cloudflare's limit per request).
  for (let i = 0; i < purge.length; i += 100)
    await c.fetch(env.PURGE_API, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ files: purge.slice(i, i + 100) }) });
  return { users: results.length, htmlBytes: bytes, mapBytes, purged: purge.length };
}

function rowToMapCity(r: any): MapCity[] {
  if (r.lat === null || r.lon === null) return [];
  return [
    {
      id: r.id, name: r.name, country: r.country ?? undefined, countryCode: r.country_code ?? undefined, hackers: r.hackers, lat: r.lat, lon: r.lon,
      ...(r.bbox ? { bbox: JSON.parse(r.bbox) } : {}), ...(r.place_type ? { placeType: r.place_type } : {}),
      ...(r.community_links ? { communityLinks: JSON.parse(r.community_links) } : {}),
    },
  ];
}

// Test only: for a sign-up, which of its files were written since `since`, and what is still marked.
async function check(q: { cityId: string; username: string; since: number }, env: Env) {
  const map = (await (await env.PAGES.get("map.json"))!.json()) as MapFile;
  const city = map.cities.find((x) => x.id === q.cityId)!;
  const nb = nearby(city, map.cities as GeoPlace[]);
  const pages = [city, ...nb.near.map((n) => n.place as MapCity), ...(nb.region as MapCity[])];
  const files = await Promise.all(
    pages.map(async (p) => {
      const obj = await env.PAGES.head(cityPath(p).slice(1));
      return { id: p.id, written: !!obj && obj.uploaded.getTime() >= q.since };
    }),
  );
  const own = await (await env.PAGES.get(cityPath(city).slice(1)))?.text();
  const { results: marks } = await env.DB.prepare("SELECT city_id, marked_at FROM dirty_pages").all<Mark>();
  const dbCount = (await env.DB.prepare("SELECT hackers FROM cities WHERE id = ?").bind(q.cityId).first<{ hackers: number }>())!.hackers;
  return Response.json({
    pages: pages.length,
    pagesWrittenSince: files.filter((f) => f.written).length,
    pagesNotWritten: files.filter((f) => !f.written).length,
    cityPageShowsUser: !!own?.includes(`>${q.username}<`),
    mapCount: city.hackers,
    dbCount,
    marks: marks.length,
  });
}
