// Read-only: the "Part of" line of every city page (app/_lib/nearby.ts), with
// counts and the odd cases worth a human look.
//
//   DYNAMODB_ENDPOINT=http://localhost:8799 DYNAMODB_TABLE=CityUserTable-local \
//     npm run script scripts/checkPlaceLists.ts [-- --json=<out.json>]

import { writeFileSync } from "fs";

import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, QueryCommand } from "@aws-sdk/lib-dynamodb";

import type { City } from "../app/_db/schema";
import { cityGeo, GeoPlace, partOf, REGION_TYPES } from "../app/_lib/nearby";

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
  const geo = all.map(cityGeo);
  const noGeo = all.filter((_, i) => geo[i] === null).map((c) => c.id);
  const onMap = geo.filter((p): p is GeoPlace => p !== null && p.hackers > 0); // what getCities() returns
  const rows = onMap.map((p) => ({ p, up: partOf(p, onMap) }));
  const name = (p: GeoPlace) => `${p.name} (${p.id}, ${p.placeType ?? "?"}, ${p.hackers})`;

  const odd: Record<string, string[]> = {
    "Part of shows the page's own name": rows.flatMap((r) =>
      r.up.filter((q) => q.name === r.p.name).map((q) => `${name(r.p)} ⊂ ${name(q)}`)),
    "Part of lists a non-region (a city inside a city?)": rows.flatMap((r) =>
      r.up.filter((q) => !REGION_TYPES.has(q.placeType ?? "")).map((q) => `${name(r.p)} ⊂ ${name(q)}`)),
    "region page that is part of nothing": rows.filter((r) => REGION_TYPES.has(r.p.placeType ?? "") && r.p.placeType !== "country" && r.up.length === 0).map((r) => name(r.p)),
  };
  const counts = {
    pages: all.length,
    onMap: onMap.length,
    noCoordinates: noGeo.length,
    withPartOf: rows.filter((r) => r.up.length > 0).length,
  };
  console.log(JSON.stringify(counts));
  for (const [k, v] of Object.entries(odd)) {
    console.log(`\n${k}: ${v.length}`);
    for (const x of v.slice(0, 25)) console.log(`  ${x}`);
  }
  if (out) writeFileSync(out, JSON.stringify({ counts, odd, pages: rows.map((r) => ({ id: r.p.id, name: r.p.name, partOf: r.up.map((q) => q.id) })) }, null, 1));
}

main();
