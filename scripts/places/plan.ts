// Pure planners for the November 2026 place cleanup (docs/adr/0002). Each
// turns a table's items into the writes of scripts/cityOps.ts (journaled,
// with a rollback); scripts/places/cleanup.ts runs them. Nothing here talks to
// DynamoDB, so tests can run every step on fixtures.
//
// No step moves anyone to a different place: users only follow their page to
// the OSM id of the same place (decision 12), or a page into the page that
// shares its Wikidata item (decision 9).

import { Details, parentsOf } from "../../app/_lib/nominatim";
import { redirectWrites } from "../../app/_lib/resolvePlace";
import type { Item, Ops } from "../cityOps";

export const OSM_ID = /^[NWR]\d+$/;
export type { Details };

export type OldIdTarget = {
  to: string;
  oldName: string;
  create?: Record<string, unknown>; // the new page's fields, when no page has `to` yet
  mergeInto?: string;
};
export type MissingRedirect = { to: string; why: string };
export type WikidataMerge = { from: string; to: string; wikidata: string; name: string };
const empty = (): Ops => ({ cityPuts: [], redirectPuts: [], userMoves: [], cityDeletes: [] });

function index(items: Item[]) {
  const cities = new Map<string, Item>();
  const redirectItems = new Map<string, Item>();
  const users: Item[] = [];
  for (const i of items) {
    if (i.entityType === "CITY") cities.set(i.entityId, i);
    else if (i.entityType === "REDIRECT") redirectItems.set(i.entityId, i);
    else if (i.entityType === "USER") users.push(i);
  }
  const redirects = new Map([...redirectItems].map(([k, v]) => [k, v.to as string]));
  return { cities, redirectItems, redirects, users };
}

const mergeLinks = (...pages: (Item | undefined)[]) => {
  const links = new Map<string, unknown>();
  for (const p of pages) for (const l of (p?.communityLinks as { link: string }[] | undefined) ?? []) links.set(l.link, l);
  return links.size ? { communityLinks: [...links.values()] } : {};
};

// Moves page `from` into page `to` (which `toItem` becomes): users, every
// redirect that landed on `from`, and `from` itself as a redirect.
function moveInto(ops: Ops, ix: ReturnType<typeof index>, from: Item, to: string, reason: string, now: number) {
  for (const w of redirectWrites(from.entityId, to, ix.redirects)) {
    ops.redirectPuts.push({
      item: { entityType: "REDIRECT", entityId: w.from, to: w.to, reason, createdAt: now },
      before: ix.redirectItems.get(w.from) ?? null,
    });
    ix.redirects.set(w.from, w.to);
  }
  for (const u of ix.users)
    if (u.cityId === from.entityId) ops.userMoves.push({ username: u.entityId, from: from.entityId, to });
  ops.cityDeletes.push({ before: from });
}

// 1. Every page still on a pre-OSM id becomes the OSM page of the same place:
// created (keeping the name its users picked) or merged into the existing one.
export function planOldIds(items: Item[], targets: Record<string, OldIdTarget>, now = Date.now()): Ops {
  const ix = index(items);
  const ops = empty();
  const groups = new Map<string, Item[]>();
  for (const [old, t] of Object.entries(targets)) {
    const page = ix.cities.get(old);
    if (!page) continue; // converted already (or gone): nothing to do
    if (OSM_ID.test(old)) throw new Error(`${old} is an OSM id already`);
    if (!OSM_ID.test(t.to)) throw new Error(`${old} → ${t.to}: not an OSM id`);
    groups.set(t.to, [...(groups.get(t.to) ?? []), page]);
  }
  for (const [to, olds] of groups) {
    const existing = ix.cities.get(to);
    const createdAt = Math.min(...[existing, ...olds].map((p) => (p?.createdAt as number | undefined) ?? now));
    if (existing) {
      ops.cityPuts.push({ item: { ...existing, createdAt, ...mergeLinks(existing, ...olds) }, before: existing, why: `old ids ${olds.map((o) => o.entityId).join(", ")}` });
    } else {
      const create = targets[olds[0]!.entityId]!.create;
      if (!create) throw new Error(`${to}: no page yet and no fields to create it`);
      ops.cityPuts.push({
        item: { entityType: "CITY", entityId: to, id: to, ...create, hackers: 0, createdAt, ...mergeLinks(...olds) },
        before: null,
        why: `new OSM page for ${olds.map((o) => o.entityId).join(", ")}`,
      });
    }
    for (const old of olds) moveInto(ops, ix, old, to, `old id ${old.entityId} → OSM ${to} (same place)`, now);
  }
  return ops;
}

// 2. One-off merges of pages that share a Wikidata item. Only when both pages
// still exist and carry that item: pages without Wikidata are left alone.
export function planWikidataMerges(items: Item[], merges: WikidataMerge[], now = Date.now()): { ops: Ops; skipped: string[] } {
  const ix = index(items);
  const ops = empty();
  const skipped: string[] = [];
  for (const m of merges) {
    const from = ix.cities.get(m.from), to = ix.cities.get(m.to);
    if (!from || !to) { skipped.push(`${m.name}: ${!from ? m.from : m.to} is no page`); continue; }
    if (from.wikidata !== m.wikidata || to.wikidata !== m.wikidata) {
      skipped.push(`${m.name}: Wikidata differs (${from.wikidata ?? "none"} / ${to.wikidata ?? "none"})`);
      continue;
    }
    if (ix.redirects.has(m.to)) throw new Error(`${m.to} is a redirect`);
    const createdAt = Math.min((from.createdAt as number) ?? now, (to.createdAt as number) ?? now);
    ops.cityPuts.push({ item: { ...to, createdAt, ...mergeLinks(to, from) }, before: to, why: `same Wikidata ${m.wikidata} as ${m.from}` });
    moveInto(ops, ix, from, m.to, `same Wikidata ${m.wikidata}: ${m.from} into ${m.to}`, now);
  }
  return { ops, skipped };
}

// Where an id lands today: a live page, through at most a few redirects.
export function landing(id: string, cities: Map<string, Item>, redirects: Map<string, string>): string | undefined {
  for (let at = id, hops = 0; hops < 5; hops++) {
    if (cities.has(at)) return at;
    const next = redirects.get(at);
    if (next === undefined) return undefined;
    at = next;
  }
  return undefined;
}

// 3. Old ids that led to a 404: a redirect, in one hop, to the page their
// users are on today. An id that is a page or redirect already is left as is.
export function planMissingRedirects(items: Item[], missing: Record<string, MissingRedirect>, now = Date.now()): { ops: Ops; skipped: string[] } {
  const ix = index(items);
  const ops = empty();
  const skipped: string[] = [];
  for (const [id, m] of Object.entries(missing)) {
    if (ix.cities.has(id) || ix.redirects.has(id)) { skipped.push(`${id}: already a ${ix.cities.has(id) ? "page" : "redirect"}`); continue; }
    const to = landing(m.to, ix.cities, ix.redirects);
    if (!to) { skipped.push(`${id}: ${m.to} lands on no page`); continue; }
    ops.redirectPuts.push({ item: { entityType: "REDIRECT", entityId: id, to, reason: `old link: ${m.why}`, createdAt: now }, before: null });
  }
  return { ops, skipped };
}

// 4. The parent chain on every OSM page (app/_lib/nearby.ts reads it), and the
// country code where a page lacks one.
export function planParents(items: Item[], details: (id: string) => Details | null): { ops: Ops; missing: string[] } {
  const ops = empty();
  const missing: string[] = [];
  for (const c of index(items).cities.values()) {
    if (!OSM_ID.test(c.entityId)) continue;
    const d = details(c.entityId);
    if (!d?.address) { missing.push(c.entityId); continue; }
    const parents = parentsOf(c.entityId, d);
    const countryCode = c.countryCode ?? d.country_code;
    if (JSON.stringify(c.parents) === JSON.stringify(parents) && countryCode === c.countryCode) continue;
    ops.cityPuts.push({ item: { ...c, parents, ...(countryCode ? { countryCode } : {}) }, before: c, why: "parent chain" });
  }
  return { ops, missing };
}

// What must hold after any data change (plan F): every page on an OSM id,
// every redirect one hop to a live page, every user on a page, every count
// equal to its user rows and never negative.
export function checkInvariants(items: Item[]) {
  const ix = index(items);
  const count = new Map<string, number>();
  for (const u of ix.users) count.set(u.cityId, (count.get(u.cityId) ?? 0) + 1);
  const pages = [...ix.cities.values()];
  return {
    pages: pages.length,
    redirects: ix.redirects.size,
    users: ix.users.length,
    nonOsmPages: pages.filter((c) => !OSM_ID.test(c.entityId)).map((c) => c.entityId),
    redirectsNotOneHop: [...ix.redirects].filter(([, to]) => !ix.cities.has(to)).map(([f, t]) => `${f} → ${t}`),
    redirectsShadowed: [...ix.redirects.keys()].filter((id) => ix.cities.has(id)),
    usersOffPage: ix.users.filter((u) => !ix.cities.has(u.cityId)).map((u) => u.cityId),
    countMismatch: pages.filter((c) => (c.hackers ?? 0) !== (count.get(c.entityId) ?? 0)).map((c) => `${c.entityId}: ${c.hackers} vs ${count.get(c.entityId) ?? 0}`),
    negative: pages.filter((c) => (c.hackers ?? 0) < 0).map((c) => c.entityId),
    noParents: pages.filter((c) => OSM_ID.test(c.entityId) && !Array.isArray(c.parents)).map((c) => c.entityId),
  };
}
export const invariantsHold = (r: ReturnType<typeof checkInvariants>) =>
  [r.nonOsmPages, r.redirectsNotOneHop, r.redirectsShadowed, r.usersOffPage, r.countMismatch, r.negative].every((x) => x.length === 0);
