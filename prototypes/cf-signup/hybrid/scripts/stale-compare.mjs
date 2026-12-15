// Step 2 of the stale-lookup check. While stale DNS still sends some visitors
// to the old Vercel app (Dec 2026), a member's change saved there never
// refreshes the API's cached user lookup (app/_db/User.ts, unstable_cache by
// username; only the API's own saves expire it), so the new site's "Live
// here? Join" can show on the wrong page. For every member from step 1
// (stale-changed.mjs), the table's row (strongly consistent) is compared with
// what api.meet.hn/api/lookup answers.
//
// Read-only. Prints the city and times, never usernames. A member deleted
// through the old app has no row, so isn't listed by step 1: check those by
// name (the Telegram deletion notices) with NAMES=a,b (lookup should be null).
//   node prototypes/cf-signup/hybrid/scripts/stale-compare.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb";

const TABLE = "CityUserTable-prod-2024-09-21-1-restored-2024-10-8";
const API = process.env.API ?? "https://api.meet.hn";
const IN = process.env.IN ?? path.join(os.tmpdir(), "meethn-stale-changed.json");
const PAUSE_MS = 2000; // the lookup is under the API's per-IP rate limit

const db = DynamoDBDocumentClient.from(new DynamoDBClient({ region: "us-east-1" }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fields = (u) => (u ? { cityId: u.cityId, updatedAt: u.updatedAt, about: u.about } : null);
const iso = (t) => (t ? new Date(t).toISOString() : null);

const { since, changed } = JSON.parse(fs.readFileSync(IN, "utf8"));
const names = [...new Set([...changed.map((c) => c.username), ...(process.env.NAMES ?? "").split(",").filter(Boolean)])];

const results = [];
for (const [i, username] of names.entries()) {
  const row = fields((await db.send(new GetCommand({ TableName: TABLE, Key: { entityType: "USER", entityId: username }, ConsistentRead: true }))).Item);
  const r = await fetch(`${API}/api/lookup`, {
    method: "POST", headers: { "content-type": "text/plain", origin: "https://meet.hn" },
    body: JSON.stringify({ kind: "user", username }),
  });
  const api = r.ok ? fields(await r.json()) : `HTTP ${r.status}`;
  results.push({
    member: i + 1,
    stale: typeof api === "string" ? "unknown" : JSON.stringify(row) !== JSON.stringify(api),
    table: row && { cityId: row.cityId, updatedAt: iso(row.updatedAt) },
    api: api && typeof api === "object" ? { cityId: api.cityId, updatedAt: iso(api.updatedAt), aboutSame: api.about === row?.about } : api,
  });
  if (i < names.length - 1) await sleep(PAUSE_MS);
}
console.log(JSON.stringify({ since, checked: results.length, stale: results.filter((r) => r.stale === true).length, results }, null, 1));
