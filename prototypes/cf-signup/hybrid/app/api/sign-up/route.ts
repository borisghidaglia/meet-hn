// POST /api/sign-up {username, formCity}: a join, a move or an edit, in one
// request (the live app/_actions/addUser.tsx, as a Route Handler the static
// site calls):
//   1. the HN profile and its meet.hn link, the plan, the link check (as live);
//   2. nothing to write if nothing changed (same page, same about): the
//      user's city is published anyway if it still owes them something;
//   3. the profile's limit (app/_hybrid/limits.ts);
//   4. the plan's writes (redirect rows, a new page, suspects), as live;
//   5. ONE all-or-nothing write: the user, both counts, the limit, and a note
//      for each thing the change owes (app/_hybrid/notes.ts);
//   6. the cities it changed published (app/_hybrid/publish.ts); a redirect;
//   7. the reply: where to land (the browser then loads that page from R2),
//      or, if a page couldn't be updated, a message: the change is saved and
//      its notes wait for the sweep;
//   8. after the reply: the neighbours whose map zoom changed, the Telegram
//      messages, and the sweep for notes other requests left (sweep.ts).

import { PutCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { decode } from "he";
import { revalidateTag } from "next/cache";
import { after } from "next/server";

import { getHnUser } from "@/app/_actions/common/hn";
import { DIRECTORY_TAG, saveCity } from "@/app/_db/City";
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
import { alert } from "@/app/_hybrid/alerts";
import { readJson, reply } from "@/app/_hybrid/http";
import { limitMessage, limitWrite, readLimit } from "@/app/_hybrid/limits";
import { Mark, MarkItem, noteItem } from "@/app/_hybrid/notes";
import { isOsmBusy, OSM_BUSY_MESSAGE } from "@/app/_hybrid/osm";
import { mapListNow, NOT_PUBLISHED, publishCities, reportFailed } from "@/app/_hybrid/publish";
import { finishOneOffs, maybeSweep } from "@/app/_hybrid/sweep";

export const dynamic = "force-dynamic";
export const maxDuration = 60; // sweep.ts STALE_MS assumes it

const TABLE = () => process.env.DYNAMODB_TABLE!;
const fail = (message: string, status = 400) => reply({ success: false, message }, status);

export async function POST(req: Request) {
  const t0 = performance.now();
  const ms: Record<string, number> = {};
  const lap = (name: string) => (ms[name] = Math.round(performance.now() - t0));
  after(maybeSweep);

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

  // 2. A resubmit that changes nothing writes nothing. Its city is published
  //    if it still owes something (a retry after a publish that gave up), so
  //    the landing page holds the user.
  const existing = await getUserFromDb(user.username);
  if (existing?.cityId === plan.pageId && existing.about === about && !plan.create && !plan.redirect) {
    const [p] = await publishCities([existing.cityId]);
    lap("total");
    if (!p!.ok) {
      await reportFailed([p!], user.username);
      return reply({ success: false, published: false, message: NOT_PUBLISHED, ms });
    }
    return reply({ success: true, landing, unchanged: true, published: [p], ms });
  }

  // 3. The limit, before any write.
  const limit = await readLimit(user.username);
  const now = Date.now();
  const limited = limitMessage(limit, now);
  if (limited) return fail(limited, 429);
  lap("checks");

  // 4. The plan's own writes, as live (applyPlan).
  await applyPlan(plan, user.username);
  lap("plan writes");

  // 5. One all-or-nothing write; on a lost race, read again and decide again.
  const map = await mapListNow().catch((e) => (console.error("map files", e), null)); // for the zoom neighbours
  let saved: { kind: "added" | "moved" | "same"; from?: string; notes: MarkItem[]; floor: boolean } | null = null;
  for (let attempt = 0; attempt < 4 && !saved; attempt++) {
    const [current, target] = await Promise.all([getUserFromDb(user.username), getCityFromDb(plan.pageId)]);
    const oldPage = current && current.cityId !== user.cityId ? await getCityFromDb(current.cityId) : undefined;
    const { items, result } = signUpWrites(TABLE(), user, current, oldPage, now);
    const notes = notesFor(plan, user.username, result, target ?? city, oldPage, map).map((m, i) => noteItem(m, now, i, user.username));
    items.push(limitWrite(user.username, limit, now));
    for (const n of notes) items.push({ Put: { TableName: TABLE(), Item: n } });
    try {
      await docClient.send(new TransactWriteCommand({ TransactItems: items }));
      // A move from a page whose count was already 0: the move goes through,
      // the count stays at 0 (signUpWrites leaves the -1 out), and the old
      // page's publish sets its count from its rows.
      saved = { ...result, notes, floor: result.kind === "moved" && !!oldPage && (oldPage.hackers ?? 0) <= 0 };
    } catch (e) {
      if ((e as { name?: string })?.name !== "TransactionCanceledException") throw e;
      const reasons = (e as { CancellationReasons?: { Code?: string }[] }).CancellationReasons ?? [];
      // The limit's row (just before the notes) changed: another tab got there first.
      if (reasons[items.length - notes.length - 1]?.Code === "ConditionalCheckFailed") return fail(limitMessage(await readLimit(user.username), Date.now()) ?? "Please try again.", 429);
    }
  }
  if (!saved) return fail("The data kept changing while saving: please try again.", 503);
  lap("transaction");
  if (saved.floor && saved.from) await alert({ kind: "floor", cityId: saved.from, username: user.username });

  // The form's lookups read through Next's data cache (api/lookup).
  revalidateTag(encodeURIComponent(user.username), { expire: 0 });
  if (saved.kind !== "same" || plan.create) {
    revalidateTag("cities", { expire: 0 });
    revalidateTag(DIRECTORY_TAG, { expire: 0 });
  }
  if (plan.redirect) revalidateTag("redirects", { expire: 0 });

  // 6. The cities it changed, with the user's change as just saved.
  const own = { username: user.username, row: { ...user, updatedAt: now }, now };
  const mine = [plan.pageId, ...(saved.from && saved.from !== plan.pageId ? [saved.from] : [])];
  const published = await publishCities(mine, own);
  const redirects = await finishOneOffs(saved.notes.filter((n) => n.mark.kind === "redirect"));
  lap("published");

  // 8. After the reply.
  const later = saved.notes.filter((n) => n.mark.kind === "notify" || n.mark.kind === "suspects");
  const neighbours = saved.notes.flatMap((n) => (n.mark.kind === "page" && !n.mark.username ? [n.mark.id] : []));
  after(async () => {
    if (neighbours.length) await publishCities(neighbours); // after the cities above: they read the counts those wrote
    await finishOneOffs(later);
  });

  const failed = published.filter((p) => !p.ok);
  if (failed.length) {
    await reportFailed(failed, user.username);
    // Only the page they land on decides what they see.
    if (failed.some((p) => p.cityId === plan.pageId)) return reply({ success: false, published: false, message: NOT_PUBLISHED, ms });
  }
  return reply({ success: true, landing, kind: saved.kind, published, redirects, neighbours: neighbours.length, ms });
}

// The notes of one change: the page joined and the page left (each to set
// this user's entry from their row), the pages whose map zoom changes, the
// redirects, the messages.
function notesFor(plan: SignUpPlan, username: string, result: { kind: string; from?: string }, target: City, oldPage: City | undefined, map: Awaited<ReturnType<typeof mapListNow>> | null): Mark[] {
  const notes: Mark[] = [{ kind: "page", id: plan.pageId, username }];
  if (result.kind === "moved" && result.from) notes.push({ kind: "page", id: result.from, username });
  if ((result.kind !== "same" || plan.create) && map) {
    const appears = result.kind !== "same" && (target.hackers ?? 0) === 0 ? target : undefined;
    const leaves = result.kind === "moved" && oldPage && (oldPage.hackers ?? 0) === 1 ? oldPage : undefined;
    for (const id of zoomNeighbours(map, appears, leaves, [plan.pageId, result.from])) notes.push({ kind: "page", id });
  }
  if (plan.redirect) for (const w of redirectWrites(plan.redirect.from, plan.redirect.to, plan.dir.redirectMap)) notes.push({ kind: "redirect", from: w.from, to: w.to });
  else if (plan.resolution === "redirect") notes.push({ kind: "redirect", from: plan.pickId, to: plan.pageId }); // its list item, in case it was lost
  notes.push({ kind: "notify", username, cityId: plan.pageId });
  if (plan.create && plan.suspects.length) notes.push({ kind: "suspects", cityId: plan.pageId, suspects: plan.suspects });
  return notes;
}

// The pages with members whose map-preview zoom (placeZoom, among the places
// on the map) changes when `appears` gains its first member or `leaves` loses
// its last, from the map's own files. Only places near them can change
// (placeZoom is capped at CITY_ZOOM beyond ~1.1°), so only those are compared.
// A transaction holds 100 items: at most NEIGHBOURS are noted.
const WINDOW = 1.2;
const NEIGHBOURS = 60;
function zoomNeighbours(map: NonNullable<Awaited<ReturnType<typeof mapListNow>>>, appears: City | undefined, leaves: City | undefined, skip: (string | undefined)[]) {
  if (!appears && !leaves) return [];
  const spots = [appears, leaves].flatMap((c) => (c ? [cityGeo(c)] : [])).filter((g) => g && Number.isFinite(g.lat) && Number.isFinite(g.lon)) as { lat: number; lon: number }[];
  const others = map.filter((c) => c.id !== appears?.id && c.id !== leaves?.id);
  const before = mapPlaces([...others, ...(leaves ? [leaves] : [])]);
  const after = mapPlaces([...others, ...(appears ? [appears] : [])]);
  const changed: string[] = [];
  for (const c of others) {
    if (skip.includes(c.id)) continue;
    const g = cityGeo(c);
    if (!g || !spots.some((s) => Math.abs(s.lat - g.lat) < WINDOW && Math.abs(s.lon - g.lon) < WINDOW)) continue;
    if (placeZoom(g, before) !== placeZoom(g, after)) changed.push(c.id);
  }
  if (changed.length > NEIGHBOURS) console.error(`zoom: ${changed.length} pages change, ${NEIGHBOURS} noted`);
  return changed.slice(0, NEIGHBOURS);
}

// As live's applyPlan, with the tags expired by the caller (updateTag is for
// Server Actions only) and the suspects' message left to its note.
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
