// Read-only copy of a DynamoDB table to a JSON file (plain items), for a local
// copy of the data (local-area/run.sh seeds from it). It only ever Scans.
//
//   npx tsx --env-file=.env.local scripts/places/snapshot.ts \
//     --table=CityUserTable-prod-2024-09-21-1-restored-2024-10-8 --out=local-area/snapshots/prod.json
//
// The table is always named explicitly: .env.local's DYNAMODB_TABLE is an
// analysis copy, not the live table.

import { mkdirSync, writeFileSync } from "fs";
import { dirname } from "path";

import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, ScanCommand } from "@aws-sdk/lib-dynamodb";

const arg = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const table = arg("table");
const out = arg("out");
if (!table || !out) throw new Error("usage: --table=<name> --out=<file.json>");

const db = DynamoDBDocumentClient.from(new DynamoDBClient({ region: "us-east-1" }));

(async () => {
  const items: Record<string, unknown>[] = [];
  let ExclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const r = await db.send(new ScanCommand({ TableName: table, ExclusiveStartKey }));
    items.push(...(r.Items ?? []));
    ExclusiveStartKey = r.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(items));
  const n: Record<string, number> = {};
  for (const x of items) n[String(x.entityType)] = (n[String(x.entityType)] ?? 0) + 1;
  console.log(`${table}: ${items.length} items`, JSON.stringify(n));
})();
