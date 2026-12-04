import "server-only";

// "Redo this file": the one step every path uses (the sign-up for its own
// marks, any later API call for marks left open, the daily cron, a deploy).
// A sign-up saves its marks in the same DynamoDB transaction as the user, so
// what it changed is never forgotten; each mark is deleted only once its file
// is on R2 AND purged (or its message sent), on condition it is still the
// mark that was read. Redoing is always safe: a page is rendered from the
// table as it is now, the counts set to the values read now, a redirect or a
// message is one idempotent call (a repeated message is the worst case).

import fs from "node:fs";
import path from "node:path";

import { DeleteCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { revalidateTag } from "next/cache";

import { docClient } from "@/app/_db/Client";
import { getCityFromDb, getUserFromDb } from "@/app/_db/Membership";
import { cityPath } from "@/app/_lib/cityPath";
import { escapeCharsForTelegramAPI, notifySuspects, notifyUserAddition, sendMessage } from "@/app/_lib/telegram";

import { BASE, COUNTS, CountsFile, patchCounts } from "./mapFiles";
import * as store from "./store";

const TABLE = () => process.env.DYNAMODB_TABLE!;

export type Mark =
  | { kind: "page"; id: string; has?: string; hasNot?: string } // has/hasNot: a user who must (not) be listed
  | { kind: "counts"; ids: string[] }
  | { kind: "redirect"; from: string; to: string }
  | { kind: "notify"; username: string; cityId: string }
  | { kind: "suspects"; cityId: string; suspects: { pageId: string; reason: string }[] };
export type MarkItem = { entityType: "MARK"; entityId: string; markedAt: number; by: string; mark: Mark }; // by: the profile whose sign-up owes it

export const markItem = (mark: Mark, now: number, seq: number, username: string): MarkItem => ({
  entityType: "MARK",
  entityId: `${mark.kind}#${"id" in mark ? mark.id : ""}#${now}#${username}#${seq}`,
  markedAt: now,
  by: username,
  mark,
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// --- pages ---

// A city page as Next serves it, one file per request the browser makes: the
// HTML, the router's navigation (RSC: 1) and its four prefetch segments (as
// the build lists them in each page's .meta; hybrid/deploy.ts checks).
const SEGMENTS = ["/_tree", "/_full", "/_index", "/!KG5vdC1yb290KQ/city/$d$id/$oc$name/__PAGE__"];
const HTML = { contentType: "text/html; charset=utf-8", cacheControl: "public, max-age=0, must-revalidate" };
const RSC = { contentType: "text/x-component", cacheControl: "public, max-age=0, must-revalidate" };
export const pageFiles = (key: string) => [
  { key: `${key}.html`, headers: {} as Record<string, string>, meta: HTML },
  { key: `${key}.rsc`, headers: { rsc: "1" }, meta: RSC },
  ...SEGMENTS.map((s) => ({
    key: `${key}.segments${s}.segment.rsc`,
    headers: { rsc: "1", "next-router-prefetch": "1", "next-router-segment-prefetch": s },
    meta: RSC,
  })),
];

// This app's own page (proxy.ts lets only the secret through).
// - The HTML request is an on-demand revalidation (Next's
//   x-prerender-revalidate, with the build's key): Next renders the page anew,
//   reading the table rather than its data cache, stores it, and answers with
//   it. revalidateTag can't do this here: in a Route Handler it is applied
//   only after the response. The navigation and segment requests that follow
//   are answered from that stored render.
// - Next answers a navigation request only with its ?_rsc= value (a hash of
//   the router's headers, so one per variant whatever the page): learnt from
//   its redirect the first time, then sent directly.
let bypassKey: string | undefined;
const bypass = () =>
  (bypassKey ??= process.env.PRERENDER_BYPASS ?? JSON.parse(fs.readFileSync(path.join(process.cwd(), ".next/prerender-manifest.json"), "utf8")).preview.previewModeId as string);
const rscParam = new Map<string, string>();
async function self(urlPath: string, headers: Record<string, string>) {
  const variant = JSON.stringify(headers);
  const get = (search: string) =>
    fetch(`${process.env.SELF_URL}${urlPath}${search}`, {
      headers: { ...headers, "x-render-secret": process.env.RENDER_SECRET!, ...(headers.rsc ? {} : { "x-prerender-revalidate": bypass() }) },
      redirect: "manual",
      cache: "no-store",
    });
  if (!headers.rsc) return get("");
  const known = rscParam.get(variant);
  if (known !== undefined) return get(known);
  const r = await get("");
  const to = r.status === 307 ? r.headers.get("location") : null;
  const search = to?.startsWith(`${urlPath}?_rsc`) ? to.slice(urlPath.length) : null;
  if (search === null) return r;
  rscParam.set(variant, search);
  return get(search);
}

// The site's host (meet.hn; the test: meethn-test.0m.studio). A page is
// purged by the URL visitors ask for, not the key it is rewritten to
// [checked on the test zone, 2026-11-25: only the first refreshes it].
const site = () => process.env.SITE_HOST ?? "meet.hn";
const pageUrls = (urlPath: string) => [`https://${site()}${urlPath}`];
const purge = async (body: { files: string[] }) => {
  if (!process.env.PURGE_API) return; // local: no cache in front
  if (!body.files.every((f) => f.startsWith(`https://${site()}/`))) throw new Error("purge: not this site's URL");
  const r = await fetch(process.env.PURGE_API, {
    method: "POST",
    headers: { "content-type": "application/json", ...(process.env.PURGE_TOKEN ? { authorization: `Bearer ${process.env.PURGE_TOKEN}` } : {}) },
    body: JSON.stringify(body),
    cache: "no-store",
  });
  if (!r.ok) throw new Error(`purge: ${r.status}`);
};

const rows = (s: string) => (s.match(/data-hn-user=\\?"/g) ?? []).length;
const lists = (s: string, u: string) => s.includes(`data-hn-user="${u}"`) || s.includes(`"data-hn-user":"${u}"`);

export type PageResult = { tries: number; files: number; ms: number; drift?: true; emptied?: true };

export async function redoPage(m: Extract<Mark, { kind: "page" }>): Promise<PageResult> {
  const t0 = performance.now();
  for (let tries = 1; tries <= 6; tries++) {
    const city = await getCityFromDb(m.id); // consistent: the count as it is now
    if (!city) return { tries, files: 0, ms: performance.now() - t0 }; // no page any more
    const urlPath = cityPath(city);
    const files = pageFiles(decodeURIComponent(urlPath).slice(1));
    // 1. Each file's ETag, before the render: a write after it is refused.
    const etags = await Promise.all(files.map((f) => store.head(f.key)));
    // 2. Render anew (self). Its data cache entries are also expired, for
    //    the other readers (applied after this request).
    revalidateTag(encodeURIComponent(city.id), { expire: 0 });
    revalidateTag(`${encodeURIComponent(city.id)}-users`, { expire: 0 });
    const html = await self(urlPath, {});
    if (html.status >= 300 && html.status < 400) {
      // Nobody here any more: the map at the place (as live redirects there).
      const to = html.headers.get("location")!.split(", ")[0]!; // Next sends it twice: fetch joins them
      const refresh = `<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><meta http-equiv="refresh" content="0;url=${to.replace(/"/g, "&quot;")}"><link rel="canonical" href="${to.replace(/"/g, "&quot;")}">`;
      // The HTML first, on its ETag: that write is the lock (a newer render
      // wins it and this redo starts again); the rest go after it.
      if (!(await store.put(files[0]!.key, refresh, HTML, etags[0]!))) continue;
      await Promise.all(files.slice(1).map((f, i) => (etags[i + 1] ? store.del(f.key) : undefined)));
      await purge({ files: pageUrls(urlPath) });
      return { tries, files: files.length, ms: performance.now() - t0, emptied: true };
    }
    if (!html.ok) throw new Error(`render ${urlPath}: ${html.status}`);
    const bodies: string[] = [await html.text(), ...(await Promise.all(files.slice(1).map(async (f) => {
      const r = await self(urlPath, f.headers);
      if (!r.ok) throw new Error(`render ${f.key}: ${r.status}`);
      return r.text();
    })))];
    // 3. The render must hold the change it is for (the member index can lag
    //    behind the table, and a render already running can be handed out):
    //    the user listed or not, in the HTML, the navigation and the page segment.
    const [htmlBody, rscBody] = bodies as [string, string];
    const pageSeg = bodies[files.length - 1]!;
    const ok = [htmlBody, rscBody, pageSeg].every((b) => (!m.has || lists(b, m.has)) && (!m.hasNot || !lists(b, m.hasNot)));
    // The rows against the count read now: retried, but not required (a
    // count that drifted from its rows would otherwise never let go).
    const drift = rows(htmlBody) !== (city.hackers ?? 0);
    if (!ok || (drift && tries < 3)) {
      await sleep(150 * tries);
      continue;
    }
    // 4. Write, each file on condition it is still the one read in step 1.
    const written = await Promise.all(files.map((f, i) => store.put(f.key, bodies[i]!, f.meta, etags[i]!)));
    if (written.includes(false)) continue; // a newer write won: redo from fresh data
    // 5. Purge the page's URL. Only its HTML is purged: Cloudflare's Free plan
    //    allows 5 prefix purges a minute, and the navigation files can't be
    //    named as URLs; they keep a one-minute edge TTL instead (DESIGN.md).
    await purge({ files: pageUrls(urlPath) });
    return { tries, files: files.length, ms: performance.now() - t0, ...(drift ? { drift: true as const } : {}) };
  }
  throw new Error(`page ${m.id}: not settled`);
}

// --- the map's counts ---

let baseIds: Set<string> | null = null; // changes with a deploy only (a new instance)
// `read`: the pages to set, read after the file (each sign-up its own two;
// the cron every page, in one query).
export async function redoCounts(read: () => Promise<Parameters<typeof patchCounts>[2]>) {
  const t0 = performance.now();
  if (!baseIds) {
    const base = await store.get(BASE);
    if (!base) throw new Error("no map/base.json");
    baseIds = new Set((JSON.parse(base.text) as { places: { id: string }[] }).places.map((p) => p.id));
  }
  for (let tries = 1; tries <= 10; tries++) {
    const cur = await store.get(COUNTS); // first: the counts are read after it
    const pages = await read();
    const next = patchCounts(cur ? (JSON.parse(cur.text) as CountsFile) : { updatedAt: 0, counts: {}, added: [] }, (id) => baseIds!.has(id), pages);
    if (await store.put(COUNTS, JSON.stringify(next), { contentType: "application/json", cacheControl: "public, max-age=0, must-revalidate" }, cur?.etag ?? null)) {
      await purge({ files: [`https://${site()}/${COUNTS}`] });
      return { tries, ms: performance.now() - t0 };
    }
    // Another sign-up wrote it first (R2 also takes one write a second per
    // file): wait a random while, then patch the newer file.
    await sleep(200 + Math.random() * Math.min(800 * tries, 2000)); // ≤ 22 s in all
  }
  throw new Error("counts: not settled");
}

// --- the rest ---

// A page id that merged into another: one hop to the page it is now. Live,
// a Bulk Redirect (LISTS_API); without one (the test), a file at the old
// URL's key that points there.
async function redoRedirect(from: string, to: string) {
  const target = await getCityFromDb(to);
  if (!target) return;
  if (!process.env.LISTS_API) {
    const key = `city/${from}.html`;
    const href = cityPath(target).replace(/"/g, "&quot;");
    const body = `<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><meta http-equiv="refresh" content="0;url=${href}"><link rel="canonical" href="${href}">`;
    for (let tries = 1; tries <= 5; tries++) {
      if (await store.put(key, body, HTML, await store.head(key))) return purge({ files: pageUrls(`/city/${encodeURIComponent(from)}`) });
      await sleep(300 * tries);
    }
    throw new Error(`redirect ${from}: not settled`);
  }
  const r = await fetch(process.env.LISTS_API!, {
    method: "POST", headers: { "content-type": "application/json" }, cache: "no-store",
    body: JSON.stringify([{ redirect: { source_url: `meet.hn/city/${encodeURIComponent(from)}`, target_url: `https://meet.hn${cityPath(target)}`, status_code: 301 } }]),
  });
  if (!r.ok) throw new Error(`redirect list: ${r.status}`);
}

export async function redoMark(m: Mark): Promise<unknown> {
  switch (m.kind) {
    case "page": return redoPage(m);
    case "counts": return redoCounts(async () => (await Promise.all(m.ids.map((id) => getCityFromDb(id)))).filter((p) => p !== undefined));
    case "redirect": return redoRedirect(m.from, m.to);
    case "notify": {
      const [user, city] = await Promise.all([getUserFromDb(m.username), getCityFromDb(m.cityId)]);
      if (user && city) await notifyUserAddition(user, city);
      return;
    }
    case "suspects": {
      const city = await getCityFromDb(m.cityId);
      if (city) await notifySuspects(city, m.suspects);
      return;
    }
  }
}

const done = (item: MarkItem) =>
  docClient
    .send(new DeleteCommand({
      TableName: TABLE(), Key: { entityType: "MARK", entityId: item.entityId },
      ConditionExpression: "markedAt = :t", ExpressionAttributeValues: { ":t": item.markedAt },
    }))
    .catch((e) => { if (e?.name !== "ConditionalCheckFailedException") throw e; });

// Each mark redone, then deleted; a failure leaves it for the next call.
export async function redoMarks(items: MarkItem[]) {
  return Promise.all(items.map(async (item) => {
    const t0 = performance.now();
    try {
      const r = await redoMark(item.mark);
      await done(item);
      return { mark: item.mark.kind, ...("id" in item.mark ? { id: item.mark.id } : {}), ok: true, ms: Math.round(performance.now() - t0), ...(r && typeof r === "object" ? r : {}) };
    } catch (e) {
      console.error("redo", item.entityId, e);
      return { mark: item.mark.kind, ...("id" in item.mark ? { id: item.mark.id } : {}), ok: false, ms: Math.round(performance.now() - t0), error: String(e) };
    }
  }));
}

// Marks left open (a sign-up cut short, a purge that failed): older than
// `olderThanMs` (or one profile's, any age: its resubmit), oldest first,
// claimed for 60 s so two calls don't redo the same one. Each claim counts an
// attempt; a mark that failed MAX_ATTEMPTS times is set aside (one Telegram
// alert) so it can't hold up the others. The daily cron lists those.
const MAX_ATTEMPTS = 5;
type OpenMark = MarkItem & { claimedUntil?: number; attempts?: number };
export async function redoStale(olderThanMs: number, max: number, username?: string) {
  const now = Date.now();
  const items: OpenMark[] = [];
  let start: Record<string, unknown> | undefined;
  do {
    const r = await docClient.send(new QueryCommand({
      TableName: TABLE(), KeyConditionExpression: "entityType = :m", ExclusiveStartKey: start,
      FilterExpression: username ? "#by = :u" : "markedAt < :cut", ...(username ? { ExpressionAttributeNames: { "#by": "by" } } : {}),
      ExpressionAttributeValues: { ":m": "MARK", ...(username ? { ":u": username } : { ":cut": now - olderThanMs }) },
    }));
    items.push(...((r.Items ?? []) as OpenMark[]));
    start = r.LastEvaluatedKey;
  } while (start);
  const live = items.filter((i) => (i.attempts ?? 0) < MAX_ATTEMPTS).sort((a, b) => a.markedAt - b.markedAt);
  const claimed: MarkItem[] = [];
  for (const item of live) {
    if (claimed.length >= max) break;
    try {
      const r = await docClient.send(new UpdateCommand({
        TableName: TABLE(), Key: { entityType: "MARK", entityId: item.entityId }, UpdateExpression: "SET claimedUntil = :until ADD attempts :one",
        ConditionExpression: "markedAt = :t AND (attribute_not_exists(claimedUntil) OR claimedUntil < :now)",
        ExpressionAttributeValues: { ":until": now + 60_000, ":t": item.markedAt, ":now": now, ":one": 1 }, ReturnValues: "ALL_NEW",
      }));
      claimed.push(item);
      if (r.Attributes?.attempts === MAX_ATTEMPTS) deadAlert(item);
    } catch (e) {
      if ((e as { name?: string })?.name !== "ConditionalCheckFailedException") throw e;
    }
  }
  return { open: items.length, dead: items.length - live.length, redone: claimed.length ? await redoMarks(claimed) : [] };
}

// Its last try: tell the admin chat (only the kind and page, no profile).
const deadAlert = (item: MarkItem) =>
  sendMessage(process.env.TELEGRAM_CHAT_ID!, escapeCharsForTelegramAPI(`meet.hn: a "${item.mark.kind}" redo${"id" in item.mark ? ` for page ${item.mark.id}` : ""} failed ${MAX_ATTEMPTS} times; set aside.`))
    .catch((e) => console.error("dead mark alert", e));

// From any API call, after its response (next/server after()): at most once a
// minute per instance, so a mark left open waits minutes, not a day.
let lastStale = 0;
export function maybeRedoStale() {
  if (Date.now() - lastStale < 60_000) return;
  lastStale = Date.now();
  return redoStale(60_000, 3).catch((e) => console.error("redoStale", e));
}
