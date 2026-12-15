// Step 1 of the stale-lookup check (see stale-compare.mjs): the members whose
// row changed since SINCE (default 2026-12-15T20:30Z, just before the flip to
// Cloudflare), in one paced pass over the USER rows of the live table. About
// 90 RCU for ~2,300 members, kept well under the table's 15 RCU/s read cap.
//
// Read-only. Writes the list (usernames included) to OUT, outside the repo by
// default; prints no usernames.
//   set -a; . ./.env; set +a
//   node prototypes/cf-signup/hybrid/scripts/stale-changed.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, QueryCommand } from "@aws-sdk/lib-dynamodb";

const TABLE = "CityUserTable-prod-2024-09-21-1-restored-2024-10-8";
const SINCE = Date.parse(process.env.SINCE ?? "2026-12-15T20:30:00Z");
const OUT = process.env.OUT ?? path.join(os.tmpdir(), "meethn-stale-changed.json");
if (Number.isNaN(SINCE)) throw new Error(`SINCE is not a date: ${process.env.SINCE}`);

const db = DynamoDBDocumentClient.from(new DynamoDBClient({ region: "us-east-1", maxAttempts: 8 }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let key;
let scanned = 0;
let rcu = 0;
const changed = [];
do {
  const r = await db.send(new QueryCommand({
    TableName: TABLE, KeyConditionExpression: "entityType = :u", FilterExpression: "updatedAt > :t",
    ExpressionAttributeValues: { ":u": "USER", ":t": SINCE }, ProjectionExpression: "entityId, cityId, createdAt, updatedAt",
    Limit: 100, ExclusiveStartKey: key, ReturnConsumedCapacity: "TOTAL",
  }));
  scanned += r.ScannedCount ?? 0;
  changed.push(...(r.Items ?? []).map((i) => ({ username: i.entityId, cityId: i.cityId, createdAt: i.createdAt, updatedAt: i.updatedAt })));
  const c = r.ConsumedCapacity?.CapacityUnits ?? 0;
  rcu += c;
  key = r.LastEvaluatedKey;
  if (key) await sleep(Math.max(400, (c * 1000) / 8)); // ≤ 8 RCU/s
} while (key);

fs.writeFileSync(OUT, JSON.stringify({ since: new Date(SINCE).toISOString(), changed }), { mode: 0o600 });
console.log(JSON.stringify({
  since: new Date(SINCE).toISOString(), scanned, rcu: Math.round(rcu), out: OUT,
  changed: changed.map((c) => ({ cityId: c.cityId, signedUp: c.createdAt > SINCE, updatedAt: new Date(c.updatedAt).toISOString() })),
}));
