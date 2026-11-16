// Read-only: what every city page lists below its hackers (app/_lib/nearby.ts),
// with counts and the odd cases worth a human look.
//
//   DYNAMODB_ENDPOINT=http://localhost:8799 DYNAMODB_TABLE=CityUserTable-local \
//     npm run script scripts/checkPlaceLists.ts [-- --json=<out.json>]

import { writeFileSync } from "fs";

import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, QueryCommand } from "@aws-sdk/lib-dynamodb";

import type { City } from "../app/_db/schema";
import { cityGeo, GeoPlace, placeLists, REGION_TYPES } from "../app/_lib/nearby";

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

const SETTLEMENT = new Set(["city", "town", "village", "hamlet", "municipality"]);

async function main() {
  const all = await cities();
  const geo = all.map(cityGeo);
  const noGeo = all.filter((_, i) => geo[i] === null).map((c) => c.id);
  const pages = geo.filter((p): p is GeoPlace => p !== null);
  const onMap = pages.filter((p) => p.hackers > 0); // what getCities() returns
  const rows = pages.map((p) => ({ p, l: placeLists(p, onMap) }));
  const name = (p: GeoPlace) => `${p.name} (${p.id}, ${p.placeType ?? "?"}, ${p.hackers})`;

  const inside = rows.filter((r) => r.l.kind === "inside");
  const nearby = rows.filter((r) => r.l.kind === "nearby");
  const odd: Record<string, string[]> = {
    "settlement that contains others (loses its 25 km Nearby)": inside
      .filter((r) => SETTLEMENT.has(r.p.placeType ?? ""))
      .map((r) => `${name(r.p)}: ${r.l.kind === "inside" ? r.l.places : 0} inside`),
    "area type with nothing inside (keeps Nearby)": nearby
      .filter((r) => REGION_TYPES.has(r.p.placeType ?? "") && r.p.hackers > 0)
      .map((r) => `${name(r.p)}: ${r.l.kind === "nearby" ? r.l.near.length : 0} nearby`),
    "twin: an inside place has the container's own name": inside.flatMap((r) =>
      r.l.kind === "inside"
        ? r.l.groups.flatMap((g) => g.places).filter((q) => q.name === r.p.name).map((q) => `${name(r.p)} ⊃ ${name(q)}`)
        : []),
    "inside place in another country": inside.flatMap((r) =>
      r.l.kind === "inside"
        ? r.l.groups.flatMap((g) => g.places)
            .filter((q) => q.countryCode && r.p.countryCode && q.countryCode.toLowerCase() !== r.p.countryCode.toLowerCase())
            .map((q) => `${name(r.p)} ⊃ ${name(q)}`)
        : []),
    "grouped list whose group is named from OSM (no page), maybe in the local language": inside.flatMap((r) =>
      r.l.kind === "inside"
        ? r.l.groups.filter((g) => g.area && !onMap.some((q) => q.id === g.area!.id)).map((g) => `${r.p.name}: "${g.area!.name}"`)
        : []),
    "long list (over 30 places)": inside
      .filter((r) => r.l.kind === "inside" && r.l.places > 30)
      .map((r) => `${name(r.p)}: ${r.l.kind === "inside" ? `${r.l.places} places in ${r.l.groups.length} groups` : ""}`),
    "page on the map with no chain (only Nearby by distance)": onMap
      .filter((p) => !p.parents && p.placeType !== "country").map(name),
    "country page without a country code": pages.filter((p) => p.placeType === "country" && !p.countryCode).map(name),
    "page on the map that lists nothing at all": rows
      .filter((r) => r.p.hackers > 0 && r.l.partOf.length === 0 && (r.l.kind === "nearby" ? r.l.near.length === 0 : false))
      .map((r) => name(r.p)),
  };
  const counts = {
    pages: all.length,
    onMap: onMap.length,
    noCoordinates: noGeo.length,
    insideList: inside.length,
    insideListGrouped: inside.filter((r) => r.l.kind === "inside" && r.l.groups.length > 1).length,
    nearbyList: nearby.length,
    nearbyNonEmpty: nearby.filter((r) => r.l.kind === "nearby" && r.l.near.length > 0).length,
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
