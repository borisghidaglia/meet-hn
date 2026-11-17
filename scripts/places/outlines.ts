// Fills in the OUTLINE item (app/_db/Outline.ts) of every page that has none:
// its OSM outline, simplified by Nominatim to ~500 m, which the page measures
// distances from (docs/adr/0002, decision 11). Pages created at sign-up get
// theirs then; this catches the rest (older pages, a failed fetch).
//
//   npx tsx scripts/places/outlines.ts --table=<name> [--fetch] [--refresh] [--apply --confirm=<name>]
//   npx tsx scripts/places/outlines.ts --table=<name> --rollback=<journal> --confirm=<name>
//
// A dry run by default (reads only). Nominatim answers are cached on disk
// (--cache, one file per page); missing ones are fetched only with --fetch,
// 50 per request, one request at a time, at most one a second. --refresh
// rewrites outlines that exist already. An apply journals every item it
// replaces first, so --rollback=<journal> undoes it. A second run plans
// nothing. Local tables only, unless --prod-ok is passed: that flag is for a
// run Boris has approved, against the table he named. Afterwards refresh the
// site's caches: npm run script scripts/revalidateTags.ts -- outlines cities

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";

import { DeleteCommand, PutCommand } from "@aws-sdk/lib-dynamodb";

import { OUTLINE_KEY, outlineLookupUrl } from "../../app/_lib/nominatim";
import { encodeOutline, forStorage, outlineOf } from "../../app/_lib/outline";
import { Item, tableOps } from "../cityOps";

const arg = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const flag = (k: string) => process.argv.includes(`--${k}`);
const TABLE = arg("table");
const MODE: "dry-run" | "apply" | "rollback" = arg("rollback") ? "rollback" : flag("apply") ? "apply" : "dry-run";
const CACHE = arg("cache") ?? "local-area/osm-outlines";
const JOURNALS = arg("journals") ?? "migrations";
const BATCH = 50;

if (!TABLE) throw new Error("--table=<name> is required");
if (MODE !== "dry-run" && arg("confirm") !== TABLE) throw new Error(`${MODE} writes to ${TABLE}: pass --confirm=${TABLE}`);
const endpoint = process.env.DYNAMODB_ENDPOINT ?? "";
const local = /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(endpoint);
if (!local && !flag("prod-ok")) throw new Error(`not a local DynamoDB (DYNAMODB_ENDPOINT=${endpoint || "unset"}): refusing without --prod-ok`);
if (local && /prod|analysis/i.test(TABLE)) throw new Error(`${TABLE} looks like a production table name on a local endpoint`);

const { send, scanAll } = tableOps(TABLE, MODE);
type Put = { item: Item; before: Item | null };

// Nominatim's lookup result for each id, from the cache or (with --fetch)
// fetched. `null`: Nominatim returned nothing for it (left on its pin; asked
// again next run).
async function lookups(ids: string[]): Promise<Map<string, { geojson?: unknown } | null>> {
  mkdirSync(CACHE, { recursive: true });
  const file = (id: string) => join(CACHE, `${id}.json`);
  const out = new Map<string, { geojson?: unknown } | null>();
  const missing = ids.filter((id) => !existsSync(file(id)));
  for (const id of ids) if (existsSync(file(id))) out.set(id, JSON.parse(readFileSync(file(id), "utf8")));
  if (missing.length) console.log(`  outlines not cached for ${missing.length}: ${flag("fetch") ? "fetching" : "pass --fetch to fetch them"}`);
  if (!flag("fetch")) return out;
  for (let k = 0; k < missing.length; k += BATCH) {
    const keys = missing.slice(k, k + BATCH);
    const res = await fetch(outlineLookupUrl(keys), { headers: { "User-Agent": "meet.hn (https://meet.hn)" } });
    if (res.ok) {
      const got = new Map<string, unknown>();
      for (const r of (await res.json()) as { osm_type: string; osm_id: number }[])
        got.set(`${r.osm_type[0]!.toUpperCase()}${r.osm_id}`, r);
      for (const id of keys) {
        const r = got.get(id) ?? null;
        if (r) writeFileSync(file(id), JSON.stringify(r));
        out.set(id, r as { geojson?: unknown } | null);
      }
    } else console.log(`  batch ${k}: HTTP ${res.status}, left for next run`);
    await new Promise((r) => setTimeout(r, 1100));
  }
  return out;
}

async function plan(items: Item[]): Promise<{ puts: Put[]; notFound: string[] }> {
  const have = new Map(items.filter((i) => i.entityType === "OUTLINE").map((i) => [i.entityId, i]));
  const ids = items
    .filter((i) => i.entityType === "CITY" && OUTLINE_KEY.test(i.entityId) && (flag("refresh") || !have.has(i.entityId)))
    .map((i) => i.entityId);
  const found = await lookups(ids);
  const puts: Put[] = [];
  const notFound: string[] = [];
  for (const id of ids) {
    const r = found.get(id);
    if (!r) { notFound.push(id); continue; }
    const raw = outlineOf(r.geojson);
    const o = raw && forStorage(raw);
    const item: Item = { entityType: "OUTLINE", entityId: id, ...(o ? { outline: encodeOutline(o) } : { none: true }), fetchedAt: Date.now() };
    const before = have.get(id) ?? null;
    if (before && before.outline === item.outline && !!before.none === !!item.none) continue;
    puts.push({ item, before });
  }
  return { puts, notFound };
}

async function main() {
  if (MODE === "rollback") {
    const { table, puts } = JSON.parse(readFileSync(arg("rollback")!, "utf8")) as { table: string; puts: Put[] };
    if (table !== TABLE) throw new Error(`journal is for ${table}, not ${TABLE}`);
    for (const p of puts)
      await send(p.before ? new PutCommand({ TableName: TABLE, Item: p.before }) : new DeleteCommand({ TableName: TABLE, Key: { entityType: "OUTLINE", entityId: p.item.entityId } }));
    return console.log(`rolled back ${puts.length} outlines`);
  }
  const { puts, notFound } = await plan(await scanAll());
  const areas = puts.filter((p) => p.item.outline).length;
  console.log(`${MODE}: ${puts.length} outlines to write (${areas} areas, ${puts.length - areas} pin-only), ${puts.filter((p) => p.before).length} replacing one; ${notFound.length} not found or not fetched`);
  if (notFound.length) console.log(`  left on their pin: ${notFound.slice(0, 20).join(", ")}${notFound.length > 20 ? " …" : ""}`);
  if (MODE === "dry-run" || puts.length === 0) return;
  mkdirSync(JOURNALS, { recursive: true });
  const journal = join(JOURNALS, `journal-outlines-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  writeFileSync(journal, JSON.stringify({ table: TABLE, at: new Date().toISOString(), puts }));
  console.log(`journal → ${journal}`);
  for (const p of puts) await send(new PutCommand({ TableName: TABLE, Item: p.item }));
  console.log(`applied ${puts.length}. Then refresh the site's caches: npm run script scripts/revalidateTags.ts -- outlines cities`);
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
