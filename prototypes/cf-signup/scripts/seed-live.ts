// Seeds the LOCAL D1 and R2 (wrangler --local) for src/live.ts from a
// read-only export of the live table's CITY, REDIRECT and USER items
// (.seed/live-*.json, git-ignored):  npm run seed-live
// Writes the D1 rows, the map file and the directory file.

import { execFileSync } from "node:child_process";
import fs from "node:fs";

import { decodeEntities, parseSocials, parseTags } from "../src/about.ts";
import { cityToRow, toMapEntry, type City } from "../src/rows.ts";

const un = (v: any): any =>
  v.S ?? (v.N !== undefined ? Number(v.N) : v.L ? v.L.map(un) : v.M ? Object.fromEntries(Object.entries(v.M).map(([k, x]) => [k, un(x)])) : v.BOOL ?? v.NULL ?? null);
const items = (t: string) =>
  JSON.parse(fs.readFileSync(`.seed/live-${t}.json`, "utf8")).Items.map((i: any) => Object.fromEntries(Object.entries(i).map(([k, v]) => [k, un(v)])));
const strip = ({ entityType, entityId, ...rest }: any) => ({ ...rest, id: rest.id ?? entityId });
const pages: City[] = items("CITY").map(strip);
const redirects: [string, string][] = items("REDIRECT").map((r: any) => [r.entityId, r.to]);
const users = items("USER");

const q = (v: unknown) => (v === undefined || v === null ? "NULL" : typeof v === "number" ? String(v) : `'${String(v).replaceAll("'", "''")}'`);
const sql = [fs.readFileSync("schema-live.sql", "utf8")];
for (const p of pages) sql.push(`INSERT INTO pages VALUES (${cityToRow(p).map(q).join(", ")});`);
for (const r of items("REDIRECT")) sql.push(`INSERT INTO redirects VALUES (${[r.entityId, r.to, r.reason, r.createdAt].map(q).join(", ")});`);
for (const u of users) {
  const text = decodeEntities(u.about ?? "");
  sql.push(`INSERT INTO users VALUES (${[u.username, u.cityId, u.about ?? "", JSON.stringify(parseSocials(text)), JSON.stringify(parseTags(text)), u.createdAt, u.updatedAt].map(q).join(", ")});`);
}
const now = Date.now();
fs.writeFileSync(".seed/live.sql", sql.join("\n"));
fs.writeFileSync(".seed/map.json", JSON.stringify({ updatedAt: now, places: pages.flatMap(toMapEntry) }));
fs.writeFileSync(".seed/directory.json", JSON.stringify({ updatedAt: now, pages, redirects }));
const size = (f: string) => `${(fs.statSync(f).size / 1024).toFixed(0)} KB`;
console.log(`seed: ${pages.length} pages, ${redirects.length} redirects, ${users.length} users; map.json ${size(".seed/map.json")}, directory.json ${size(".seed/directory.json")}`);

const env = { ...process.env, WRANGLER_SEND_METRICS: "false", CLOUDFLARE_API_TOKEN: "", CLOUDFLARE_ACCOUNT_ID: "" };
const wrangler = (...args: string[]) => execFileSync("npx", ["wrangler", ...args], { stdio: "inherit", env });
wrangler("d1", "execute", "DB", "--local", "--file", ".seed/live.sql");
for (const f of ["map.json", "directory.json"])
  for (const key of [f, `seed/${f}`]) // seed/: the pristine copy the measurement resets to
    wrangler("r2", "object", "put", `meet-hn-pages-proto/${key}`, "--local", "--file", `.seed/${f}`, "--content-type", "application/json");
