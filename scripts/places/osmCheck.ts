// Read-only check of every page against OpenStreetMap itself (the OSM API,
// never Nominatim: a vandalised object drops out of Nominatim but still
// exists). Re-run it any time; it writes nothing to any table.
//
//   npx tsx scripts/places/osmCheck.ts --items=<snapshot.json> [--out=<dir>]
//   npx tsx scripts/places/osmCheck.ts --table=<local table>   [--out=<dir>]
//
// It reports deleted or never-existing ids, nameless objects (vandalism),
// names that changed, and redirects that are not one hop to a live page; and
// writes, in <dir>, report.json plus proposed fixes in the formats of
// scripts/places/data/renames.json and rekeys.json. A proposal is only that:
// copy the ones Boris approves into data/, then run cleanup.ts --step=renames
// or --step=rekeys (dry run first, journaled, rollback) with his OK.

import { mkdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";

import { Item, tableOps } from "../cityOps";
import { Candidate, OsmState, reviewOsm } from "./osmReview";
import { OSM_ID } from "./plan";

const arg = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const ITEMS = arg("items");
const TABLE = arg("table");
const OUT = arg("out") ?? `osm-check-${new Date().toISOString().replace(/[:.]/g, "-")}`;
if (!ITEMS === !TABLE) throw new Error("pass --items=<snapshot.json> or --table=<local table>");
if (TABLE) {
  const endpoint = process.env.DYNAMODB_ENDPOINT ?? "";
  if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(endpoint)) throw new Error("--table reads a local DynamoDB only; for production, check a read-only snapshot with --items");
}

const UA = { headers: { "User-Agent": "meet.hn (https://meet.hn)" } };
const API = "https://api.openstreetmap.org/api/0.6";
const KIND = { N: ["node", "nodes"], W: ["way", "ways"], R: ["relation", "relations"] } as const;
const pause = () => new Promise((r) => setTimeout(r, 1100)); // be gentle with the OSM API

async function get(url: string, init: RequestInit = UA) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, init).catch((e) => ({ ok: false, status: 0, text: async () => String(e) }) as const);
    if (res.status === 0 || res.status === 429 || res.status >= 500) {
      if (attempt < 2) { await new Promise((r) => setTimeout(r, 5000)); continue; }
    }
    return { status: res.status, body: await res.text() };
  }
}

type El = { id: number; version: number; timestamp: string; changeset?: number; visible?: boolean; tags?: Record<string, string> };

// Many objects per request; a 404 (one id never existed) splits the batch.
async function fetchStates(t: keyof typeof KIND, ids: string[], out: Map<string, OsmState>) {
  const [one, many] = KIND[t];
  const r = await get(`${API}/${many}.json?${many}=${ids.map((i) => i.slice(1)).join(",")}`);
  await pause();
  if (r.status === 200) {
    const els = new Map((JSON.parse(r.body).elements as El[]).map((e) => [`${t}${e.id}`, e]));
    for (const id of ids) {
      const e = els.get(id);
      if (!e) out.set(id, { status: "error", detail: "missing from the answer" });
      else if (e.visible === false) out.set(id, await deletedState(one, id));
      else out.set(id, { status: "live", version: e.version, timestamp: e.timestamp, changeset: e.changeset, tags: e.tags ?? {} });
    }
  } else if (ids.length > 1) {
    await fetchStates(t, ids.slice(0, ids.length >> 1), out);
    await fetchStates(t, ids.slice(ids.length >> 1), out);
  } else if (r.status === 404) out.set(ids[0]!, { status: "never-existed" });
  else if (r.status === 410) out.set(ids[0]!, await deletedState(one, ids[0]!));
  else out.set(ids[0]!, { status: "error", detail: `HTTP ${r.status}` });
}

// When it was deleted, and what its last visible version said.
async function deletedState(one: string, id: string): Promise<OsmState> {
  const r = await get(`${API}/${one}/${id.slice(1)}/history.json`);
  await pause();
  if (r.status !== 200) return { status: "error", detail: `deleted; history HTTP ${r.status}` };
  const versions = JSON.parse(r.body).elements as El[];
  const last = versions.at(-1)!;
  const lastVisible = [...versions].reverse().find((v) => v.visible !== false);
  return { status: "deleted", deletedAt: last.timestamp, lastTags: lastVisible?.tags ?? {} };
}

// Live objects that carry a Wikidata item (only asked for deleted pages).
async function withWikidata(qid: string): Promise<Candidate[]> {
  const q = `[out:json][timeout:60];nwr["wikidata"="${qid}"];out tags;`;
  const r = await get("https://overpass-api.de/api/interpreter", { ...UA, method: "POST", body: new URLSearchParams({ data: q }) });
  await pause();
  if (r.status !== 200) throw new Error(`Overpass ${qid}: HTTP ${r.status}`);
  return (JSON.parse(r.body).elements as { type: string; id: number; tags?: Record<string, string> }[])
    .map((e) => ({ id: `${e.type[0]!.toUpperCase()}${e.id}`, tags: e.tags ?? {} }));
}

async function main() {
  const items: Item[] = ITEMS
    ? ((d) => (Array.isArray(d) ? d : d.items))(JSON.parse(readFileSync(ITEMS, "utf8")))
    : await tableOps(TABLE!, "dry-run").scanAll();
  const ids = [...new Set(items.filter((i) => i.entityType === "CITY" && OSM_ID.test(i.entityId)).map((i) => i.entityId as string))].sort();
  console.log(`checking ${ids.length} OSM ids against the OSM API…`);

  const osm = new Map<string, OsmState>();
  for (const t of ["N", "W", "R"] as const) {
    const of = ids.filter((i) => i[0] === t);
    for (let k = 0; k < of.length; k += 150) await fetchStates(t, of.slice(k, k + 150), osm);
  }

  const candidates = new Map<string, Candidate[]>();
  for (const [id, s] of osm) {
    if (s.status !== "deleted") continue;
    const page = items.find((i) => i.entityType === "CITY" && i.entityId === id);
    const qid = (page?.wikidata as string | undefined) ?? s.lastTags.wikidata;
    if (qid) candidates.set(id, (await withWikidata(qid)).filter((c) => c.id !== id));
  }

  const review = reviewOsm(items, osm, candidates);
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), JSON.stringify({ at: new Date().toISOString(), source: ITEMS ?? TABLE, ...review }, null, 1));
  writeFileSync(join(OUT, "proposed-renames.json"), JSON.stringify({ renames: review.proposals.renames }, null, 1));
  writeFileSync(join(OUT, "proposed-rekeys.json"), JSON.stringify({ rekeys: review.proposals.rekeys }, null, 1));

  console.log(JSON.stringify(review.counts));
  for (const f of review.findings) console.log(`  ${f.kind.padEnd(20)} ${f.id.padEnd(12)} ${f.name} (${f.hackers}): ${f.detail}`);
  for (const r of [...review.redirectProblems.notOneHop, ...review.redirectProblems.shadowed]) console.log(`  redirect          ${r}`);
  console.log(`report and proposals → ${OUT}/ (proposals only: nothing was written to any table)`);
}

main().catch((e) => { console.error(e); process.exit(1); });
