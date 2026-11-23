// The sign-up as the live site does it since 27e800f (app/_actions/addUser.tsx,
// app/_db/signUpPlan.ts, app/_db/Membership.ts), on Cloudflare. Local only.
//
// POST /api/signup-live {username, pickId, directory: "file" | "d1"}:
//   1. HN profile (fetch; mocked locally): its meet.hn link must land on the
//      page the pick resolves to (landsOn, as live);
//   2. the directory (every page and redirect, what the live sign-up reads
//      through getDirectory): one R2 file, or all D1 rows (`directory`);
//   3. planSignUp, as live: a page or redirected id joins at once; otherwise
//      an OSM lookup, and for an address a reverse lookup to its city (both
//      fetches, mocked), then the live resolver (app/_lib/resolvePlace.ts):
//      a Wikidata match writes a redirect, anything else is a new page, with
//      suspected duplicates logged;
//   4. ONE D1 transaction: redirect rows, the new page, suspects, the user
//      (added or moved), both counts, and the marks for the files to redo;
//   5. files: the joined page, the page left (on a move), the page's JSON,
//      the map file; the directory file too when a page or redirect was added;
//   6. purge those URLs; add the redirect to the Bulk Redirects list; the
//      Telegram messages (all fetches, mocked); clear the marks.
// The resolver, URL and zoom code are the live modules themselves, imported
// unchanged.

import { cityPath } from "../../../app/_lib/cityPath.ts";
import { cityGeo } from "../../../app/_lib/geo.ts";
import { placeZoom } from "../../../app/_lib/mapView.ts";
import { OSM_KEY, toPlace, type Place } from "../../../app/_lib/nominatim.ts";
import { isContinent, isPagePlace } from "../../../app/_lib/placeLevel.ts";
import { landsOn, redirectWrites, resolvePlace, type Directory } from "../../../app/_lib/resolvePlace.ts";

import { decodeEntities, linkedCityId, parseSocials, parseTags, type Social } from "./about.ts";
import { Ctx, type Options } from "./ctx.ts";
import { cityToRow, INSERT_PAGE, toMapEntry, type City, type DirectoryFile, type MapFile } from "./rows.ts";
import type { Nearby } from "./nearby.ts";
import { renderTemplate, type MapCity, type PageUser } from "./render.ts";
import type { Env } from "./worker.ts";

export type LiveSignUp = Options & { username: string; pickId: string; directory: "file" | "d1" };

const PAGE_META = { contentType: "text/html; charset=utf-8", cacheControl: "public, max-age=0, must-revalidate" };
const JSON_META = { contentType: "application/json", cacheControl: "public, max-age=0, must-revalidate" };
const NO_NEARBY: Nearby = { near: [], region: [], hackersNear: 0 }; // pages list no other place (ADR 0002 decision 11)
const MAP = "__map__";
const DIR = "__directory__";

// --- the directory (app/_db/Place.ts loadDirectory, cityToPlace) ---

const cityToPlace = (c: City): Place | null => {
  const g = cityGeo({ ...c, placeType: c.placeType });
  if (!g) return null;
  return {
    id: c.id, name: c.name ?? "", fullName: c.fullName ?? "", country: c.country, countryCode: c.countryCode,
    state: c.state ?? null, lat: g.lat, lon: g.lon, bbox: c.bbox ?? null, placeType: c.placeType ?? null, wikidata: c.wikidata ?? null,
  };
};

type Dir = Directory & { cities: Map<string, City>; redirectMap: Map<string, string> };
function toDirectory(pages: City[], redirects: [string, string][]): Dir {
  const cities = new Map(pages.map((c) => [c.id, c]));
  const places = new Map<string, Place>();
  for (const c of pages) {
    const p = cityToPlace(c);
    if (p) places.set(c.id, p);
  }
  const redirectMap = new Map(redirects);
  return {
    page: (id) => places.get(id) ?? (cities.has(id) ? ({ id, name: cities.get(id)!.name, fullName: "", lat: NaN, lon: NaN } as Place) : undefined),
    redirect: (id) => redirectMap.get(id),
    pages: [...places.values()],
    cities,
    redirectMap,
  };
}

type PageRow = {
  id: string; name: string; full_name: string | null; country: string | null; country_code: string | null; state: string | null;
  hackers: number; lat: number | null; lon: number | null; bbox: string | null; place_type: string | null; wikidata: string | null;
  community_links: string | null; created_at: number | null;
};
export const rowToCity = (r: PageRow): City => ({
  id: r.id, name: r.name, hackers: r.hackers,
  ...(r.full_name !== null ? { fullName: r.full_name } : {}), ...(r.country !== null ? { country: r.country } : {}),
  ...(r.country_code !== null ? { countryCode: r.country_code } : {}), ...(r.state !== null ? { state: r.state } : {}),
  ...(r.lat !== null && r.lon !== null ? { lat: r.lat, lon: r.lon } : {}), ...(r.bbox !== null ? { bbox: JSON.parse(r.bbox) } : {}),
  ...(r.place_type !== null ? { placeType: r.place_type } : {}), ...(r.wikidata !== null ? { wikidata: r.wikidata } : {}),
  ...(r.community_links !== null ? { communityLinks: JSON.parse(r.community_links) } : {}), ...(r.created_at !== null ? { createdAt: r.created_at } : {}),
});
// --- the plan (app/_db/signUpPlan.ts, with Nominatim behind a mock) ---

type Plan = {
  pageId: string; matchedPageId: string | null; city: City; create: boolean;
  redirect?: { from: string; to: string; reason: string }; suspects: { pageId: string; reason: string }[];
};

async function planSignUp(c: Ctx, pickId: string, dir: Dir): Promise<Plan | null> {
  const base = { create: false, suspects: [], matchedPageId: null };
  const known = dir.cities.get(pickId);
  if (known && isContinent(known)) return null;
  if (known) return { ...base, pageId: pickId, city: known };
  const to = dir.redirect(pickId);
  if (to && dir.cities.has(to) && !isContinent(dir.cities.get(to)!)) return { ...base, pageId: to, city: dir.cities.get(to)! };

  const picked = await lookupOsm(c, pickId);
  if (!picked || isContinent(picked)) return null;
  const pick = isPagePlace(picked) ? picked : await containingCity(c, picked.lat, picked.lon);
  if (!pick || !isPagePlace(pick)) return null;
  const r = resolvePlace(pick, dir);
  if (r.kind === "new") return { ...base, pageId: pick.id, city: placeToCity(pick, Date.now()), create: true, suspects: r.suspects };
  const page = dir.cities.get(r.pageId)!;
  if (isContinent(page)) return null;
  if (r.kind !== "match") return { ...base, pageId: r.pageId, city: page };
  return {
    ...base, matchedPageId: page.id, pageId: page.id, city: page,
    redirect: { from: pick.id, to: page.id, reason: `sign-up pick ${pick.id} matched ${page.id} by ${r.rule}` },
  };
}

async function lookupOsm(c: Ctx, key: string): Promise<Place | null> {
  if (!OSM_KEY.test(key)) return null;
  const res = await c.fetch(`${c.env.NOMINATIM_API}/lookup?osm_ids=${key}&format=jsonv2&addressdetails=1&extratags=1&accept-language=en-US`);
  if (!res.ok) throw new Error(`Nominatim lookup ${key}: HTTP ${res.status}`);
  const [r] = (await res.json()) as unknown[];
  return toPlace(r);
}
async function containingCity(c: Ctx, lat: number, lon: number): Promise<Place | null> {
  const res = await c.fetch(`${c.env.NOMINATIM_API}/reverse?lat=${lat}&lon=${lon}&zoom=10&format=jsonv2&addressdetails=1&extratags=1&accept-language=en-US`);
  if (!res.ok) throw new Error(`Nominatim reverse ${lat},${lon}: HTTP ${res.status}`);
  const r = (await res.json()) as { error?: string } | null;
  return r?.error ? null : toPlace(r);
}
const placeToCity = (p: Place, createdAt: number): City => ({
  id: p.id, name: p.name, fullName: p.fullName, country: p.country, countryCode: p.countryCode, hackers: 0, createdAt, lat: p.lat, lon: p.lon,
  ...(p.bbox ? { bbox: p.bbox } : {}), ...(p.placeType ? { placeType: p.placeType } : {}), ...(p.state ? { state: p.state } : {}),
  ...(p.wikidata ? { wikidata: p.wikidata } : {}),
});

// --- the sign-up ---

export async function signUpLive(o: LiveSignUp, env: Env): Promise<Response> {
  const c = new Ctx(env, o);
  const t = new Phase();

  // 1. HN profile.
  const hn = (await (await c.fetch(`${env.HN_API}/v0/user/${encodeURIComponent(o.username)}.json`)).json()) as { id?: string; about?: string } | null;
  if (typeof hn?.id !== "string" || !hn.about?.trim()) return Response.json({ ok: false, message: "No HN profile or about section." }, { status: 400 });
  const username = hn.id; // the profile that was read, not what was typed
  const about = decodeEntities(hn.about);
  const linked = linkedCityId(about);
  if (linked === undefined) return Response.json({ ok: false, message: "No meet.hn link." }, { status: 400 });
  t.mark("hn");

  // 2. The directory, and the user as the table holds it now.
  const userQ = env.DB.prepare("SELECT city_id FROM users WHERE username = ?").bind(username);
  let dir: Dir;
  let existing: { city_id: string } | undefined;
  let dirFile: DirectoryFile | undefined;
  if (o.directory === "file") {
    const [obj, [u]] = await Promise.all([c.get("directory.json"), c.batch([userQ])]);
    dirFile = (await obj!.json()) as DirectoryFile;
    dir = toDirectory(dirFile.pages, dirFile.redirects);
    existing = u.results[0] as { city_id: string } | undefined;
  } else {
    const [pages, redirects, u] = await c.batch([
      env.DB.prepare("SELECT * FROM pages"),
      env.DB.prepare("SELECT id, to_id FROM redirects"),
      userQ,
    ]);
    dir = toDirectory((pages.results as PageRow[]).map(rowToCity), (redirects.results as { id: string; to_id: string }[]).map((r) => [r.id, r.to_id]));
    existing = u.results[0] as { city_id: string } | undefined;
  }
  t.mark("directory");

  // 3. The plan, and the profile check against it.
  const plan = await planSignUp(c, o.pickId, dir);
  if (!plan) return Response.json({ ok: false, message: "This place couldn't be verified on OpenStreetMap." }, { status: 400 });
  const accepted = new Set([plan.pageId, o.pickId, plan.matchedPageId].filter(Boolean));
  if (!accepted.has(landsOn(linked, dir))) return Response.json({ ok: false, message: "City in HN profile does not match." }, { status: 400 });
  t.mark("plan");

  // 4. One transaction.
  const now = Date.now();
  const from = existing?.city_id;
  const kind = from === undefined ? "added" : from === plan.pageId ? "same" : "moved";
  const redirects = plan.redirect ? redirectWrites(plan.redirect.from, plan.redirect.to, dir.redirectMap) : [];
  const pageIds = [plan.pageId, ...(kind === "moved" && dir.cities.has(from!) ? [from!] : [])];
  const dirChanged = o.directory === "file" && (plan.create || redirects.length > 0);
  const marks = JSON.stringify([...pageIds, MAP, ...(dirChanged ? [DIR] : [])]);
  const socials = parseSocials(about);
  const tags = parseTags(about);
  const statements: D1PreparedStatement[] = [
    ...redirects.map((w) =>
      env.DB.prepare("INSERT INTO redirects (id, to_id, reason, created_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(id) DO UPDATE SET to_id = ?2, reason = ?3")
        .bind(w.from, w.to, plan.redirect!.reason, now),
    ),
    ...(plan.create ? [env.DB.prepare(INSERT_PAGE).bind(...cityToRow({ ...plan.city, createdAt: now }))] : []),
    ...plan.suspects.map((s) =>
      env.DB.prepare("INSERT OR REPLACE INTO suspects (id, pick_id, page_id, reason, username, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)")
        .bind(`${o.pickId}|${s.pageId}`, o.pickId, s.pageId, s.reason, username, now),
    ),
    env.DB.prepare(
      "INSERT INTO users (username, city_id, about, socials, tags, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6) " +
        "ON CONFLICT(username) DO UPDATE SET city_id = ?2, about = ?3, socials = ?4, tags = ?5, updated_at = ?6",
    ).bind(username, plan.pageId, hn.about, JSON.stringify(socials), JSON.stringify(tags), now),
    ...(kind === "same" ? [] : [env.DB.prepare("UPDATE pages SET hackers = hackers + 1 WHERE id = ?").bind(plan.pageId)]),
    ...(kind === "moved" ? [env.DB.prepare("UPDATE pages SET hackers = hackers - 1 WHERE id = ? AND hackers > 0").bind(from!)] : []),
    env.DB.prepare(
      "INSERT INTO dirty_pages (city_id, marked_at) SELECT value, ?2 FROM json_each(?1) WHERE true ON CONFLICT(city_id) DO UPDATE SET marked_at = excluded.marked_at",
    ).bind(marks, now),
    env.DB.prepare("SELECT id, hackers FROM pages WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(pageIds)),
    env.DB.prepare("SELECT username, city_id, socials, tags FROM users WHERE city_id IN (SELECT value FROM json_each(?)) ORDER BY updated_at").bind(JSON.stringify(pageIds)),
  ];
  const results = await c.batch(statements);
  const counts = new Map((results.at(-2)!.results as { id: string; hackers: number }[]).map((r) => [r.id, r.hackers]));
  const usersByPage = new Map<string, PageUser[]>();
  for (const r of results.at(-1)!.results as { username: string; city_id: string; socials: string; tags: string }[]) {
    const u: PageUser = { username: r.username, socials: JSON.parse(r.socials) as Social[], tags: JSON.parse(r.tags) as string[] };
    (usersByPage.get(r.city_id) ?? usersByPage.set(r.city_id, []).get(r.city_id)!).push(u);
  }
  t.mark("save");

  // 5. Files: the map file first (the pages' zoom reads its places).
  const map = (await (await c.get("map.json"))!.json()) as MapFile;
  const pages = pageIds.map((id) => ({ ...(id === plan.pageId ? plan.city : dir.cities.get(id)!), hackers: counts.get(id) ?? 0 }));
  const byId = new Map(map.places.map((p, i) => [p.id, i]));
  for (const p of pages) {
    const i = byId.get(p.id);
    const [entry] = toMapEntry(p);
    if (i !== undefined) {
      if (entry) map.places[i] = entry;
      else map.places.splice(i, 1); // emptied: off the map, as live
    } else if (entry) map.places.push(entry);
  }
  map.updatedAt = now;
  const mapJson = JSON.stringify(map);
  const coords = map.places.map((p) => ({ lat: p.lat, lon: p.lon }));
  const writes: Promise<unknown>[] = [c.put("map.json", mapJson, JSON_META)];
  const purge = ["https://meet.hn/map.json"];
  let htmlBytes = 0;
  for (const p of pages) {
    const g = cityGeo(p)!;
    const mc: MapCity = {
      id: p.id, name: p.name, country: p.country, countryCode: p.countryCode, hackers: p.hackers, lat: g.lat, lon: g.lon,
      ...(p.communityLinks ? { communityLinks: p.communityLinks } : {}),
    };
    const html = renderTemplate(mc, usersByPage.get(p.id) ?? [], NO_NEARBY, placeZoom(g, coords));
    htmlBytes += html.length;
    const path = cityPath(p);
    writes.push(c.put(path.slice(1), html, PAGE_META));
    purge.push(`https://meet.hn${path}`);
  }
  const city = pages[0];
  writes.push(c.put(`city/${city.id}.json`, JSON.stringify({ id: city.id, hackers: city.hackers, users: usersByPage.get(city.id) ?? [] }), JSON_META));
  purge.push(`https://meet.hn/city/${encodeURIComponent(city.id)}.json`);
  let dirBytes = 0;
  if (dirChanged) {
    // Read-modify-write of the directory file (one writer in production, as for the map file).
    if (plan.create) dirFile!.pages.push({ ...plan.city, createdAt: now });
    const rmap = new Map(dirFile!.redirects);
    for (const w of redirects) rmap.set(w.from, w.to);
    dirFile!.redirects = [...rmap];
    dirFile!.updatedAt = now;
    const body = JSON.stringify(dirFile);
    dirBytes = body.length;
    writes.push(c.put("directory.json", body, JSON_META)); // private: never served, so no purge
  }
  await Promise.all(writes);
  t.mark("files");

  // 6. Outside calls: purge, Bulk Redirects, Telegram. Then clear the marks.
  await c.fetch(env.PURGE_API, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ files: purge }) });
  if (redirects.length)
    await c.fetch(env.LISTS_API, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(redirects.map((w) => ({ redirect: { source_url: `meet.hn/city/${w.from}`, target_url: `https://meet.hn/city/${w.to}`, status_code: 301 } }))),
    });
  await telegram(c, userMessage(username, plan.city, socials, tags));
  if (plan.create && plan.suspects.length) await telegram(c, suspectsMessage(plan.city, plan.suspects));
  await c.batch([env.DB.prepare("DELETE FROM dirty_pages WHERE city_id IN (SELECT value FROM json_each(?1)) AND marked_at <= ?2").bind(marks, now)]);
  t.mark("outside");

  return Response.json({
    ok: true, kind, resolution: plan.create ? "new" : plan.redirect ? "match" : o.pickId === plan.pageId ? "page" : "redirect",
    pages: pages.length, users: [...usersByPage.values()].reduce((s, u) => s + u.length, 0), redirectsWritten: redirects.length,
    suspects: plan.suspects.length, dirPages: dir.cities.size, dirRedirects: dir.redirectMap.size,
    htmlBytes, mapBytes: mapJson.length, dirBytes, calls: c.summary(), d1Rows: c.rows, wallByPhase: t.done(),
  });
}

// app/_lib/telegram.ts, with the bot API behind a mock.
const esc = (s: string) => s.replace(/[_*[\]()~`>#+\-=|{}.!\\]/g, "\\$&");
const userMessage = (username: string, city: City, socials: Social[], tags: string[]) =>
  [
    `User: [${esc(username)}](https://news.ycombinator.com/user?id=${username})`,
    `City: [${esc(`${city.name}, ${city.country}`)}](https://meet.hn${cityPath(city).replace(/[)\\]/g, "\\$&")})`,
    socials.length ? "Socials:" : undefined,
    ...socials.map((s) => esc(`- ${s.url ?? s.value}`)),
    tags.length ? "Interests:" : undefined,
    tags.length ? tags.map(esc).join(", ") : undefined,
  ].filter((l): l is string => l !== undefined).join("\n");
const suspectsMessage = (city: City, suspects: { pageId: string; reason: string }[]) =>
  [`New page ${esc(city.name)}: possible duplicates`, ...suspects.map((s) => esc(`- ${s.pageId}: ${s.reason}`))].join("\n");
async function telegram(c: Ctx, text: string) {
  const res = await c.fetch(`${c.env.TELEGRAM_API}/sendMessage`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chat_id: "0", text, parse_mode: "MarkdownV2" }),
  });
  if (!res.ok) throw new Error("Failed to send Telegram message");
}

// Wall time per phase (not CPU: the profile gives that).
class Phase {
  private t = Date.now();
  private out: Record<string, number> = {};
  mark(name: string) {
    const now = Date.now();
    this.out[name] = now - this.t;
    this.t = now;
  }
  done() {
    return this.out;
  }
}

// Test only: put a user on a page (the "move" cases start from there).
export async function putTestUser(u: { username: string; cityId: string }, env: Env) {
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO users (username, city_id, about, socials, tags, created_at, updated_at) VALUES (?1, ?2, '', '[]', '[]', ?3, ?3) ON CONFLICT(username) DO UPDATE SET city_id = ?2")
      .bind(u.username, u.cityId, now),
    env.DB.prepare("UPDATE pages SET hackers = hackers + 1 WHERE id = ?").bind(u.cityId),
  ]);
  return Response.json({ ok: true });
}

// Test only: undo the measured sign-ups, so every run starts from the seeded
// state (seed-live keeps pristine copies of the two files under seed/).
export async function resetTest(r: { pages: string[]; redirects: string[] }, env: Env) {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM users WHERE username LIKE 'proto-live-%'"),
    env.DB.prepare("DELETE FROM pages WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(r.pages)),
    env.DB.prepare("DELETE FROM redirects WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(r.redirects)),
    env.DB.prepare("DELETE FROM suspects"),
    env.DB.prepare("DELETE FROM dirty_pages"),
    env.DB.prepare("UPDATE pages SET hackers = (SELECT count(*) FROM users WHERE city_id = pages.id)"),
  ]);
  for (const f of ["map.json", "directory.json"]) await env.PAGES.put(f, await (await env.PAGES.get(`seed/${f}`))!.text());
  return Response.json({ ok: true });
}

// Test only: one piece of the sign-up per request, so each one's CPU can be
// profiled apart (scripts/measure-live.ts BENCH=1). Same code as signUpLive.
export async function bench(what: string, env: Env): Promise<Response> {
  const c = new Ctx(env, { dryWrites: true });
  switch (what) {
    case "empty":
      break;
    case "directory-file": {
      const f = (await (await c.get("directory.json"))!.json()) as DirectoryFile;
      toDirectory(f.pages, f.redirects);
      break;
    }
    case "directory-file-get": // the R2 read and parse alone
      await (await c.get("directory.json"))!.json();
      break;
    case "directory-d1": {
      const [pages, redirects] = await c.batch([env.DB.prepare("SELECT * FROM pages"), env.DB.prepare("SELECT id, to_id FROM redirects")]);
      toDirectory((pages.results as PageRow[]).map(rowToCity), (redirects.results as { id: string; to_id: string }[]).map((r) => [r.id, r.to_id]));
      break;
    }
    case "d1-one": // one small D1 call, as the user lookup
      await c.batch([env.DB.prepare("SELECT city_id FROM users WHERE username = ?").bind("nobody")]);
      break;
    case "map": {
      const map = (await (await c.get("map.json"))!.json()) as MapFile;
      map.updatedAt = Date.now();
      await c.put("map.json", JSON.stringify(map), JSON_META);
      break;
    }
    case "fetch-one": // one outside call (as each Telegram message, purge, lookup)
      await c.fetch(`${env.TELEGRAM_API}/sendMessage`, { method: "POST", body: JSON.stringify({ text: "x" }) });
      break;
    case "render-56": {
      const map = (await (await c.get("map.json"))!.json()) as MapFile;
      const coords = map.places.map((p) => ({ lat: p.lat, lon: p.lon }));
      const { results } = await c.all<{ username: string; socials: string; tags: string }>(
        env.DB.prepare("SELECT username, socials, tags FROM users WHERE city_id = 'R62422' ORDER BY updated_at"),
      );
      const p = map.places.find((x) => x.id === "R62422")!;
      const users = results.map((r) => ({ username: r.username, socials: JSON.parse(r.socials), tags: JSON.parse(r.tags) }));
      renderTemplate({ ...p }, users, NO_NEARBY, placeZoom(p, coords));
      break;
    }
    default:
      return Response.json({ ok: false }, { status: 404 });
  }
  return Response.json({ ok: true, what, calls: c.summary() });
}
