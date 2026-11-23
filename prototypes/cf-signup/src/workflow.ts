// The sign-up as a Cloudflare Workflow (local only, never deployed).
//
// The request handler checks the HN profile and starts one instance; the
// instance then runs these steps, each retried on its own if it throws:
//   save      D1: save the user, recount the city; list the pages to redo
//   map       R2: patch the city's count in map.json (conditional write)
//   render-N  D1 + R2: render up to `chunk` pages and write them
//   purge     purge every written URL from the cache
// A finished step is never run again: its result is stored by the engine and
// replayed. So a failure in render-3 retries render-3 only. No cron, no marks:
// the instance itself is the record of what is left to do.
// Every step is idempotent: it writes the current state from D1, so running
// it twice gives the same files.
// `map` runs before the renders so they read the new count from map.json
// instead of being handed state.

import { NonRetryableError } from "cloudflare:workflows";
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";

import { decodeEntities, parseSocials, parseTags, type Social } from "./about.ts";
import { nearby, type GeoPlace } from "./nearby.ts";
import { cityPath, renderTemplate, type MapCity, type PageUser } from "./render.ts";

export interface WfEnv {
  DB: D1Database;
  PAGES: R2Bucket;
  PURGE_API: string;
}

export type SignUpParams = {
  username: string;
  cityId: string;
  about: string; // raw HN about, fetched and checked by the request handler
  chunk?: number; // pages per render step (default 10)
  maxPages?: number; // measurement only: cap the pages (the ~25-page case)
  retryDelayMs?: number; // default 10 s, as in production; the demo uses 1 s
  gapMs?: number; // measurement only: sleep between steps so each one's CPU shows apart in the profile
};

type MapFile = { updatedAt: number; cities: MapCity[] };
const PAGE_META = { contentType: "text/html; charset=utf-8", cacheControl: "public, max-age=0, must-revalidate" };
const JSON_META = { contentType: "application/json", cacheControl: "public, max-age=0, must-revalidate" };

export class SignUpWorkflow extends WorkflowEntrypoint<WfEnv, SignUpParams> {
  async run(event: WorkflowEvent<SignUpParams>, step: WorkflowStep) {
    const p = event.payload;
    const env = this.env;
    const config = {
      retries: { limit: 5, delay: p.retryDelayMs ?? 10_000, backoff: "exponential" as const },
      timeout: "1 minute",
    };
    const gap = async (after: string) => {
      if (p.gapMs) await step.sleep(`gap-after-${after}`, p.gapMs);
    };

    await gap("start"); // measurement: keeps the request's own CPU apart from save's
    const saved = await step.do("save", config, async (ctx) => (log("save", ctx), save(env, p)));
    await gap("save");
    await step.do("map", config, async (ctx) => (log("map", ctx), updateMap(env, p.cityId, saved.hackers)));
    await gap("map");
    const size = p.chunk ?? 10;
    let written = 0;
    for (let i = 0; i * size < saved.pages.length; i++) {
      const ids = saved.pages.slice(i * size, (i + 1) * size);
      const r = await step.do(`render-${i}`, config, async (ctx) => (log(`render-${i}`, ctx), renderChunk(env, ids, p.cityId, i === 0)));
      written += r.written;
      await gap(`render-${i}`);
    }
    const purged = await step.do("purge", config, async (ctx) => (log("purge", ctx), purge(env, saved.urls)));
    return { pages: saved.pages.length, written, purged, steps: 3 + Math.ceil(saved.pages.length / size) };
  }
}

const log = (name: string, ctx: { attempt: number }) => console.log(`[wf] step ${name} attempt ${ctx.attempt}`);

// --- steps ---

async function save(env: WfEnv, p: SignUpParams) {
  const about = decodeEntities(p.about);
  const now = Date.now();
  // Recounting from users (instead of +1) keeps a retried save from counting twice.
  const [, counted] = await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO users (username, city_id, about, socials, tags, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6) " +
        "ON CONFLICT(username) DO UPDATE SET city_id = ?2, about = ?3, socials = ?4, tags = ?5, updated_at = ?6",
    ).bind(p.username, p.cityId, p.about, JSON.stringify(parseSocials(about)), JSON.stringify(parseTags(about)), now),
    env.DB.prepare("UPDATE cities SET hackers = (SELECT count(*) FROM users WHERE city_id = ?1) WHERE id = ?1 RETURNING hackers").bind(p.cityId),
  ]);
  const hackers = (counted.results[0] as { hackers: number } | undefined)?.hackers;
  if (hackers === undefined) throw new NonRetryableError(`no page ${p.cityId}`);

  // Which pages show this city: itself plus every page whose nearby section lists it.
  const map = await readMap(env);
  const city = map.cities.find((x) => x.id === p.cityId)!;
  const nb = nearby(city, map.cities as GeoPlace[]);
  let pages = [city, ...nb.near.map((n) => n.place as MapCity), ...(nb.region as MapCity[])];
  if (p.maxPages) pages = pages.slice(0, p.maxPages);
  const urls = [...pages.map((x) => `https://meet.hn${cityPath(x)}`), `https://meet.hn/city/${encodeURIComponent(city.id)}.json`, "https://meet.hn/map.json"];
  return { hackers, pages: pages.map((x) => x.id), urls };
}

// Patch one city's count. The write only lands if map.json is unchanged since
// it was read (R2 etag condition); if another sign-up wrote it meanwhile, the
// step throws and its retry reads the new file. So two sign-ups never undo
// each other's counts.
async function updateMap(env: WfEnv, cityId: string, hackers: number) {
  const obj = (await env.PAGES.get("map.json"))!;
  const map = (await obj.json()) as MapFile;
  const city = map.cities.find((x) => x.id === cityId);
  if (!city) throw new NonRetryableError(`${cityId} not in map.json`);
  if (city.hackers === hackers) return { changed: false };
  city.hackers = hackers;
  map.updatedAt = Date.now();
  const put = await env.PAGES.put("map.json", JSON.stringify(map), { httpMetadata: JSON_META, onlyIf: { etagMatches: obj.etag } });
  if (put === null) throw new Error("map.json changed since it was read; retrying");
  return { changed: true };
}

async function renderChunk(env: WfEnv, ids: string[], cityId: string, withCityJson: boolean) {
  const map = await readMap(env);
  const byId = new Map(map.cities.map((x) => [x.id, x]));
  const pages = ids.map((id) => byId.get(id)).filter((x): x is MapCity => !!x);
  const { results } = await env.DB.prepare(
    "SELECT username, city_id, socials, tags FROM users WHERE city_id IN (SELECT value FROM json_each(?)) ORDER BY updated_at",
  )
    .bind(JSON.stringify(ids))
    .all<{ username: string; city_id: string; socials: string; tags: string }>();
  const usersByCity = new Map<string, PageUser[]>();
  for (const r of results) {
    const u: PageUser = { username: r.username, socials: JSON.parse(r.socials) as Social[], tags: JSON.parse(r.tags) as string[] };
    (usersByCity.get(r.city_id) ?? usersByCity.set(r.city_id, []).get(r.city_id)!).push(u);
  }

  const files: [string, string, R2HTTPMetadata][] = pages.map((page) => [
    cityPath(page).slice(1),
    renderTemplate(page, usersByCity.get(page.id) ?? [], nearby(page, map.cities as GeoPlace[])),
    PAGE_META,
  ]);
  if (withCityJson) {
    const city = byId.get(cityId)!;
    files.push([`city/${cityId}.json`, JSON.stringify({ id: cityId, hackers: city.hackers, users: usersByCity.get(cityId) ?? [] }), JSON_META]);
  }

  // Test only: an armed fault makes this step fail after some of its writes
  // have landed, so the files really are half written when it retries.
  const fault = await takeFault(env, "render");
  let written = 0;
  for (const [i, [key, body, meta]] of files.entries()) {
    if (fault !== null && i === fault) throw new Error(`simulated R2 failure after ${i} of ${files.length} writes`);
    await env.PAGES.put(key, body, { httpMetadata: meta });
    written++;
  }
  return { written, bytes: files.reduce((s, f) => s + f[1].length, 0) };
}

async function purge(env: WfEnv, urls: string[]) {
  const fault = await takeFault(env, "purge");
  if (fault !== null) throw new Error("simulated purge API failure");
  for (let i = 0; i < urls.length; i += 100) {
    const res = await fetch(env.PURGE_API, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ files: urls.slice(i, i + 100) }) });
    if (!res.ok) throw new Error(`purge failed: ${res.status}`);
  }
  return urls.length;
}

async function readMap(env: WfEnv) {
  return (await (await env.PAGES.get("map.json"))!.json()) as MapFile;
}

// Test only. A fault is armed with POST /__fault {name, times, after}: the
// next `times` runs of that step fail (render: after `after` writes).
async function takeFault(env: WfEnv, name: string): Promise<number | null> {
  const row = await env.DB.prepare("UPDATE test_faults SET remaining = remaining - 1 WHERE name = ? AND remaining > 0 RETURNING after")
    .bind(name)
    .first<{ after: number }>()
    .catch(() => null);
  return row ? row.after : null;
}
