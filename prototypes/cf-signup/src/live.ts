// The sign-up as the live site does it since 27e800f (app/_actions/addUser.tsx,
// app/_db/signUpPlan.ts, app/_db/Membership.ts), on Cloudflare. Local only.
//
// POST /api/signup-live {username, pickId}:
//   1. HN profile (fetch; mocked locally): its meet.hn link must land on the
//      page the pick resolves to (landsOn, as live);
//   2. indexed lookups instead of the whole directory (one D1 batch): the
//      user and the page they are on, the pick and the pasted link, and their
//      redirects with the target pages;
//   3. planSignUp, as live: a page or redirected id joins at once; otherwise
//      an OSM lookup, and for an address a reverse lookup to its city (both
//      fetches, mocked), then the live resolver (app/_lib/resolvePlace.ts),
//      unchanged, fed only the pages it can match or flag: the ones with the
//      pick's Wikidata id or country (see `subset`), by index;
//   4. when a place gains its first member or loses its last, the zoom of the
//      places near it (stored on the page rows, see `zooms`), from rows read
//      in the batches above;
//   5. ONE D1 transaction: redirect rows, the new page, suspects, the user
//      (added or moved), both counts, zooms, and the marks for the files to redo;
//   6. files: the joined page, the page left (on a move),
//      map/counts.json (which also lists new pages: src/rows.ts);
//   7. purge those URLs; add the redirect to the Bulk Redirects list; the
//      Telegram messages (all fetches, mocked).
// Each file is stamped with the time of the marks it answers (R2 custom
// metadata "marked"): a mark is done once its file's stamp has reached it.
// The marks are cleared by the repair (repairMarks, every few minutes), not by
// the sign-up, which saves it a D1 call; the repair also redoes the files
// whose mark is still open: a failed write, pages near a new or emptied place
// whose zoom changed, a page left for its own request that never came.
// The resolver, URL and zoom code are the live modules themselves, imported
// unchanged.

import { cityPath } from "../../../app/_lib/cityPath.ts";
import { cityGeo } from "../../../app/_lib/geo.ts";
import { placeZoom } from "../../../app/_lib/mapView.ts";
import { OSM_KEY, toPlace, type Place } from "../../../app/_lib/nominatim.ts";
import { isContinent, isPagePlace } from "../../../app/_lib/placeLevel.ts";
import { landsOn, redirectWrites, resolvePlace, type Directory } from "../../../app/_lib/resolvePlace.ts";

import { decodeEntities, linkedCityId } from "./about.ts";
import { Ctx, type Options } from "./ctx.ts";
import { parseAbout, renderCityPage, type PageUser, type StoredSocial } from "./ui/page.ts";
import { cityToRow, INSERT_PAGE, toMapBase, type BaseFile, type City, type CountsFile } from "./rows.ts";
import type { Env } from "./worker.ts";

export type LiveSignUp = Options & { username: string; pickId: string };

const PAGE_META = { contentType: "text/html; charset=utf-8", cacheControl: "public, max-age=0, must-revalidate" };
const JSON_META = { contentType: "application/json", cacheControl: "public, max-age=0, must-revalidate" };
const BASE = "map/base.json";
const COUNTS = "map/counts.json";
const MARK_COUNTS = "__counts__";
// placeZoom (app/_lib/mapView.ts) is clamped to CITY_ZOOM (6) once the nearest
// place is 0.75 px away at zoom 0 (48 px / 2^6): 1.055° of longitude, and at
// least as much latitude. So a place farther than WINDOW degrees, in latitude
// or longitude, can never change another's zoom.
const WINDOW = 1.1;

// --- rows ---

type PageRow = {
  id: string; name: string; full_name: string | null; country: string | null; country_code: string | null; state: string | null;
  hackers: number; lat: number | null; lon: number | null; bbox: string | null; place_type: string | null; wikidata: string | null;
  community_links: string | null; created_at: number | null; zoom: number | null;
};
export const rowToCity = (r: PageRow): City => ({
  id: r.id, name: r.name, hackers: r.hackers,
  ...(r.full_name !== null ? { fullName: r.full_name } : {}), ...(r.country !== null ? { country: r.country } : {}),
  ...(r.country_code !== null ? { countryCode: r.country_code } : {}), ...(r.state !== null ? { state: r.state } : {}),
  ...(r.lat !== null && r.lon !== null ? { lat: r.lat, lon: r.lon } : {}), ...(r.bbox !== null ? { bbox: JSON.parse(r.bbox) } : {}),
  ...(r.place_type !== null ? { placeType: r.place_type } : {}), ...(r.wikidata !== null ? { wikidata: r.wikidata } : {}),
  ...(r.community_links !== null ? { communityLinks: JSON.parse(r.community_links) } : {}), ...(r.created_at !== null ? { createdAt: r.created_at } : {}),
  ...(r.zoom !== null ? { zoom: r.zoom } : {}),
});

const cityToPlace = (c: City): Place | null => {
  const g = cityGeo(c);
  if (!g) return null;
  return {
    id: c.id, name: c.name ?? "", fullName: c.fullName ?? "", country: c.country, countryCode: c.countryCode,
    state: c.state ?? null, lat: g.lat, lon: g.lon, bbox: c.bbox ?? null, placeType: c.placeType ?? null, wikidata: c.wikidata ?? null,
  };
};

// The pages and redirects the sign-up looked up, as the live resolver's
// Directory (app/_db/Place.ts loadDirectory). It holds only those rows; the
// lookups below make it complete for every question the resolver asks.
type Dir = Directory & { cities: Map<string, City>; redirectMap: Map<string, string> };
class Known {
  pages = new Map<string, City>();
  redirects = new Map<string, string>();
  addPages(rows: Partial<PageRow>[]) {
    for (const r of rows) if (typeof r.id === "string") this.pages.set(r.id, rowToCity(r as PageRow));
  }
  // Rows of REDIRECT_JOIN: the redirect, and its target page when there is one.
  addRedirects(rows: (Partial<PageRow> & { from_id: string; to_id: string })[]) {
    for (const r of rows) this.redirects.set(r.from_id, r.to_id);
    this.addPages(rows);
  }
  dir(): Dir {
    const places = new Map<string, Place>();
    for (const [id, c] of this.pages) {
      const p = cityToPlace(c);
      if (p) places.set(id, p);
    }
    const cities = this.pages;
    return {
      page: (id) => places.get(id) ?? (cities.has(id) ? ({ id, name: cities.get(id)!.name, fullName: "", lat: NaN, lon: NaN } as Place) : undefined),
      redirect: (id) => this.redirects.get(id),
      pages: [...places.values()],
      cities,
      redirectMap: this.redirects,
    };
  }
}
const REDIRECT_JOIN = "SELECT r.id AS from_id, r.to_id, p.* FROM redirects r LEFT JOIN pages p ON p.id = r.to_id";

// The user and the page they are on; the pick and the pasted link, and their
// redirects; and the zoom windows (see `zooms`) around the user's page if it
// has them as its only member, and around the pick if it is an empty page.
const lookups = (env: Env, username: string, ids: string[]) => [
  env.DB.prepare("SELECT u.city_id AS user_city, p.* FROM users u LEFT JOIN pages p ON p.id = u.city_id WHERE u.username = ?").bind(username),
  env.DB.prepare("SELECT * FROM pages WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(ids)),
  env.DB.prepare(`${REDIRECT_JOIN} WHERE r.id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(ids)),
  env.DB.prepare(
    `SELECT f.id AS center, ${SPOT} FROM users u JOIN pages f ON f.id = u.city_id JOIN pages n ON ${IN_WINDOW} WHERE u.username = ?1 AND f.hackers = 1`,
  ).bind(username, 2 * WINDOW),
  env.DB.prepare(`SELECT f.id AS center, ${SPOT} FROM pages f JOIN pages n ON ${IN_WINDOW} WHERE f.id = ?1 AND f.hackers = 0`).bind(ids[0], 2 * WINDOW),
];
const SPOT = "n.id, n.lat, n.lon, n.hackers, n.zoom";
const IN_WINDOW = "n.lat BETWEEN f.lat - ?2 AND f.lat + ?2 AND n.lon BETWEEN f.lon - ?2 AND f.lon + ?2 AND n.hackers > 0";

// What resolvePlace(pick, dir) reads, by index:
// - dir.page(pick.id), dir.redirect(pick.id) and its target: the pick's own rows;
// - the Wikidata match: pages with the pick's QID (any country);
// - the suspects: pages in the pick's country only (sameCountry is required);
// - redirectWrites for a match: the target's own redirect, and the rows
//   pointing at the pick.
const subset = (env: Env, pick: Place) => [
  env.DB.prepare(
    "SELECT * FROM pages WHERE id = ?1 OR (?2 IS NOT NULL AND wikidata = ?2) OR (?3 IS NOT NULL AND lower(country_code) = lower(?3))",
  ).bind(pick.id, pick.wikidata ?? null, pick.countryCode ?? null),
  env.DB.prepare(`${REDIRECT_JOIN} WHERE r.id = ?1 OR r.to_id = ?1 OR r.id IN (SELECT id FROM pages WHERE ?2 IS NOT NULL AND wikidata = ?2)`)
    .bind(pick.id, pick.wikidata ?? null),
  windowQuery(env, pick), // the zoom window, should the pick become a new page
];

// --- the plan (app/_db/signUpPlan.ts, with Nominatim behind a mock) ---

type Plan = {
  pageId: string; matchedPageId: string | null; city: City; create: boolean;
  redirect?: { from: string; to: string; reason: string }; suspects: { pageId: string; reason: string }[];
};

async function planSignUp(c: Ctx, pickId: string, known: Known, windows: Map<string, Spot[]>): Promise<Plan | null> {
  const base = { create: false, suspects: [], matchedPageId: null };
  const dir = known.dir();
  const page0 = dir.cities.get(pickId);
  if (page0 && isContinent(page0)) return null;
  if (page0) return { ...base, pageId: pickId, city: page0 };
  const to = dir.redirect(pickId);
  if (to && dir.cities.has(to) && !isContinent(dir.cities.get(to)!)) return { ...base, pageId: to, city: dir.cities.get(to)! };

  const picked = await lookupOsm(c, pickId);
  if (!picked || isContinent(picked)) return null;
  const pick = isPagePlace(picked) ? picked : await containingCity(c, picked.lat, picked.lon);
  if (!pick || !isPagePlace(pick)) return null;
  const [pages, redirects, around] = await c.batch(subset(c.env, pick));
  known.addPages(pages.results as PageRow[]);
  known.addRedirects(redirects.results as any);
  windows.set(pick.id, around.results as Spot[]);
  const full = known.dir();
  const r = resolvePlace(pick, full);
  if (r.kind === "new") return { ...base, pageId: pick.id, city: placeToCity(pick, Date.now()), create: true, suspects: r.suspects };
  const page = full.cities.get(r.pageId)!;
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

// --- zooms ---

type Spot = { id: string; lat: number; lon: number; hackers: number; zoom: number | null };
const near = (a: { lat: number; lon: number }, b: { lat: number; lon: number }, w = WINDOW) =>
  Math.abs(a.lat - b.lat) <= w && Math.abs(a.lon - b.lon) <= w;
const windowQuery = (env: Env, p: { lat: number; lon: number }) =>
  env.DB.prepare("SELECT id, lat, lon, hackers, zoom FROM pages WHERE lat BETWEEN ?1 AND ?2 AND lon BETWEEN ?3 AND ?4 AND hackers > 0")
    .bind(p.lat - 2 * WINDOW, p.lat + 2 * WINDOW, p.lon - 2 * WINDOW, p.lon + 2 * WINDOW);

// The zoom of every place within WINDOW of a place that gains its first member
// or loses its last, among the places with members after the sign-up: as
// placeZoom over the whole map would give, since farther places cannot count.
// `spots`: the places with members within 2 × WINDOW (so each one's own
// window is covered), as they are before the sign-up.
function zooms(spots: Spot[], changes: { spot: Spot; delta: number }[]) {
  const after = new Map(spots.map((s) => [s.id, { ...s }]));
  for (const { spot, delta } of changes) {
    const s = after.get(spot.id) ?? { ...spot, hackers: 0 };
    s.hackers += delta;
    after.set(s.id, s);
  }
  const withMembers = [...after.values()].filter((s) => s.hackers > 0);
  const out = new Map<string, number>();
  for (const s of withMembers) {
    if (!changes.some((ch) => near(ch.spot, s))) continue;
    const z = placeZoom(s, withMembers.filter((x) => near(x, s)));
    if (z !== s.zoom) out.set(s.id, z);
  }
  return out;
}

// --- the sign-up ---

export async function signUpLive(o: LiveSignUp, env: Env): Promise<Response> {
  const c = new Ctx(env, o);

  // 1. HN profile.
  const hn = (await (await c.fetch(`${env.HN_API}/v0/user/${encodeURIComponent(o.username)}.json`)).json()) as { id?: string; about?: string } | null;
  if (typeof hn?.id !== "string" || !hn.about?.trim()) return Response.json({ ok: false, message: "No HN profile or about section." }, { status: 400 });
  const username = hn.id; // the profile that was read, not what was typed
  const about = decodeEntities(hn.about);
  const linked = linkedCityId(about);
  if (linked === undefined) return Response.json({ ok: false, message: "No meet.hn link." }, { status: 400 });

  // 2. Indexed lookups.
  const known = new Known();
  const [user, pages0, redirects0, aroundFrom, aroundPick] = await c.batch(lookups(env, username, [o.pickId, linked]));
  const userRow = user.results[0] as (Partial<PageRow> & { user_city: string }) | undefined;
  if (userRow) known.addPages([userRow]);
  known.addPages(pages0.results as PageRow[]);
  known.addRedirects(redirects0.results as any);
  // Zoom windows read so far, by the place at their centre; a window is only
  // kept when its condition held, so an empty result still counts.
  const windows = new Map<string, Spot[]>();
  if (userRow?.id && userRow.hackers === 1) windows.set(userRow.id, aroundFrom.results as Spot[]);
  if (known.pages.get(o.pickId)?.hackers === 0) windows.set(o.pickId, aroundPick.results as Spot[]);

  // 3. The plan, and the profile check against it.
  const plan = await planSignUp(c, o.pickId, known, windows);
  if (!plan) return Response.json({ ok: false, message: "This place couldn't be verified on OpenStreetMap." }, { status: 400 });
  const dir = known.dir();
  const accepted = new Set([plan.pageId, o.pickId, plan.matchedPageId].filter(Boolean));
  if (!accepted.has(landsOn(linked, dir))) return Response.json({ ok: false, message: "City in HN profile does not match." }, { status: 400 });

  const now = Date.now();
  const from = userRow?.user_city;
  const kind = from === undefined ? "added" : from === plan.pageId ? "same" : "moved";
  const target: City = plan.create ? { ...plan.city, createdAt: now } : plan.city;
  const fromPage = kind === "moved" ? dir.cities.get(from!) : undefined;

  // 4. Zooms, only when a place appears on or leaves the map.
  const changes: { spot: Spot; delta: number }[] = [];
  const spotOf = (p: City): Spot | null => (p.lat === undefined || p.lon === undefined ? null : { id: p.id, lat: p.lat, lon: p.lon, hackers: p.hackers, zoom: p.zoom ?? null });
  if (kind !== "same" && target.hackers === 0 && spotOf(target)) changes.push({ spot: spotOf(target)!, delta: 1 });
  if (fromPage && fromPage.hackers === 1 && spotOf(fromPage)) changes.push({ spot: spotOf(fromPage)!, delta: -1 });
  let newZooms = new Map<string, number>();
  if (changes.length) {
    const missing = changes.filter((ch) => !windows.has(ch.spot.id)); // e.g. a pick redirected to an empty page: one more call
    if (missing.length) (await c.batch(missing.map((ch) => windowQuery(env, ch.spot)))).forEach((w, i) => windows.set(missing[i].spot.id, w.results as Spot[]));
    const spots = new Map<string, Spot>();
    for (const ch of changes) for (const s of windows.get(ch.spot.id)!) spots.set(s.id, s);
    newZooms = zooms([...spots.values()], changes);
  }
  if (newZooms.has(target.id)) target.zoom = newZooms.get(target.id);
  const pageIds = [plan.pageId, ...(fromPage ? [fromPage.id] : [])];
  const neighbours = [...newZooms.keys()].filter((id) => !pageIds.includes(id)); // zoom changed, page left to re-render later

  // 5. One transaction.
  const redirects = plan.redirect ? redirectWrites(plan.redirect.from, plan.redirect.to, dir.redirectMap) : [];
  const renderIds = o.allLater ? [] : o.leftLater ? [plan.pageId] : pageIds; // the pages this request renders
  const marks = JSON.stringify([...pageIds, ...neighbours, ...(kind === "same" && !plan.create ? [] : [MARK_COUNTS])]);
  const { socials, tags } = parseAbout(hn.about); // as the page shows them (app/_db/User.client.ts)
  const countsChange = kind !== "same" || plan.create;
  const statements: D1PreparedStatement[] = [
    ...redirects.map((w) =>
      env.DB.prepare("INSERT INTO redirects (id, to_id, reason, created_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(id) DO UPDATE SET to_id = ?2, reason = ?3")
        .bind(w.from, w.to, plan.redirect!.reason, now),
    ),
    ...(plan.create
      ? [env.DB.prepare(INSERT_PAGE).bind(...cityToRow(target)), env.DB.prepare("INSERT INTO map_added (id, seq) VALUES (?1, ?2) ON CONFLICT(id) DO NOTHING").bind(target.id, now)]
      : []),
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
    ...[...newZooms].map(([id, z]) => env.DB.prepare("UPDATE pages SET zoom = ? WHERE id = ?").bind(z, id)),
    env.DB.prepare(
      "INSERT INTO dirty_pages (city_id, marked_at) SELECT value, ?2 FROM json_each(?1) WHERE true ON CONFLICT(city_id) DO UPDATE SET marked_at = excluded.marked_at",
    ).bind(marks, now),
    ...(countsChange ? countsQueries(env) : []),
    env.DB.prepare("SELECT id, hackers FROM pages WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(pageIds)),
    env.DB.prepare("SELECT username, city_id, socials, tags FROM users WHERE city_id IN (SELECT value FROM json_each(?)) ORDER BY updated_at").bind(JSON.stringify(renderIds)),
  ];
  const results = await c.batch(statements);
  const counts = new Map((results.at(-2)!.results as { id: string; hackers: number }[]).map((r) => [r.id, r.hackers]));
  const usersByPage = new Map<string, PageUser[]>();
  for (const r of results.at(-1)!.results as { username: string; city_id: string; socials: string; tags: string }[]) {
    const u: PageUser = { username: r.username, socials: JSON.parse(r.socials), tags: JSON.parse(r.tags) };
    (usersByPage.get(r.city_id) ?? usersByPage.set(r.city_id, []).get(r.city_id)!).push(u);
  }

  // 6. Files: the counts (with the new page, if any), the pages.
  const pages = pageIds.map((id) => {
    const p = id === target.id ? target : dir.cities.get(id)!;
    return { ...p, hackers: counts.get(id) ?? 0, zoom: newZooms.get(id) ?? p.zoom };
  });
  const writes: Promise<unknown>[] = [];
  const purge: string[] = [];
  let countsBytes = 0;
  if (countsChange) {
    const body = countsBody(now, results.at(-4)!, results.at(-3)!);
    countsBytes = body.length;
    writes.push(c.put(COUNTS, body, JSON_META, { marked: String(now) }));
    purge.push(`https://meet.hn/${COUNTS}`);
  }
  let htmlBytes = 0;
  for (const p of pages.filter((p) => renderIds.includes(p.id))) {
    const html = renderPage(p, usersByPage.get(p.id) ?? []);
    htmlBytes += html.length;
    const path = cityPath(p);
    writes.push(c.put(path.slice(1), html, PAGE_META, { marked: String(now) }));
    purge.push(`https://meet.hn${path}`);
  }
  await Promise.all(writes);

  // 7. Outside calls: purge, Bulk Redirects, Telegram.
  await c.fetch(env.PURGE_API, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ files: purge }) });
  if (redirects.length)
    await c.fetch(env.LISTS_API, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(redirects.map((w) => ({ redirect: { source_url: `meet.hn/city/${w.from}`, target_url: `https://meet.hn/city/${w.to}`, status_code: 301 } }))),
    });
  await telegram(c, userMessage(username, target, socials, tags));
  if (plan.create && plan.suspects.length) await telegram(c, suspectsMessage(target, plan.suspects));

  return Response.json({
    ok: true, kind, resolution: plan.create ? "new" : plan.redirect ? "match" : o.pickId === plan.pageId ? "page" : "redirect",
    pages: pages.length, users: [...usersByPage.values()].reduce((s, u) => s + u.length, 0), redirectsWritten: redirects.length,
    suspects: plan.suspects.length, pagesRead: known.pages.size, redirectsRead: known.redirects.size,
    zoomsChanged: newZooms.size, neighboursMarked: neighbours.length, leftLater: pageIds.filter((id) => !renderIds.includes(id)), htmlBytes, countsBytes, calls: c.summary(), d1Rows: c.rows,
  });
}

// The map's counts file from D1 (two statements, for a batch): every page
// with members (as a full rebuild writes it, by id), and the places added
// since the map's base file was built.
function countsQueries(env: Env) {
  return [
    env.DB.prepare("SELECT json_group_object(id, hackers) AS counts FROM (SELECT id, hackers FROM pages WHERE hackers > 0 ORDER BY id)"),
    env.DB.prepare("SELECT p.* FROM map_added a JOIN pages p ON p.id = a.id ORDER BY a.seq, a.id"),
  ];
}
// As JSON.stringify({ updatedAt, counts, added }) writes it; the counts as SQLite wrote them.
function countsBody(now: number, counts: D1Result, added: D1Result) {
  const places = (added.results as PageRow[]).flatMap((r) => toMapBase(rowToCity(r)));
  return `{"updatedAt":${now},"counts":${(counts.results[0] as { counts: string }).counts},"added":${JSON.stringify(places)}}`;
}

// POST /api/render-page {id}: one page rendered on its own, from D1 (the
// pages a sign-up leaves to their own request), stamped with its open mark.
export async function renderPageRequest(o: Options & { id: string }, env: Env): Promise<Response> {
  const c = new Ctx(env, o);
  const r = await renderOne(c, o.id);
  if (!r) return Response.json({ ok: false }, { status: 404 });
  return Response.json({ ok: true, ...r, calls: c.summary() });
}
async function renderOne(c: Ctx, id: string) {
  const env = c.env;
  // One batch: the mark is read with the data, so the stamp covers every change before it.
  const [pg, us, mk] = await c.batch([
    env.DB.prepare("SELECT * FROM pages WHERE id = ?").bind(id),
    env.DB.prepare("SELECT username, socials, tags FROM users WHERE city_id = ? ORDER BY updated_at").bind(id),
    env.DB.prepare("SELECT marked_at FROM dirty_pages WHERE city_id = ?").bind(id),
  ]);
  if (!pg.results.length) return null;
  const p = rowToCity(pg.results[0] as PageRow);
  const html = renderPage(p, (us.results as { username: string; socials: string; tags: string }[]).map((r) => ({ username: r.username, socials: JSON.parse(r.socials), tags: JSON.parse(r.tags) })));
  const path = cityPath(p);
  const marked = (mk.results[0] as { marked_at: number } | undefined)?.marked_at ?? 0;
  await c.put(path.slice(1), html, PAGE_META, { marked: String(marked) });
  await c.fetch(env.PURGE_API, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ files: [`https://meet.hn${path}`] }) });
  return { htmlBytes: html.length, users: us.results.length, marked };
}

// Test only: a page's URL path.
export async function pagePath(env: Env, id: string) {
  const r = await env.DB.prepare("SELECT * FROM pages WHERE id = ?").bind(id).first<PageRow>();
  return r ? cityPath(rowToCity(r)) : "";
}

// The repair (the Worker's scheduled run, every few minutes; POST /__repair
// locally): marks older than REPAIR_AFTER_MS whose file's stamp has reached
// them are cleared; the others' files are redone (at most `redo` per run, to
// stay within the CPU limit; the rest wait for the next run).
export const REPAIR_AFTER_MS = 30_000;
export async function repairMarks(env: Env, o: { olderThanMs?: number; redo?: number } = {}) {
  const c = new Ctx(env, {});
  const now = Date.now();
  const [marks] = await c.batch([
    env.DB.prepare("SELECT d.city_id AS mark, d.marked_at, p.* FROM dirty_pages d LEFT JOIN pages p ON p.id = d.city_id WHERE d.marked_at < ? ORDER BY d.marked_at LIMIT 50")
      .bind(now - (o.olderThanMs ?? REPAIR_AFTER_MS)),
  ]);
  const done: [string, number][] = [];
  const open: { mark: string; marked_at: number }[] = [];
  await Promise.all((marks.results as (PageRow & { mark: string; marked_at: number })[]).map(async (m) => {
    const key = m.mark === MARK_COUNTS ? COUNTS : m.id ? cityPath(rowToCity(m)).slice(1) : null;
    const head = key ? await env.PAGES.head(key) : null;
    if (!key || Number(head?.customMetadata?.marked ?? -1) >= m.marked_at) done.push([m.mark, m.marked_at]); // no page any more: nothing to redo
    else open.push(m);
  }));
  let redone = 0;
  for (const m of open.slice(0, o.redo ?? 2)) {
    if (m.mark === MARK_COUNTS) {
      const [counts, added, mk] = await c.batch([...countsQueries(env), env.DB.prepare("SELECT marked_at FROM dirty_pages WHERE city_id = ?").bind(MARK_COUNTS)]);
      const marked = (mk.results[0] as { marked_at: number } | undefined)?.marked_at ?? 0;
      await c.put(COUNTS, countsBody(Date.now(), counts, added), JSON_META, { marked: String(marked) });
      await c.fetch(env.PURGE_API, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ files: [`https://meet.hn/${COUNTS}`] }) });
      done.push([MARK_COUNTS, marked]);
    } else {
      const r = await renderOne(c, m.mark);
      if (r) done.push([m.mark, r.marked]);
    }
    redone++;
  }
  // Cleared only up to the stamp seen: a newer mark (a later sign-up) stays.
  if (done.length)
    await c.batch(done.map(([id, t]) => env.DB.prepare("DELETE FROM dirty_pages WHERE city_id = ?1 AND marked_at <= ?2").bind(id, t)));
  return { marks: marks.results.length, cleared: done.length, redone, left: open.length - redone, calls: c.summary() };
}

// A page with members, or, emptied, a pointer to the map at the place (live
// redirects there; a static file can only point).
function renderPage(p: City, users: PageUser[]) {
  const g = cityGeo(p)!;
  if (p.hackers <= 0) {
    const to = `/?at=${g.lat},${g.lon}`;
    return `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${to}"><link rel="canonical" href="${to}">`;
  }
  return renderCityPage({ ...p, lat: g.lat, lon: g.lon }, users);
}

// app/_lib/telegram.ts, with the bot API behind a mock.
const esc = (s: string) => s.replace(/[_*[\]()~`>#+\-=|{}.!\\]/g, "\\$&");
const userMessage = (username: string, city: City, socials: StoredSocial[] | null, tags: string[] | null) =>
  [
    `User: [${esc(username)}](https://news.ycombinator.com/user?id=${username})`,
    `City: [${esc(`${city.name}, ${city.country}`)}](https://meet.hn${cityPath(city).replace(/[)\\]/g, "\\$&")})`,
    socials?.length ? "Socials:" : undefined,
    ...(socials ?? []).map((s) => esc(`- ${s.url ?? s.value}`)),
    tags?.length ? "Interests:" : undefined,
    tags?.length ? tags.map(esc).join(", ") : undefined,
  ].filter((l): l is string => l !== undefined).join("\n");
const suspectsMessage = (city: City, suspects: { pageId: string; reason: string }[]) =>
  [`New page ${esc(city.name)}: possible duplicates`, ...suspects.map((s) => esc(`- ${s.pageId}: ${s.reason}`))].join("\n");
async function telegram(c: Ctx, text: string) {
  const res = await c.fetch(`${c.env.TELEGRAM_API}/sendMessage`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chat_id: "0", text, parse_mode: "MarkdownV2" }),
  });
  if (!res.ok) throw new Error("Failed to send Telegram message");
}

// --- test and build routes (never profiled) ---

// Every page's zoom as placeZoom over the whole map gives it (the live way).
async function allZooms(env: Env) {
  const { results } = await env.DB.prepare("SELECT id, lat, lon, hackers, zoom FROM pages WHERE lat IS NOT NULL").all<Spot>();
  const withMembers = results.filter((s) => s.hackers > 0);
  return results.map((s) => ({ ...s, want: placeZoom(s, withMembers) }));
}

// Recounts, recomputes every zoom, writes the map files and, with `render`,
// every page with members; with `reparse`, first parses every user's socials
// and interests again from their profile (after a seed). After a seed, and
// between measured runs.
export async function rebuild(r: { render?: boolean; reparse?: boolean }, env: Env) {
  if (r.reparse) {
    const { results: all } = await env.DB.prepare("SELECT username, about FROM users").all<{ username: string; about: string }>();
    const updates = all.map((u) => {
      const { socials, tags } = parseAbout(u.about);
      return env.DB.prepare("UPDATE users SET socials = ?2, tags = ?3 WHERE username = ?1").bind(u.username, JSON.stringify(socials), JSON.stringify(tags));
    });
    for (let i = 0; i < updates.length; i += 100) await env.DB.batch(updates.slice(i, i + 100));
  }
  await env.DB.prepare("UPDATE pages SET hackers = (SELECT count(*) FROM users WHERE city_id = pages.id)").run();
  const zs = await allZooms(env);
  const stale = zs.filter((z) => z.want !== z.zoom);
  for (let i = 0; i < stale.length; i += 100)
    await env.DB.batch(stale.slice(i, i + 100).map((z) => env.DB.prepare("UPDATE pages SET zoom = ? WHERE id = ?").bind(z.want, z.id)));
  // In the map's own order (app/_actions/getCities: by id), so markers stack as on live.
  const { results } = await env.DB.prepare("SELECT * FROM pages ORDER BY id").all<PageRow>();
  const pages = results.map(rowToCity);
  const now = Date.now();
  await env.PAGES.put(BASE, JSON.stringify({ updatedAt: now, places: pages.flatMap(toMapBase) } satisfies BaseFile), { httpMetadata: JSON_META });
  await env.DB.prepare("DELETE FROM map_added").run(); // all in the base file now
  await env.PAGES.put(COUNTS, JSON.stringify({ updatedAt: now, counts: Object.fromEntries(pages.filter((p) => p.hackers > 0).map((p) => [p.id, p.hackers])), added: [] } satisfies CountsFile), { httpMetadata: JSON_META });
  let rendered = 0;
  if (r.render) {
    const { results: users } = await env.DB.prepare("SELECT username, city_id, socials, tags FROM users ORDER BY updated_at").all<{ username: string; city_id: string; socials: string; tags: string }>();
    const byPage = new Map<string, PageUser[]>();
    for (const u of users) (byPage.get(u.city_id) ?? byPage.set(u.city_id, []).get(u.city_id)!).push({ username: u.username, socials: JSON.parse(u.socials), tags: JSON.parse(u.tags) });
    for (const p of pages) {
      if (p.hackers <= 0 || !cityGeo(p)) continue;
      await env.PAGES.put(cityPath(p).slice(1), renderPage(p, byPage.get(p.id) ?? []), { httpMetadata: PAGE_META });
      rendered++;
    }
  }
  return Response.json({ ok: true, zoomsFixed: stale.length, pages: pages.length, rendered });
}

// Test only: undo the measured sign-ups, back to the seeded state.
export async function resetTest(r: { pages: string[]; redirects: string[] }, env: Env) {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM users WHERE username LIKE 'proto-live-%'"),
    env.DB.prepare("DELETE FROM pages WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(r.pages)),
    env.DB.prepare("DELETE FROM redirects WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(r.redirects)),
    env.DB.prepare("DELETE FROM suspects"),
    env.DB.prepare("DELETE FROM dirty_pages"),
  ]);
  return rebuild({}, env);
}

// Test only (scripts/test-escape.ts): add users with the given profiles to a
// page, or remove them, recount it and render it to R2.
export async function putTestUsers(r: { cityId: string; add?: { username: string; about: string; updatedAt: number }[]; remove?: string[] }, env: Env) {
  await env.DB.batch([
    ...(r.add ?? []).map((u) => {
      const { socials, tags } = parseAbout(u.about);
      return env.DB.prepare("INSERT OR REPLACE INTO users (username, city_id, about, socials, tags, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)")
        .bind(u.username, r.cityId, u.about, JSON.stringify(socials), JSON.stringify(tags), u.updatedAt);
    }),
    env.DB.prepare("DELETE FROM users WHERE username IN (SELECT value FROM json_each(?))").bind(JSON.stringify(r.remove ?? [])),
    env.DB.prepare("UPDATE pages SET hackers = (SELECT count(*) FROM users WHERE city_id = pages.id) WHERE id = ?").bind(r.cityId),
  ]);
  return renderPageRequest({ id: r.cityId }, env);
}

// Test only: put a user on a page (the "move" cases start from there).
export async function putTestUser(u: { username: string; cityId: string }, env: Env) {
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO users (username, city_id, about, socials, tags, created_at, updated_at) VALUES (?1, ?2, '', 'null', 'null', ?3, ?3) ON CONFLICT(username) DO UPDATE SET city_id = ?2")
      .bind(u.username, u.cityId, now),
    env.DB.prepare("UPDATE pages SET hackers = hackers + 1 WHERE id = ?").bind(u.cityId),
  ]);
  return Response.json({ ok: true });
}

// Test only: is what the sign-ups kept up to date what a full rebuild would give?
// - every zoom stored equals placeZoom over the whole map;
// - counts.json equals the D1 counts; base.json + its added places hold every place with members;
// - for synthetic picks next to `sample` pages, the resolver fed the indexed
//   subset answers exactly as fed the whole directory.
export async function check(r: { sample?: number }, env: Env) {
  const zs = await allZooms(env);
  const zoomWrong = zs.filter((z) => z.hackers > 0 && z.want !== z.zoom).map((z) => z.id);
  const { results } = await env.DB.prepare("SELECT * FROM pages").all<PageRow>();
  const pages = results.map(rowToCity);
  const countsFile = (await (await env.PAGES.get(COUNTS))!.json()) as CountsFile;
  const counts = countsFile.counts;
  const countsWrong = pages.filter((p) => (counts[p.id] ?? 0) !== p.hackers).map((p) => p.id);
  const onMap = new Set<string>();
  for (const p of [...((await (await env.PAGES.get(BASE))!.json()) as BaseFile).places, ...countsFile.added]) onMap.add(p.id);
  const notOnMap = pages.filter((p) => p.hackers > 0 && p.lat !== undefined && !onMap.has(p.id)).map((p) => p.id);

  const all = new Known();
  all.addPages(results);
  const { results: reds } = await env.DB.prepare(REDIRECT_JOIN).all<any>();
  all.addRedirects(reds);
  const fullDir = all.dir();
  let compared = 0;
  const resolverDiffers: string[] = [];
  const sample = pages.filter((p) => p.lat !== undefined).slice(0, r.sample ?? 300);
  for (const p of sample)
    for (const variant of ["same-qid", "same-name"] as const) {
      const pick: Place = {
        id: `R${900000000 + compared}`, name: p.name, fullName: p.fullName ?? "", country: p.country, countryCode: p.countryCode?.toUpperCase(),
        state: p.state ?? null, lat: p.lat! + 0.02, lon: p.lon! + 0.02, bbox: p.bbox ?? null, placeType: p.placeType ?? null,
        wikidata: variant === "same-qid" ? (p.wikidata ?? null) : null,
      };
      const k = new Known();
      const [sp, sr] = await env.DB.batch(subset(env, pick));
      k.addPages(sp.results as PageRow[]);
      k.addRedirects(sr.results as any);
      const a = JSON.stringify(resolvePlace(pick, fullDir));
      const b = JSON.stringify(resolvePlace(pick, k.dir()));
      if (a !== b) resolverDiffers.push(`${p.id} ${variant}`);
      compared++;
    }
  const marked = (await env.DB.prepare("SELECT city_id FROM dirty_pages").all<{ city_id: string }>()).results.map((m) => m.city_id);
  return Response.json({ zoomWrong, countsWrong, notOnMap, resolverCompared: compared, resolverDiffers, marked });
}

// Test only: one piece of the sign-up per request, so each one's CPU can be
// profiled apart (scripts/bench-live.ts). Same code as signUpLive.
export async function bench(what: string, env: Env): Promise<Response> {
  const c = new Ctx(env, { dryWrites: true });
  switch (what) {
    case "empty":
      break;
    case "lookups": {
      const k = new Known();
      const [u, p, rd] = await c.batch(lookups(env, "nobody", ["R62422", "R62422"]));
      k.addPages(u.results as any);
      k.addPages(p.results as PageRow[]);
      k.addRedirects(rd.results as any);
      k.dir();
      break;
    }
    case "subset-fr": {
      const k = new Known();
      const [p, rd] = await c.batch(subset(env, { id: "R1", name: "Paris", fullName: "", countryCode: "FR", lat: 48.85, lon: 2.35, wikidata: "Q90" }));
      k.addPages(p.results as PageRow[]);
      k.addRedirects(rd.results as any);
      k.dir();
      break;
    }
    case "counts": {
      const file = (await (await c.get(COUNTS))!.json()) as CountsFile;
      file.counts.R62422 = (file.counts.R62422 ?? 0) + 1;
      file.updatedAt = Date.now();
      await c.put(COUNTS, JSON.stringify(file), JSON_META);
      break;
    }
    case "window-paris": {
      const [w] = await c.batch([windowQuery(env, { lat: 48.85, lon: 2.35 })]);
      zooms(w.results as Spot[], [{ spot: { id: "R1", lat: 48.9, lon: 2.4, hackers: 0, zoom: null }, delta: 1 }]);
      break;
    }
    // D1's own cost: per call, per statement, per row returned.
    case "d1-1":
      await c.batch([env.DB.prepare("SELECT 1")]);
      break;
    case "d1-1x5":
      await c.batch([1, 2, 3, 4, 5].map(() => env.DB.prepare("SELECT 1")));
      break;
    case "d1-2calls":
      await c.batch([env.DB.prepare("SELECT 1")]);
      await c.batch([env.DB.prepare("SELECT 1")]);
      break;
    case "d1-60pages":
      await c.batch([env.DB.prepare("SELECT * FROM pages LIMIT 60")]);
      break;
    case "d1-60ids":
      await c.batch([env.DB.prepare("SELECT id FROM pages LIMIT 60")]);
      break;
    case "d1-600ids":
      await c.batch([env.DB.prepare("SELECT id FROM pages LIMIT 600")]);
      break;
    case "d1-56users":
      await c.batch([env.DB.prepare("SELECT username, socials, tags FROM users WHERE city_id = 'R62422'")]);
      break;
    case "r2-get-counts":
      await (await c.get(COUNTS))!.json();
      break;
    case "fetch-1":
      await (await c.fetch(`${env.HN_API}/v0/user/nobody.json`)).text();
      break;
    case "render-56": {
      const [pg, us] = await c.batch([
        env.DB.prepare("SELECT * FROM pages WHERE id = 'R62422'"),
        env.DB.prepare("SELECT username, socials, tags FROM users WHERE city_id = 'R62422' ORDER BY updated_at"),
      ]);
      const p = rowToCity(pg.results[0] as PageRow);
      renderPage(p, (us.results as { username: string; socials: string; tags: string }[]).map((r) => ({ username: r.username, socials: JSON.parse(r.socials), tags: JSON.parse(r.tags) })));
      break;
    }
    default:
      return Response.json({ ok: false }, { status: 404 });
  }
  return Response.json({ ok: true, what, calls: c.summary() });
}
