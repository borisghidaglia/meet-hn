// Seeds the LOCAL D1 and R2 (wrangler --local) from a read-only copy of the
// live table: `aws dynamodb query` exports of the CITY and USER items.
//   npm run seed -- <CITY.json> <USER.json>
// Writes .seed/ (git-ignored), then loads it with wrangler in local mode.

import { execFileSync } from "node:child_process";
import fs from "node:fs";

import { decodeEntities, parseSocials, parseTags } from "../src/about.ts";
import { cityGeo } from "../src/nearby.ts";

const [cityFile, userFile] = process.argv.slice(2);
if (!cityFile || !userFile) throw new Error("usage: seed <CITY.json> <USER.json>");

const un = (v: any): any =>
  v.S ?? (v.N !== undefined ? Number(v.N) : v.L ? v.L.map(un) : v.M ? Object.fromEntries(Object.entries(v.M).map(([k, x]) => [k, un(x)])) : v.BOOL ?? v.NULL ?? null);
const items = (f: string) => JSON.parse(fs.readFileSync(f, "utf8")).Items.map((i: any) => Object.fromEntries(Object.entries(i).map(([k, v]) => [k, un(v)])));
const cities = items(cityFile);
const users = items(userFile);

const q = (v: unknown) => (v === undefined || v === null ? "NULL" : typeof v === "number" ? String(v) : `'${String(v).replaceAll("'", "''")}'`);
const sql: string[] = [fs.readFileSync(new URL("../schema.sql", import.meta.url), "utf8")];
const mapCities = [];
for (const c of cities) {
  const g = cityGeo(c);
  sql.push(
    `INSERT INTO cities VALUES (${[c.id, c.name ?? "", c.fullName, c.country, c.countryCode, c.hackers ?? 0, g?.lat, g?.lon, c.bbox ? JSON.stringify(c.bbox) : null, c.placeType, c.communityLinks ? JSON.stringify(c.communityLinks) : null, c.createdAt].map(q).join(", ")});`,
  );
  if (g)
    mapCities.push({
      id: c.id, name: c.name ?? "", country: c.country, countryCode: c.countryCode, hackers: c.hackers ?? 0, lat: g.lat, lon: g.lon,
      ...(c.bbox ? { bbox: c.bbox } : {}), ...(c.placeType ? { placeType: c.placeType } : {}), ...(c.communityLinks ? { communityLinks: c.communityLinks } : {}),
    });
}
for (const u of users) {
  const text = decodeEntities(u.about ?? "");
  sql.push(
    `INSERT INTO users VALUES (${[u.username, u.cityId, u.about ?? "", JSON.stringify(parseSocials(text)), JSON.stringify(parseTags(text)), u.createdAt, u.updatedAt].map(q).join(", ")});`,
  );
}

fs.mkdirSync(".seed", { recursive: true });
fs.writeFileSync(".seed/seed.sql", sql.join("\n"));
fs.writeFileSync(".seed/map.json", JSON.stringify({ updatedAt: Date.now(), cities: mapCities }));
console.log(`seed: ${cities.length} cities, ${users.length} users, map.json ${fs.statSync(".seed/map.json").size} bytes`);

const env = { ...process.env, WRANGLER_SEND_METRICS: "false", CLOUDFLARE_API_TOKEN: "", CLOUDFLARE_ACCOUNT_ID: "" };
const wrangler = (...args: string[]) => execFileSync("npx", ["wrangler", ...args], { stdio: "inherit", env });
wrangler("d1", "execute", "DB", "--local", "--file", ".seed/seed.sql");
wrangler("r2", "object", "put", "meet-hn-pages-proto/map.json", "--local", "--file", ".seed/map.json", "--content-type", "application/json");
