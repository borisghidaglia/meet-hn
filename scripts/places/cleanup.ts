// The November 2026 place cleanup (docs/adr/0002), step by step, on one table.
// Every step is planned by scripts/places/plan.ts and written through
// scripts/cityOps.ts: a dry run by default (reads only), and an apply journals
// every original item first, so --rollback=<journal> undoes it.
//
//   npx tsx scripts/places/cleanup.ts --table=<name> --step=<step> [--apply --confirm=<name>]
//   npx tsx scripts/places/cleanup.ts --table=<name> --rollback=<journal> --confirm=<name>
//
// Steps, in order (all = each in turn, re-reading the table between steps):
//   old-ids            the 54 pages on pre-OSM ids → the OSM page of the same place
//   wikidata-merges    Shanghai, Mexico City, Singapore: the smaller page into the busier
//   missing-redirects  the 121 old ids that led to a 404 → one hop to their page
//   parents            the OSM parent chain on every page (the area rule reads it)
//   check              invariants only (exit 1 if one fails); also run after an apply
//
// Local tables only, unless --prod-ok is passed: that flag is for a run Boris
// has approved, against the table he named.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";

import { detailsUrl } from "../../app/_lib/nominatim";
import { Item, Ops, tableOps } from "../cityOps";
import {
  checkInvariants, Details, invariantsHold, MissingRedirect, OldIdTarget, OSM_ID, planMissingRedirects,
  planOldIds, planParents, planWikidataMerges, WikidataMerge,
} from "./plan";

const arg = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const flag = (k: string) => process.argv.includes(`--${k}`);
const TABLE = arg("table");
const STEP = arg("step") ?? "check";
const MODE: "dry-run" | "apply" | "rollback" = arg("rollback") ? "rollback" : flag("apply") ? "apply" : "dry-run";
const DETAILS_DIR = arg("details") ?? "local-area/osm-details";
const JOURNALS = arg("journals") ?? "migrations";
const STEPS = ["old-ids", "wikidata-merges", "missing-redirects", "parents"] as const;

if (!TABLE) throw new Error("--table=<name> is required");
if (MODE !== "dry-run" && arg("confirm") !== TABLE) throw new Error(`${MODE} writes to ${TABLE}: pass --confirm=${TABLE}`);
const endpoint = process.env.DYNAMODB_ENDPOINT ?? "";
const local = /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(endpoint);
if (!local && !flag("prod-ok")) throw new Error(`not a local DynamoDB (DYNAMODB_ENDPOINT=${endpoint || "unset"}): refusing without --prod-ok`);
if (local && /prod|analysis/i.test(TABLE)) throw new Error(`${TABLE} looks like a production table name on a local endpoint`);

const data = <T>(f: string): T => JSON.parse(readFileSync(join(__dirname, "data", f), "utf8"));
const { scanAll, apply, rollback } = tableOps(TABLE, MODE);

// Nominatim details, cached on disk; missing ones fetched at Nominatim's
// 1 request/s (only in parents, and only with --fetch).
async function detailsFor(ids: string[]): Promise<Map<string, Details>> {
  mkdirSync(DETAILS_DIR, { recursive: true });
  const out = new Map<string, Details>();
  const missing: string[] = [];
  for (const id of ids) {
    const f = join(DETAILS_DIR, `${id}.json`);
    if (existsSync(f)) out.set(id, JSON.parse(readFileSync(f, "utf8")));
    else missing.push(id);
  }
  if (missing.length) console.log(`  details missing for ${missing.length}: ${flag("fetch") ? "fetching" : "pass --fetch to fetch them"}`);
  if (!flag("fetch")) return out;
  for (const id of missing) {
    const res = await fetch(detailsUrl(id), { headers: { "User-Agent": "meet.hn (https://meet.hn)" } });
    if (res.ok) {
      const d = await res.json();
      writeFileSync(join(DETAILS_DIR, `${id}.json`), JSON.stringify(d));
      out.set(id, d);
    } else console.log(`  ${id}: HTTP ${res.status}`);
    await new Promise((r) => setTimeout(r, 1100));
  }
  return out;
}

function summary(ops: Ops) {
  return `${ops.cityPuts.filter((c) => !c.before).length} pages created, ${ops.cityPuts.filter((c) => c.before).length} pages updated, ` +
    `${ops.userMoves.length} users following their page, ${ops.redirectPuts.length} redirects written, ${ops.cityDeletes.length} old pages retired`;
}

async function plan(step: (typeof STEPS)[number], items: Item[]): Promise<Ops> {
  if (step === "old-ids") return planOldIds(items, data<{ targets: Record<string, OldIdTarget> }>("old-ids.json").targets);
  if (step === "wikidata-merges") {
    const r = planWikidataMerges(items, data<{ merges: WikidataMerge[] }>("same-wikidata-merges.json").merges);
    for (const s of r.skipped) console.log(`  skipped: ${s}`);
    return r.ops;
  }
  if (step === "missing-redirects") {
    const r = planMissingRedirects(items, data<{ redirects: Record<string, MissingRedirect> }>("missing-redirects.json").redirects);
    if (r.skipped.length) console.log(`  skipped ${r.skipped.length}: ${r.skipped.slice(0, 5).join("; ")}`);
    return r.ops;
  }
  const ids = items.filter((i) => i.entityType === "CITY" && OSM_ID.test(i.entityId)).map((i) => i.entityId);
  const details = await detailsFor(ids);
  const r = planParents(items, (id) => details.get(id) ?? null);
  if (r.missing.length) console.log(`  no chain for ${r.missing.length}: ${r.missing.slice(0, 10).join(", ")}`);
  return r.ops;
}

function check(items: Item[]) {
  const r = checkInvariants(items);
  const short = Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Array.isArray(v) ? v.length : v]));
  console.log(`check ${TABLE}: ${JSON.stringify(short)}`);
  for (const [k, v] of Object.entries(r)) if (Array.isArray(v) && v.length) console.log(`  ${k}: ${v.slice(0, 8).join(" | ")}`);
  return invariantsHold(r);
}

async function main() {
  if (MODE === "rollback") return rollback(arg("rollback")!);
  if (STEP === "check") return check(await scanAll()) ? undefined : process.exit(1);
  const steps = STEP === "all" ? [...STEPS] : STEPS.includes(STEP as never) ? [STEP as (typeof STEPS)[number]] : null;
  if (!steps) throw new Error(`unknown step ${STEP}`);
  mkdirSync(JOURNALS, { recursive: true });
  for (const step of steps) {
    const items = await scanAll(); // each step plans on the table as the last one left it
    const ops = await plan(step, items);
    console.log(`\n${MODE} ${step}: ${summary(ops)}`);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    writeFileSync(join(JOURNALS, `plan-${step}-${stamp}.json`), JSON.stringify({ table: TABLE, step, ops }, null, 1));
    if (MODE === "dry-run") continue; // a dry run of "all" plans each step on the unchanged table
    await apply(ops, join(JOURNALS, `journal-${step}-${stamp}.json`));
  }
  if (MODE === "apply") {
    console.log("\nthen refresh the site's caches: npm run script scripts/revalidateTags.ts -- cities redirects users city");
    if (!check(await scanAll())) process.exit(1);
  }
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
