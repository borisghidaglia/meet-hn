// Read-only: what every city page lists below its hackers (app/_lib/nearby.ts),
// with counts and the odd cases worth a human look.
//
//   DYNAMODB_ENDPOINT=http://localhost:8799 DYNAMODB_TABLE=CityUserTable-local \
//     npm run script scripts/checkPlaceLists.ts [-- --json=<out.json>]

import { writeFileSync } from "fs";

import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, QueryCommand } from "@aws-sdk/lib-dynamodb";

import type { City } from "../app/_db/schema";
import { cityGeo, GeoPlace, insideOf, LIST_ROWS, placeLists, REGION_TYPES } from "../app/_lib/nearby";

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

async function cities(): Promise<City[]> {
  const items: City[] = [];
  let ExclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const r = await db.send(new QueryCommand({
      TableName: TABLE, KeyConditionExpression: "entityType = :t", ExpressionAttributeValues: { ":t": "CITY" }, ExclusiveStartKey,
    }));
    items.push(...((r.Items ?? []) as City[]));
    ExclusiveStartKey = r.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return items;
}

async function main() {
  const all = await cities();
  const geo = all.map(cityGeo);
  const noGeo = all.filter((_, i) => geo[i] === null).map((c) => c.id);
  const pages = geo.filter((p): p is GeoPlace => p !== null);
  const onMap = pages.filter((p) => p.hackers > 0); // what getCities() returns
  const rows = pages.map((p) => ({ p, l: placeLists(p, onMap) }));
  const name = (p: GeoPlace) => `${p.name} (${p.id}, ${p.placeType ?? "?"}, ${p.hackers})`;
  const insideRows = (r: (typeof rows)[number]) => r.l.rows.filter((x) => x.inside).map((x) => x.place);
  const withInside = rows.filter((r) => insideRows(r).length > 0);
  const farthestKm = (r: (typeof rows)[number]) => Math.max(0, ...r.l.rows.map((x) => (x.inside ? 0 : x.km)));

  const odd: Record<string, string[]> = {
    "region type with nothing inside (list is all outside places)": rows
      .filter((r) => REGION_TYPES.has(r.p.placeType ?? "") && r.p.hackers > 0 && insideRows(r).length === 0)
      .map((r) => `${name(r.p)}: nearest ${r.l.rows[0]?.inside === false ? Math.round(r.l.rows[0].km) : "-"} km`),
    "twin: an inside place has the container's own name": withInside.flatMap((r) =>
      insideRows(r).filter((q) => q.name === r.p.name).map((q) => `${name(r.p)} ⊃ ${name(q)}`)),
    "inside place in another country": withInside.flatMap((r) =>
      insideRows(r)
        .filter((q) => q.countryCode && r.p.countryCode && q.countryCode.toLowerCase() !== r.p.countryCode.toLowerCase())
        .map((q) => `${name(r.p)} ⊃ ${name(q)}`)),
    "more inside than the list holds (only the top ones show)": rows
      .filter((r) => insideOf(r.p, onMap).length > LIST_ROWS)
      .map((r) => `${name(r.p)}: ${insideOf(r.p, onMap).length} inside`),
    "farthest row over 500 km": rows
      .filter((r) => r.p.hackers > 0 && farthestKm(r) > 500)
      .map((r) => `${name(r.p)}: ${Math.round(farthestKm(r))} km`),
    "page on the map with no chain": onMap.filter((p) => !p.parents && p.placeType !== "country").map(name),
    "country page without a country code": pages.filter((p) => p.placeType === "country" && !p.countryCode).map(name),
  };
  const counts = {
    pages: all.length,
    onMap: onMap.length,
    noCoordinates: noGeo.length,
    withInsideRows: withInside.length,
    allInside: rows.filter((r) => r.l.rows.length > 0 && r.l.rows.every((x) => x.inside)).length,
    withPartOf: rows.filter((r) => r.l.partOf.length > 0).length,
  };
  console.log(JSON.stringify(counts));
  for (const [k, v] of Object.entries(odd)) {
    console.log(`\n${k}: ${v.length}`);
    for (const x of v.slice(0, 40)) console.log(`  ${x}`);
  }
  if (out)
    writeFileSync(out, JSON.stringify({ counts, odd, pages: rows.map((r) => ({ ...r.l, id: r.p.id, name: r.p.name, hackers: r.p.hackers })) }, null, 1));
}

main();
