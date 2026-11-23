// Which pages a sign-up touches: the city itself plus every page whose
// "nearby" section lists it (within NEARBY_KM, or the same region).
import fs from "node:fs";
import { cityGeo, nearby, type GeoPlace } from "../src/nearby.ts";

const raw = JSON.parse(fs.readFileSync(process.argv[2], "utf8")).Items;
const un = (v: any): any => v.S ?? (v.N !== undefined ? Number(v.N) : v.L ? v.L.map(un) : v.M ? Object.fromEntries(Object.entries(v.M).map(([k, x]) => [k, un(x)])) : v.BOOL ?? null);
const cities = raw.map((i: any) => Object.fromEntries(Object.entries(i).map(([k, v]) => [k, un(v)])));
const places = cities.map(cityGeo).filter((p: GeoPlace | null): p is GeoPlace => p !== null);
const rows = places.filter((p) => p.hackers > 0).map((p) => {
  const n = nearby(p, places);
  return { id: p.id, name: p.name, country: p.country, hackers: p.hackers, affected: 1 + n.near.length + n.region.length };
});
rows.sort((a, b) => a.affected - b.affected);
const q = (f: number) => rows[Math.floor(f * (rows.length - 1))].affected;
console.log("pages with people:", rows.length, "affected per sign-up: median", q(0.5), "p90", q(0.9), "p99", q(0.99), "max", rows.at(-1)!.affected);
console.log("max:", rows.slice(-3));
console.log("~25:", rows.filter((r) => r.affected >= 24 && r.affected <= 26).slice(0, 5));
console.log("median:", rows.filter((r) => r.affected === q(0.5)).sort((a, b) => b.hackers - a.hackers).slice(0, 5));
