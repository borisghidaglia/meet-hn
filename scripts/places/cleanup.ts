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
//   remove-users       users Boris decided to remove (data/remove-users.json)
//   renames            pages taking OSM's new name for the same object (data/renames.json)
//   rekeys             pages whose OSM object was deleted → its successor (data/rekeys.json)
//
// renames and rekeys come from scripts/places/osmCheck.ts proposals that Boris
// approved; a sign-up never renames or re-keys a page (docs/adr/0002 decision 15).
//   check              invariants only (exit 1 if one fails); also run after an apply
//
// Local tables only, unless --prod-ok is passed: that flag is for a run Boris
// has approved, against the table he named.

import { mkdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";

import { Item, Ops, tableOps } from "../cityOps";
import {
  checkInvariants, invariantsHold, MissingRedirect, OldIdTarget, planMissingRedirects,
  planOldIds, planRekeys, planRemoveUsers, planRenames, planWikidataMerges, Rekey, Rename, UserRemoval, WikidataMerge,
} from "./plan";

const arg = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const flag = (k: string) => process.argv.includes(`--${k}`);
const TABLE = arg("table");
const STEP = arg("step") ?? "check";
const MODE: "dry-run" | "apply" | "rollback" = arg("rollback") ? "rollback" : flag("apply") ? "apply" : "dry-run";
const JOURNALS = arg("journals") ?? "migrations";
const STEPS = ["old-ids", "wikidata-merges", "missing-redirects", "remove-users", "renames", "rekeys"] as const;

if (!TABLE) throw new Error("--table=<name> is required");
if (MODE !== "dry-run" && arg("confirm") !== TABLE) throw new Error(`${MODE} writes to ${TABLE}: pass --confirm=${TABLE}`);
const endpoint = process.env.DYNAMODB_ENDPOINT ?? "";
const local = /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(endpoint);
if (!local && !flag("prod-ok")) throw new Error(`not a local DynamoDB (DYNAMODB_ENDPOINT=${endpoint || "unset"}): refusing without --prod-ok`);
if (local && /prod|analysis/i.test(TABLE)) throw new Error(`${TABLE} looks like a production table name on a local endpoint`);

const data = <T>(f: string): T => JSON.parse(readFileSync(join(__dirname, "data", f), "utf8"));
const { scanAll, apply, rollback } = tableOps(TABLE, MODE);

function summary(ops: Ops) {
  return `${ops.cityPuts.filter((c) => !c.before).length} pages created, ${ops.cityPuts.filter((c) => c.before).length} pages updated, ` +
    `${ops.userMoves.length} users following their page, ${ops.userDeletes?.length ?? 0} users removed, ${ops.redirectPuts.length} redirects written, ${ops.cityDeletes.length} old pages retired`;
}

async function plan(step: (typeof STEPS)[number], items: Item[]): Promise<Ops> {
  if (step === "old-ids") return planOldIds(items, data<{ targets: Record<string, OldIdTarget> }>("old-ids.json").targets);
  if (step === "wikidata-merges") {
    const r = planWikidataMerges(items, data<{ merges: WikidataMerge[] }>("same-wikidata-merges.json").merges);
    for (const s of r.skipped) console.log(`  skipped: ${s}`);
    return r.ops;
  }
  if (step === "rekeys") return planRekeys(items, data<{ rekeys: Rekey[] }>("rekeys.json").rekeys);
  if (step === "renames") {
    const r = planRenames(items, data<{ renames: Rename[] }>("renames.json").renames);
    if (r.skipped.length) console.log(`  skipped: ${r.skipped.join("; ")}`);
    return r.ops;
  }
  if (step === "remove-users") {
    const r = planRemoveUsers(items, data<{ users: UserRemoval[] }>("remove-users.json").users);
    if (r.notFound.length) console.log(`  not found (removed already?): ${r.notFound.join(", ")}`);
    return r.ops;
  }
  const r = planMissingRedirects(items, data<{ redirects: Record<string, MissingRedirect> }>("missing-redirects.json").redirects);
  if (r.skipped.length) console.log(`  skipped ${r.skipped.length}: ${r.skipped.slice(0, 5).join("; ")}`);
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
