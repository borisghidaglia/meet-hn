// Cross-check without any profiler: the Worker's own work for one sign-up
// (map file parse, nearby lookups, rendering, map file stringify, encoding),
// timed with process.cpuUsage in Node (same V8 engine as workerd).
//   node scripts/node-check.ts <USER.json>
import fs from "node:fs";
import { decodeEntities, parseSocials, parseTags } from "../src/about.ts";
import { nearby, type GeoPlace } from "../src/nearby.ts";
import { renderTemplate, type MapCity, type PageUser } from "../src/render.ts";

const mapText = fs.readFileSync(".seed/map.json", "utf8");
const un = (v: any): any => v.S ?? (v.N !== undefined ? Number(v.N) : null);
const users = JSON.parse(fs.readFileSync(process.argv[2], "utf8")).Items.map((i: any) => ({ username: un(i.username), cityId: un(i.cityId), about: un(i.about) ?? "" }));
// Rows as D1 returns them (stored socials as JSON text).
const rows = users.map((u: any) => { const t = decodeEntities(u.about); return { username: u.username, city_id: u.cityId, socials: JSON.stringify(parseSocials(t)), tags: JSON.stringify(parseTags(t)) }; });

function signUpWork(cityId: string, maxPages?: number) {
  const map = JSON.parse(mapText) as { cities: MapCity[] };
  const city = map.cities.find((c) => c.id === cityId)!;
  city.hackers++;
  const nb = nearby(city, map.cities as GeoPlace[]);
  let affected = [city, ...nb.near.map((n) => n.place as MapCity), ...(nb.region as MapCity[])];
  if (maxPages) affected = affected.slice(0, maxPages);
  const ids = new Set(affected.map((c) => c.id));
  const byCity = new Map<string, PageUser[]>();
  for (const r of rows) if (ids.has(r.city_id)) (byCity.get(r.city_id) ?? byCity.set(r.city_id, []).get(r.city_id)!).push({ username: r.username, socials: JSON.parse(r.socials), tags: JSON.parse(r.tags) });
  const enc = new TextEncoder();
  for (const p of affected) enc.encode(renderTemplate(p, byCity.get(p.id) ?? [], nearby(p, map.cities as GeoPlace[])));
  enc.encode(JSON.stringify(map));
  return affected.length;
}
for (const [id, label, max] of [["R7902476", "Bengaluru"], ["R62422", "Berlin"], ["R51477", "Germany (25)", 25], ["R51477", "Germany"]] as const) {
  for (let i = 0; i < 20; i++) signUpWork(id, max); // warm up
  const N = 200, t = process.cpuUsage();
  let pages = 0;
  for (let i = 0; i < N; i++) pages = signUpWork(id, max);
  const u = process.cpuUsage(t);
  console.log(`${label}: ${pages} pages, own work ${((u.user + u.system) / N / 1000).toFixed(2)} ms CPU per sign-up`);
}
