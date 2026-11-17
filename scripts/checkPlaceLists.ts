// Read-only: what every city page lists below its hackers (app/_lib/nearby.ts),
// with counts and the odd cases worth a human look.
//
//   DYNAMODB_ENDPOINT=http://localhost:8799 DYNAMODB_TABLE=CityUserTable-local \
//     npm run script scripts/checkPlaceLists.ts [-- --json=<out.json>]

import { writeFileSync } from "fs";

import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, QueryCommand } from "@aws-sdk/lib-dynamodb";

import type { City } from "../app/_db/schema";
import { cityGeo, distanceKm, GeoPlace, insideOf, placeLists, REACH_KM, REGION_TYPES } from "../app/_lib/nearby";
import { OUTLINE_KEY } from "../app/_lib/nominatim";
import { contains, decodeOutline, kmFromOutline, Outline } from "../app/_lib/outline";

const TABLE = process.env.DYNAMODB_TABLE;
const endpoint = process.env.DYNAMODB_ENDPOINT;
if (!TABLE) throw new Error("set DYNAMODB_TABLE");
const db = DynamoDBDocumentClient.from(
  new DynamoDBClient({
    region: "us-east-1",
    ...(endpoint ? { endpoint, credentials: { accessKeyId: "local", secretAccessKey: "local" } } : {}),
  }),
);
const out = process.argv.find((a) => a.startsWith("--json="))?.slice(7);

async function items(entityType: string): Promise<Record<string, any>[]> {
  const out: Record<string, any>[] = [];
  let ExclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const r = await db.send(new QueryCommand({
      TableName: TABLE, KeyConditionExpression: "entityType = :t", ExpressionAttributeValues: { ":t": entityType }, ExclusiveStartKey,
    }));
    out.push(...(r.Items ?? []));
    ExclusiveStartKey = r.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return out;
}

async function main() {
  const all = (await items("CITY")) as City[];
  const outlineItems = await items("OUTLINE");
  const outlines = new Map<string, Outline>();
  for (const o of outlineItems) {
    const d = decodeOutline(o.outline);
    if (d) outlines.set(o.entityId, d);
  }
  const geo = all.map(cityGeo);
  const noGeo = all.filter((_, i) => geo[i] === null).map((c) => c.id);
  const pages = geo.filter((p): p is GeoPlace => p !== null);
  const onMap = pages.filter((p) => p.hackers > 0); // what getCities() returns
  const byId = new Map(onMap.map((p) => [p.id, p]));
  const rows = onMap.map((p) => ({ p, l: placeLists(p, onMap, outlines) }));
  const name = (p: GeoPlace) => `${p.name} (${p.id}, ${p.placeType ?? "?"}, ${p.hackers})`;
  const km = (x: number) => (x < 1 ? "<1" : String(Math.round(x)));
  const outside = (r: (typeof rows)[number]) => r.l.rows.flatMap((x) => (x.inside ? [] : [x]));
  const insideIds = (r: (typeof rows)[number]) => r.l.rows.filter((x) => x.inside).map((x) => x.place.id);
  const listed = new Map(rows.map((r) => [r.p.id, new Set(r.l.rows.map((x) => x.place.id))]));
  const chainInside = new Map(rows.map((r) => [r.p.id, new Set(insideOf(r.p, onMap).map((q) => q.id))]));
  // How far a page's outline reaches from its own pin.
  const spread = (id: string) => {
    const o = outlines.get(id), p = byId.get(id);
    return o && p ? Math.max(...o.flatMap((poly) => poly[0]!.map(([lon, lat]) => distanceKm(p, { lat: lat!, lon: lon! })))) : 0;
  };

  const odd: Record<string, string[]> = {
    "R/W page with no outline (measured from its pin)": onMap
      .filter((p) => OUTLINE_KEY.test(p.id) && !outlines.has(p.id) && !outlineItems.some((o) => o.entityId === p.id && o.none))
      .map(name),
    "pin-only by OSM (point or line, no area)": outlineItems.filter((o) => o.none && byId.has(o.entityId)).map((o) => name(byId.get(o.entityId)!)),
    "self or container leak (a row is the page itself or a page its chain names)": rows.flatMap((r) =>
      r.l.rows.filter((x) => x.place.id === r.p.id || (r.p.parents ?? []).some((l) => l.id === x.place.id))
        .map((x) => `${name(r.p)} → ${name(x.place)}`)),
    "outside row at 0 km (its pin is inside this page, but it is bigger)": rows.flatMap((r) =>
      outside(r).filter((x) => x.km === 0).map((x) => `${name(r.p)} → ${name(x.place)}`)),
    "outside row under 2 km (pin just outside the outline: maybe inside really)": rows.flatMap((r) =>
      outside(r).filter((x) => x.km > 0 && x.km < 2).map((x) => `${name(r.p)} → ${name(x.place)} ${x.km.toFixed(1)} km`)),
    "inside only by geometry (no chain says so)": rows.flatMap((r) =>
      insideIds(r).filter((id) => !chainInside.get(r.p.id)!.has(id)).map((id) => `${name(r.p)} ⊃ ${name(byId.get(id)!)}`)),
    "inside each other (twins)": rows.flatMap((r) =>
      insideIds(r).filter((id) => r.p.id < id && rows.find((q) => q.p.id === id)?.l.rows.some((x) => x.inside && x.place.id === r.p.id))
        .map((id) => `${name(r.p)} ⇄ ${name(byId.get(id)!)}`)),
    "same name twice in one list, or the page's own name": rows.flatMap((r) => {
      const names = r.l.rows.map((x) => x.place.name);
      return names.filter((n, i) => names.indexOf(n) !== i || n === r.p.name).map((n) => `${name(r.p)}: "${n}"`);
    }),
    "inside place in another country": rows.flatMap((r) =>
      r.l.rows.filter((x) => x.inside && x.place.countryCode && r.p.countryCode && x.place.countryCode.toLowerCase() !== r.p.countryCode.toLowerCase())
        .map((x) => `${name(r.p)} ⊃ ${name(x.place)}`)),
    "outside row in another country": rows.flatMap((r) =>
      outside(r).filter((x) => x.place.countryCode && r.p.countryCode && x.place.countryCode.toLowerCase() !== r.p.countryCode.toLowerCase())
        .map((x) => `${name(r.p)} → ${name(x.place)} ${km(x.km)} km`)),
    "one-way: A lists B, B does not list A (and neither is inside the other)": rows.flatMap((r) =>
      outside(r).filter((x) => !listed.get(x.place.id)?.has(r.p.id) && !(r.p.parents ?? []).some((l) => l.id === x.place.id)
        && !(x.place.parents ?? []).some((l) => l.id === r.p.id))
        .map((x) => {
          const back = outlines.get(x.place.id) ? kmFromOutline(outlines.get(x.place.id)!, r.p.lat, r.p.lon) : distanceKm(x.place, r.p);
          return `${name(r.p)} → ${name(x.place)} ${km(x.km)} km; back ${km(back)} km${listed.get(x.place.id)!.size >= 10 && back <= REACH_KM ? " (B's list is full)" : ""}`;
        })),
    "island or archipelago page": rows.filter((r) => /island|archipelago|islet/.test(r.p.placeType ?? ""))
      .map((r) => `${name(r.p)}: ${r.l.rows.map((x) => `${x.place.name}${x.inside ? "" : ` ${km(x.km)} km`}`).join(", ") || "(nothing)"}`),
    "outline reaching over 100 km from its own pin (distances start far from the marker)": onMap
      .filter((p) => spread(p.id) > REACH_KM && !REGION_TYPES.has(p.placeType ?? ""))
      .map((p) => `${name(p)}: ${Math.round(spread(p.id))} km`),
    "pin outside its own outline": onMap.filter((p) => outlines.has(p.id) && !contains(outlines.get(p.id)!, p.lat, p.lon)).map(name),
    "more inside than the list holds": rows.filter((r) => r.l.inside > 10).map((r) => `${name(r.p)}: ${r.l.inside} inside`),
    "lists nothing at all (no rows, no Part of)": rows.filter((r) => r.l.rows.length === 0 && r.l.partOf.length === 0).map((r) => name(r.p)),
    "region type with no list": rows.filter((r) => REGION_TYPES.has(r.p.placeType ?? "") && r.l.rows.length === 0).map((r) => name(r.p)),
  };
  const counts = {
    pages: all.length,
    onMap: onMap.length,
    noCoordinates: noGeo.length,
    outlines: outlines.size,
    withRows: rows.filter((r) => r.l.rows.length > 0).length,
    withInsideRows: rows.filter((r) => r.l.inside > 0).length,
    withOutsideRows: rows.filter((r) => outside(r).length > 0).length,
    noRows: rows.filter((r) => r.l.rows.length === 0).length,
    withPartOf: rows.filter((r) => r.l.partOf.length > 0).length,
  };
  console.log(JSON.stringify(counts));
  for (const [k, v] of Object.entries(odd)) {
    console.log(`\n${k}: ${v.length}`);
    for (const x of v.slice(0, 25)) console.log(`  ${x}`);
  }
  if (out)
    writeFileSync(out, JSON.stringify({ counts, odd, pages: rows.map((r) => ({ ...r.l, id: r.p.id, name: r.p.name, hackers: r.p.hackers })) }, null, 1));
}

main();
