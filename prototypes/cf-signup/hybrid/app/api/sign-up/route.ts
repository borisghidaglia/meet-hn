// POST /api/sign-up {username, formCity}: the whole sign-up, in one request
// (the live app/_actions/addUser.tsx, as a Route Handler the static site calls):
//   1. the HN profile and its meet.hn link, the plan, the link check (as live);
//   2. nothing to do if nothing changed (same page, same about);
//   3. the profile's limits (app/_hybrid/limits.ts);
//   4. the plan's writes (redirect rows, a new page, suspects), as live;
//   5. ONE transaction: the user, both counts, the limit, and a mark for every
//      file and call the sign-up owes (app/_hybrid/redo.ts);
//   6. each mark redone (pages rendered by this app and put on R2, the
//      counts patched, purges, the redirect list, Telegram) and deleted;
//   7. the reply: where to land. The browser then loads that page from R2.
// A mark left open (a crash, a purge that failed) is redone by a later call
// (maybeRedoStale) or the daily cron (/api/redo).

import { PutCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { decode } from "he";
import { revalidateTag } from "next/cache";
import { after } from "next/server";

import { getHnUser } from "@/app/_actions/common/hn";
import { DIRECTORY_TAG, getCities, saveCity } from "@/app/_db/City";
import { docClient } from "@/app/_db/Client";
import { getCityFromDb, getUserFromDb, signUpWrites } from "@/app/_db/Membership";
import { logSuspect } from "@/app/_db/Place";
import { City, FormCity, UserWithoutMetadata } from "@/app/_db/schema";
import { planSignUp, SignUpPlan } from "@/app/_db/signUpPlan";
import { cityPath } from "@/app/_lib/cityPath";
import { cityGeo } from "@/app/_lib/geo";
import { landingPath } from "@/app/_lib/landing";
import { mapPlaces } from "@/app/_lib/mapCity";
import { placeZoom } from "@/app/_lib/mapView";
import { noHnProfileMessage, noMeetHnLinkMessage, profileMismatchMessage } from "@/app/_lib/profileLink";
import { landsOn, redirectWrites } from "@/app/_lib/resolvePlace";
import { readJson, reply } from "@/app/_hybrid/http";
import { limitMessage, limitWrite, readLimit } from "@/app/_hybrid/limits";
import { isOsmBusy, OSM_BUSY_MESSAGE } from "@/app/_hybrid/osm";
import { Mark, markItem, MarkItem, maybeRedoStale, redoMarks, redoStale } from "@/app/_hybrid/redo";

export const dynamic = "force-dynamic";
export const maxDuration = 60; // the counts' retries can take ~22 s (Hobby allows 300)

const TABLE = () => process.env.DYNAMODB_TABLE!;
const fail = (message: string, status = 400) => reply({ success: false, message }, status);

export async function POST(req: Request) {
  const t0 = performance.now();
  const ms: Record<string, number> = {};
  const lap = (name: string) => (ms[name] = Math.round(performance.now() - t0));
  after(maybeRedoStale);

  const body = await readJson<{ username?: unknown; formCity?: FormCity }>(req);
  const username = body?.username;
  if (typeof username !== "string" || username === "") return fail("Username field is missing.");
  const formCity = body?.formCity;
  if (!formCity || typeof formCity !== "object" || typeof (formCity.pickId ?? formCity.id) !== "string") return fail("City not found.");

  // 1. As live (addUser.tsx), with the same messages.
  const hnUser = await getHnUser(username);
  lap("hn");
  if (!hnUser) return fail(noHnProfileMessage(username));
  const about = hnUser.about;
  if (!about?.trim()) return fail(noMeetHnLinkMessage(username, "empty"));
  const decodedAbout = decode(about);
  if (!decodedAbout.match(/meet\.hn\/city\/(\S+)<p>([\s\S]*?)---/) && !decodedAbout.match(/meet\.hn\/city\/([^\n]+)\s*\n?/))
    return fail(noMeetHnLinkMessage(username, "no link"));
  const parts = decodedAbout.match(/meet\.hn\/city\/([^<\s]+)/)?.[1]?.split("/");
  if (!parts) return fail("City info couldn't be parsed from the meet.hn link found in the user HN about section.");
  if (parts.length > 2)
    return fail("More than one '/' was found in the meet.hn link from the user HN about section. Please let @borisfyi know your city and username on twitter, or by email at hi@meet.hn");

  let plan: SignUpPlan | null;
  try {
    plan = await planSignUp(formCity.pickId ?? formCity.id);
  } catch (e) {
    if (isOsmBusy(e)) return fail(OSM_BUSY_MESSAGE, 429); // under 500: the form shows the message
    throw e;
  }
  lap("plan");
  if (!plan) return fail("This place couldn't be verified on OpenStreetMap. Please search for it again.");
  const city = plan.city;
  const accepted = new Set([plan.pageId, plan.pickId, plan.matchedPageId].filter(Boolean));
  if (parts[0] === undefined || !accepted.has(landsOn(parts[0], plan.dir)))
    return fail(profileMismatchMessage(parts[0] ?? "no place", { id: plan.pageId, name: city.name }, plan.dir));

  const user: UserWithoutMetadata = { username: hnUser.id, cityId: plan.pageId, about };
  const landing = landingPath(cityPath(city), user.username);

  // 2. A resubmit that changes nothing writes nothing.
  const existing = await getUserFromDb(user.username);
  if (existing?.cityId === plan.pageId && existing.about === about && !plan.create && !plan.redirect) {
    // A retry after a sign-up whose redo failed: finish that one first, so
    // the landing page holds it.
    const own = await redoStale(0, 20, user.username);
    return reply({ success: true, landing, unchanged: true, ...(own.redone.length ? { redone: own.redone } : {}), ms: { ...ms, total: lap("total") } });
  }

  // 3. Limits, before any write.
  const limit = await readLimit(user.username);
  const now = Date.now();
  const limited = limitMessage(limit, now);
  if (limited) return fail(limited, 429);
  lap("checks");

  // 4. The plan's own writes, as live (applyPlan).
  await applyPlan(plan, user.username);
  lap("plan writes");

  // 5. One transaction; on a lost race, read again and decide again.
  let saved: { kind: "added" | "moved" | "same"; from?: string; marks: MarkItem[] } | null = null;
  for (let attempt = 0; attempt < 4 && !saved; attempt++) {
    const [current, target] = await Promise.all([getUserFromDb(user.username), getCityFromDb(plan.pageId)]);
    const oldPage = current && current.cityId !== user.cityId ? await getCityFromDb(current.cityId) : undefined;
    const { items, result } = signUpWrites(TABLE(), user, current, oldPage, now);
    const marks = await marksFor(plan, user.username, result, target ?? city, oldPage);
    const markItems = marks.map((m, i) => markItem(m, now, i, user.username));
    items.push(limitWrite(user.username, limit, now));
    for (const m of markItems) items.push({ Put: { TableName: TABLE(), Item: m } });
    try {
      await docClient.send(new TransactWriteCommand({ TransactItems: items }));
      saved = { ...result, marks: markItems };
    } catch (e) {
      if ((e as { name?: string })?.name !== "TransactionCanceledException") throw e;
      const reasons = (e as { CancellationReasons?: { Code?: string }[] }).CancellationReasons ?? [];
      // The limit's row (just before the marks) changed: another tab got there first.
      if (reasons[items.length - markItems.length - 1]?.Code === "ConditionalCheckFailed") return fail(limitMessage(await readLimit(user.username), Date.now()) ?? "Please try again.", 429);
    }
  }
  if (!saved) return fail("The data kept changing while saving: please try again.", 503);
  lap("transaction");

  // The data the renders read: as live's updateTag, expired at once (the
  // renders below run in this request). The map list only matters to the
  // renders when a place appears or leaves (the previews' zoom).
  revalidateTag(encodeURIComponent(user.username), { expire: 0 });
  if (saved.kind !== "same" || plan.create) {
    revalidateTag("cities", zoomChange(saved) ? { expire: 0 } : "max");
    revalidateTag(DIRECTORY_TAG, { expire: 0 });
  }
  if (plan.redirect) revalidateTag("redirects", { expire: 0 });

  // 6. Every mark, in parallel.
  // Neighbours past the first INLINE are left marked, for the next calls'
  // stale pass: only their map zoom is behind, and the reply stays quick.
  let zoomOnly = 0;
  const inline = saved.marks.filter((m) => !(m.mark.kind === "page" && !m.mark.has && !m.mark.hasNot && ++zoomOnly > INLINE));
  const redone = await redoMarks(inline);
  lap("files");

  return reply({ success: true, landing, kind: saved.kind, redone, ms: { ...ms, total: lap("total") } });
}

// Pages marked for their zoom only (no user to check): their renders need the
// map's list as it is now.
const zoomChange = (s: { marks: MarkItem[] }) => s.marks.some((m) => m.mark.kind === "page" && m.mark.has === undefined && m.mark.hasNot === undefined);

// The marks of one sign-up: the page joined (listing them), the page left
// (no longer listing them), the pages whose preview zoom changes, the map's
// counts, the redirects, the messages.
async function marksFor(plan: SignUpPlan, username: string, result: { kind: string; from?: string }, target: City, oldPage: City | undefined): Promise<Mark[]> {
  const marks: Mark[] = [{ kind: "page", id: plan.pageId, has: username }];
  if (result.kind === "moved" && result.from) marks.push({ kind: "page", id: result.from, hasNot: username });
  if (result.kind !== "same" || plan.create) {
    marks.push({ kind: "counts", ids: [plan.pageId, ...(result.kind === "moved" && result.from ? [result.from] : [])] });
    const appears = result.kind !== "same" && (target.hackers ?? 0) === 0 ? target : undefined;
    const leaves = result.kind === "moved" && oldPage && (oldPage.hackers ?? 0) === 1 ? oldPage : undefined;
    for (const id of await zoomNeighbours(appears, leaves, [plan.pageId, result.from]))
      marks.push({ kind: "page", id });
  }
  if (plan.redirect) for (const w of redirectWrites(plan.redirect.from, plan.redirect.to, plan.dir.redirectMap)) marks.push({ kind: "redirect", from: w.from, to: w.to });
  else if (plan.resolution === "redirect") marks.push({ kind: "redirect", from: plan.pickId, to: plan.pageId }); // its list item, in case it was lost
  marks.push({ kind: "notify", username, cityId: plan.pageId });
  if (plan.create && plan.suspects.length) marks.push({ kind: "suspects", cityId: plan.pageId, suspects: plan.suspects });
  return marks;
}

// The pages with members whose map-preview zoom (placeZoom, among the places
// on the map) changes when `appears` gains its first member or `leaves` loses
// its last. Only places near them can change (placeZoom is capped at CITY_ZOOM
// beyond ~1.1°), so only those are compared. A transaction holds 100 items.
const WINDOW = 1.2;
const NEIGHBOURS = 30; // marked at most (one transaction holds 100 items)
const INLINE = 8; // of those, redone in the sign-up's own request
async function zoomNeighbours(appears: City | undefined, leaves: City | undefined, skip: (string | undefined)[]) {
  if (!appears && !leaves) return [];
  const cities = await getCities(); // the map's list (places with members), before this sign-up
  const spots = [appears, leaves].flatMap((c) => (c ? [cityGeo(c)] : [])).filter((g) => g && Number.isFinite(g.lat) && Number.isFinite(g.lon)) as { lat: number; lon: number }[];
  const others = cities.filter((c) => c.id !== appears?.id && c.id !== leaves?.id);
  const before = mapPlaces([...others, ...(leaves ? [leaves] : [])]);
  const after = mapPlaces([...others, ...(appears ? [appears] : [])]);
  const changed: string[] = [];
  for (const c of others) {
    if (skip.includes(c.id)) continue;
    const g = cityGeo(c);
    if (!g || !spots.some((s) => Math.abs(s.lat - g.lat) < WINDOW && Math.abs(s.lon - g.lon) < WINDOW)) continue;
    if (placeZoom(g, before) !== placeZoom(g, after)) changed.push(c.id);
  }
  if (changed.length > 80) console.error(`zoom: ${changed.length} pages change, 80 marked`);
  return changed.slice(0, NEIGHBOURS);
}

// As live's applyPlan, with the tags expired by the caller (updateTag is for
// Server Actions only) and the suspects' message left to its mark.
async function applyPlan(plan: SignUpPlan, username: string) {
  if (plan.redirect)
    for (const w of redirectWrites(plan.redirect.from, plan.redirect.to, plan.dir.redirectMap))
      await docClient.send(new PutCommand({ TableName: TABLE(), Item: { entityType: "REDIRECT", entityId: w.from, to: w.to, reason: plan.redirect.reason, createdAt: Date.now() } }));
  const exists = await getCityFromDb(plan.city.id);
  if (plan.create || !exists) {
    await saveCity({ ...plan.city, createdAt: plan.city.createdAt ?? Date.now() }).catch((e) => {
      if (e?.name !== "ConditionalCheckFailedException") throw e; // created meanwhile
    });
    if (plan.create) for (const s of plan.suspects) await logSuspect(plan.pickId, s.pageId, s.reason, username);
  }
}
