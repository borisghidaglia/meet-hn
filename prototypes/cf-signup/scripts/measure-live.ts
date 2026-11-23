// CPU time of one sign-up as live does it (src/live.ts: indexed lookups, split map), measured as
// scripts/measure.ts does: a V8 CPU profile of the Worker's isolate around each
// request, through wrangler dev's inspector; only busy samples are summed
// ("(idle)" dropped). Split as scripts/split.ts does: the Worker's own JS, the
// runtime/binding code (D1/R2/fetch clients, native frames), and GC.
//   wrangler dev --local (port 8787, inspector 9229), scripts/mock.ts, and a
//   seeded store (npm run seed-live) must be up.   npm run measure-live -- [runs]
import fs from "node:fs";

const WORKER = "http://127.0.0.1:8787";
const MOCK = "http://127.0.0.1:8788";
const RUNS = Number(process.argv[2] ?? 9);

const un = (v: any): any => v.S ?? (v.N !== undefined ? Number(v.N) : v.L ? v.L.map(un) : v.M ? Object.fromEntries(Object.entries(v.M).map(([k, x]) => [k, un(x)])) : v.BOOL ?? null);
const dir = { pages: JSON.parse(fs.readFileSync(".seed/live-CITY.json", "utf8")).Items.map((i: any) => Object.fromEntries(Object.entries(i).map(([k, v]) => [k, un(v)]))) as any[] };
const withMembers = dir.pages.filter((p) => p.hackers > 0);
const typical = withMembers.filter((p) => p.hackers === 4 && p.lat !== undefined).sort((a, b) => (a.id < b.id ? -1 : 1))[0]; // per-member median page size
const biggest = [...withMembers].sort((a, b) => b.hackers - a.hackers)[0];
const second = [...withMembers].sort((a, b) => b.hackers - a.hackers)[1];
const paris = dir.pages.find((p) => p.id === "R71525");
const slug = (n: string) => n.split(" ").join("-");

const post = (path: string, body: unknown) => fetch(`${MOCK}${path}`, { method: "POST", body: JSON.stringify(body) });
const nominatim = (o: { type: "node" | "relation"; id: number; name: string; display: string; lat: number; lon: number; country: string; cc: string; state?: string; addresstype: string; category: string; osmType: string; wikidata?: string }) => ({
  place_id: o.id, osm_type: o.type, osm_id: o.id, lat: String(o.lat), lon: String(o.lon), category: o.category, type: o.osmType, place_rank: 16,
  importance: 0.7, addresstype: o.addresstype, name: o.name, display_name: o.display,
  address: { city: o.name, ...(o.state ? { state: o.state } : {}), country: o.country, country_code: o.cc },
  extratags: o.wikidata ? { wikidata: o.wikidata, population: "100000", website: "https://example.org" } : { population: "100000" },
  boundingbox: [String(o.lat - 0.1), String(o.lat + 0.1), String(o.lon - 0.1), String(o.lon + 0.1)],
});

type Case = { label: string; setup: (username: string, n: number) => Promise<{ pickId: string; link: string }> };
const CASES: Case[] = [
  { label: `typical: join a ${typical.hackers}-member page`, setup: async () => ({ pickId: typical.id, link: `${typical.id}/${slug(typical.name)}` }) },
  { label: `biggest page: join the ${biggest.hackers}-member page`, setup: async () => ({ pickId: biggest.id, link: `${biggest.id}/${slug(biggest.name)}` }) },
  {
    // Moves out of the biggest page; the pick is a new OSM id that is the
    // second-biggest page by Wikidata: a redirect row, a Bulk Redirects item.
    label: `worst A: move out of the ${biggest.hackers}-member page, pick matches the ${second.hackers}-member page by Wikidata (redirect written)`,
    setup: async (username, n) => {
      await fetch(`${WORKER}/__user`, { method: "POST", body: JSON.stringify({ username, cityId: biggest.id }) });
      const id = 99900000 + n;
      await post("/__osm", { key: `R${id}`, result: nominatim({ type: "relation", id, name: second.name, display: second.fullName, lat: second.lat + 0.01, lon: second.lon + 0.01, country: second.country, cc: second.countryCode, state: second.state, addresstype: second.placeType, category: "boundary", osmType: "administrative", wikidata: second.wikidata }) });
      return { pickId: `R${id}`, link: `${second.id}/${slug(second.name)}` };
    },
  },
  {
    // Moves out of the biggest page; the pick is an address, rolled up by a
    // reverse lookup to a city no page is, named as a page 5 km away: a new
    // page, a suspected duplicate, two Telegram messages, a new map entry.
    label: `worst B: move out of the ${biggest.hackers}-member page, pick an address → new page with a suspected duplicate`,
    setup: async (username, n) => {
      await fetch(`${WORKER}/__user`, { method: "POST", body: JSON.stringify({ username, cityId: biggest.id }) });
      const house = 88800000 + n, city = 77700000 + n;
      const lat = paris.lat + 0.04 + n / 1e5, lon = paris.lon + 0.03;
      await post("/__osm", { key: `N${house}`, result: nominatim({ type: "node", id: house, name: "", display: `12, Rue Exemple, ${paris.name}, ${paris.country}`, lat, lon, country: paris.country, cc: paris.countryCode, state: paris.state, addresstype: "building", category: "building", osmType: "house" }) });
      await post("/__reverse", { lat, lon, result: nominatim({ type: "relation", id: city, name: paris.name, display: `${paris.name}, ${paris.state}, ${paris.country}`, lat: lat + 0.001, lon: lon + 0.001, country: paris.country, cc: paris.countryCode, state: paris.state, addresstype: "city", category: "boundary", osmType: "administrative" }) });
      return { pickId: `N${house}`, link: `R${city}/${slug(paris.name)}` };
    },
  },
];
const VARIANTS = [
  { label: "indexed lookups + split map, own work", dryWrites: true },
  { label: "indexed lookups + split map, + local R2 writes", dryWrites: false },
  // The page a move leaves is rendered by a second request (POST /api/render-page), measured apart.
  { label: "page left rendered by its own request, own work", dryWrites: true, leftLater: true },
  // Both pages rendered by requests of their own, after the sign-up.
  { label: "every page rendered by its own request, own work", dryWrites: true, allLater: true },
  // CHECK=1 only: real writes, nothing rendered by the sign-up nor its own requests: the repair does it all.
  { label: "every page left to the repair, R2 writes", dryWrites: false, allLater: true, noFollowUp: true },
] as const;

// --- inspector ---
const targets = (await (await fetch("http://127.0.0.1:9229/json")).json()) as { title: string; webSocketDebuggerUrl: string }[];
const target = targets.find((t) => t.title.includes("meet-hn-signup-prototype")) ?? targets[0];
const { default: WS } = await import("ws");
const ws: any = new WS(target.webSocketDebuggerUrl, { headers: { Origin: "http://localhost" } });
await new Promise((ok, ko) => (ws.on("open", ok), ws.on("error", ko)));
let nextId = 1;
const pending = new Map<number, (v: any) => void>();
ws.on("message", (d: any) => {
  const m = JSON.parse(String(d));
  if (m.id && pending.has(m.id)) (pending.get(m.id)!(m.result ?? m.error), pending.delete(m.id));
});
const cdp = (method: string, params: object = {}) => new Promise<any>((ok) => { const id = nextId++; pending.set(id, ok); ws.send(JSON.stringify({ id, method, params })); });
await cdp("Profiler.enable");
await cdp("Profiler.setSamplingInterval", { interval: Number(process.env.INTERVAL ?? 50) }); // µs

function split(p: any) {
  const byId = new Map<number, any>(p.nodes.map((n: any) => [n.id, n]));
  const parent = new Map<number, number>();
  for (const n of p.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const s = { total: 0, own: 0, runtime: 0, gc: 0 };
  const self = new Map<string, number>();
  p.samples.forEach((sid: number, i: number) => {
    const dt = p.timeDeltas[i + 1] ?? 0;
    const n = byId.get(sid)!;
    const f = n.callFrame;
    if (f.functionName === "(idle)") return;
    s.total += dt;
    const k = `${f.functionName || "(anon)"} @ ${(f.url || "-").split("/").slice(-1)[0]}:${f.lineNumber}`;
    self.set(k, (self.get(k) ?? 0) + dt);
    if (f.functionName === "(garbage collector)") return void (s.gc += dt);
    let internal = false;
    for (let cur: any = n; cur; cur = parent.has(cur.id) ? byId.get(parent.get(cur.id)!) : null) if (String(cur.callFrame.url).startsWith("cloudflare-internal")) internal = true;
    const native = !f.url && f.functionName !== "(program)" && f.functionName !== "(root)";
    if (internal || native || f.functionName === "(program)") s.runtime += dt;
    else s.own += dt;
  });
  const top = [...self].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => `${(v / 1000).toFixed(2)} ${k}`);
  return { total: s.total / 1000, own: s.own / 1000, runtime: s.runtime / 1000, gc: s.gc / 1000, top };
}

let n = 0;
async function signUp(c: Case, v: (typeof VARIANTS)[number]) {
  const i = n++;
  const username = `proto-live-${Date.now()}-${i}`;
  const { pickId, link } = await c.setup(username, i);
  const about = `meet.hn/city/${link}<p>Socials:<p>- github.com/${username}<p>- x.com/${username}<p>- ${username}.at.hn<p>- linkedin.com/in/${username}<p>Interests:<p>Programming, Open Source, Hiking<p>---`;
  await post("/__hn", { username, about });
  await cdp("Profiler.start");
  const leftLater = "leftLater" in v && v.leftLater;
  const allLater = "allLater" in v && v.allLater;
  const res = await fetch(`${WORKER}/api/signup-live`, { method: "POST", body: JSON.stringify({ username, pickId, dryWrites: v.dryWrites, leftLater, allLater }) });
  const body = (await res.json()) as any;
  const { profile } = await cdp("Profiler.stop");
  if (!body.ok) throw new Error(`${c.label}: ${JSON.stringify(body)}`);
  // The render requests that follow (one per page not rendered by the sign-up): the costliest one.
  let second: ReturnType<typeof split> | null = null;
  for (const id of "noFollowUp" in v ? [] : (body.leftLater ?? [])) {
    await cdp("Profiler.start");
    const r2 = (await (await fetch(`${WORKER}/api/render-page`, { method: "POST", body: JSON.stringify({ id, dryWrites: v.dryWrites }) })).json()) as any;
    const { profile: p2 } = await cdp("Profiler.stop");
    if (!r2.ok) throw new Error(`render-page ${JSON.stringify(r2)}`);
    const s = split(p2);
    if (!second || s.total > second.total) second = s;
  }
  if (process.env.PROFILES) fs.writeFileSync(`${process.env.PROFILES}/${CASES.indexOf(c)}-${VARIANTS.indexOf(v)}-${i}.cpuprofile`, JSON.stringify(profile));
  // CHECK=1: with real writes, the map files must agree with D1 (counts, places on the map).
  if (process.env.CHECK && !v.dryWrites) {
    const k = (await (await fetch(`${WORKER}/__check-live`, { method: "POST", body: JSON.stringify({ sample: 0 }) })).json()) as any;
    const counts = (await (await fetch(`${WORKER}/map/counts.json`)).json()) as any;
    console.error(`check ${c.label.slice(0, 12)}: countsWrong ${k.countsWrong.length}, notOnMap ${k.notOnMap.length}, added ${counts.added.map((a: any) => a.id).join(",") || "-"}`);
    if (k.countsWrong.length || k.notOnMap.length) throw new Error(`map files disagree with D1: ${JSON.stringify(k)}`);
    // The repair: every mark either answered by its file's stamp or redone, then none left.
    const r1 = (await (await fetch(`${WORKER}/__repair`, { method: "POST", body: JSON.stringify({ olderThanMs: -1000, redo: 20 }) })).json()) as any;
    const r2 = (await (await fetch(`${WORKER}/__repair`, { method: "POST", body: JSON.stringify({ olderThanMs: -1000, redo: 20 }) })).json()) as any;
    console.error(`  repair: marks ${r1.marks}, cleared ${r1.cleared}, redone ${r1.redone}, left ${r1.left}; again: marks ${r2.marks}`);
    if (r1.left || r2.marks) throw new Error(`repair left marks: ${JSON.stringify({ r1, r2 })}`);
    // Each page the sign-up left: as the repair wrote it = as a render from D1 now writes it.
    for (const id of body.leftLater as string[]) {
      const path = (await (await fetch(`${WORKER}/__path?id=${id}`)).text());
      const a = await (await fetch(`${WORKER}${path}`)).text();
      const rr = (await (await fetch(`${WORKER}/api/render-page`, { method: "POST", body: JSON.stringify({ id }) })).json()) as any;
      const b = await (await fetch(`${WORKER}${path}`)).text();
      if (!rr.ok || a !== b || !a) throw new Error(`page ${id} after the repair differs from a fresh render`);
    }
    console.error(`  pages the repair rendered match a fresh render: ${body.leftLater.length}`);
  }
  // Back to the seeded state (not profiled): the new page, the redirect, the test users.
  await fetch(`${WORKER}/__reset`, { method: "POST", body: JSON.stringify({ pages: [`R${77700000 + i}`], redirects: [`R${99900000 + i}`] }) });
  return { ...split(profile), body, second };
}

const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const p90 = (a: number[]) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * 0.9))];
const rows: any[] = [];
// VARIANTS=0,2 runs only those (by index).
const ONLY = process.env.VARIANTS?.split(",").map(Number);
for (const v of VARIANTS.filter((_, i) => !ONLY || ONLY.includes(i)))
  for (const c of CASES) {
    const runs = [];
    for (let k = 0; k < RUNS; k++) runs.push(await signUp(c, v));
    const warm = runs.slice(1);
    const last = runs.at(-1)!.body;
    const row = {
      variant: v.label, case: c.label,
      resolution: last.resolution, kind: last.kind, pages: last.pages, users: last.users,
      firstRunMs: +runs[0].total.toFixed(2),
      warmMedianMs: +median(warm.map((r) => r.total)).toFixed(2),
      warmP90Ms: +p90(warm.map((r) => r.total)).toFixed(2),
      warmMaxMs: +Math.max(...warm.map((r) => r.total)).toFixed(2),
      ownJsMs: +median(warm.map((r) => r.own)).toFixed(2), runtimeMs: +median(warm.map((r) => r.runtime)).toFixed(2), gcMs: +median(warm.map((r) => r.gc)).toFixed(2),
      calls: last.calls, d1Rows: last.d1Rows, redirectsWritten: last.redirectsWritten, suspects: last.suspects,
      htmlKB: +(last.htmlBytes / 1024).toFixed(1), countsKB: +(last.countsBytes / 1024).toFixed(1), pagesRead: last.pagesRead, zoomsChanged: last.zoomsChanged,
      topSelfMs: runs.at(-1)!.top,
      ...(warm[0].second ? { secondRequestMedianMs: +median(warm.map((r) => r.second!.total)).toFixed(2), secondRequestP90Ms: +p90(warm.map((r) => r.second!.total)).toFixed(2), secondRequestMaxMs: +Math.max(...warm.map((r) => r.second!.total)).toFixed(2) } : {}),
    };
    rows.push(row);
    console.log(JSON.stringify(row));
  }
ws.close();
if (process.env.OUT) fs.writeFileSync(process.env.OUT, JSON.stringify(rows, null, 2));
