// Seeds the LOCAL D1 and R2 (wrangler --local) for src/live.ts from a
// read-only export of the live table's CITY, REDIRECT and USER items
// (.seed/live-*.json, git-ignored):  npm run seed-live   (PERSIST=<dir> for --persist-to)
// Loads the D1 rows only. Then, with wrangler dev up, POST /__rebuild
// {"render": true} computes the zooms, writes the map files and renders every page.

import { execFileSync } from "node:child_process";
import fs from "node:fs";

import { decodeEntities, parseSocials, parseTags } from "../src/about.ts";
import { cityToRow, type City } from "../src/rows.ts";

const un = (v: any): any =>
  v.S ?? (v.N !== undefined ? Number(v.N) : v.L ? v.L.map(un) : v.M ? Object.fromEntries(Object.entries(v.M).map(([k, x]) => [k, un(x)])) : v.BOOL ?? v.NULL ?? null);
const items = (t: string) =>
  JSON.parse(fs.readFileSync(`.seed/live-${t}.json`, "utf8")).Items.map((i: any) => Object.fromEntries(Object.entries(i).map(([k, v]) => [k, un(v)])));
const strip = ({ entityType, entityId, ...rest }: any) => ({ ...rest, id: rest.id ?? entityId });
const pages: City[] = items("CITY").map(strip);
const users = items("USER");

const q = (v: unknown) => (v === undefined || v === null ? "NULL" : typeof v === "number" ? String(v) : `'${String(v).replaceAll("'", "''")}'`);
const sql = [fs.readFileSync("schema-live.sql", "utf8")];
for (const p of pages) sql.push(`INSERT INTO pages VALUES (${cityToRow(p).map(q).join(", ")});`);
for (const r of items("REDIRECT")) sql.push(`INSERT INTO redirects VALUES (${[r.entityId, r.to, r.reason, r.createdAt].map(q).join(", ")});`);
for (const u of users) {
  const text = decodeEntities(u.about ?? "");
  sql.push(`INSERT INTO users VALUES (${[u.username, u.cityId, u.about ?? "", JSON.stringify(parseSocials(text)), JSON.stringify(parseTags(text)), u.createdAt, u.updatedAt].map(q).join(", ")});`);
}
fs.writeFileSync(".seed/live.sql", sql.join("\n"));
console.log(`seed: ${pages.length} pages, ${items("REDIRECT").length} redirects, ${users.length} users`);

const env = { ...process.env, WRANGLER_SEND_METRICS: "false", CLOUDFLARE_API_TOKEN: "", CLOUDFLARE_ACCOUNT_ID: "" };
const persist = process.env.PERSIST ? ["--persist-to", process.env.PERSIST] : [];
execFileSync("npx", ["wrangler", "d1", "execute", "DB", "--local", ...persist, "--file", ".seed/live.sql"], { stdio: "inherit", env });
