// Measures the CPU time of one sign-up in the local Worker (workerd), with
// waits on the network and on D1/R2 excluded: a V8 CPU profile of the Worker's
// isolate is taken around each request, through wrangler dev's inspector, and
// only the samples where the isolate was busy are summed ("(idle)" dropped;
// garbage collection and native "(program)" time kept).
//   wrangler dev --local (port 8787, inspector 9229) and scripts/mock.ts must run.
//   npm run measure -- [runs]

const WORKER = "http://127.0.0.1:8787";
const MOCK = "http://127.0.0.1:8788";
const INSPECTOR = "http://127.0.0.1:9229";
const RUNS = Number(process.argv[2] ?? 7);

type Case = { label: string; cityId: string; slug: string; maxPages?: number };
const CASES: Case[] = [
  { label: "typical: Bengaluru (1 page, 36 people)", cityId: "R7902476", slug: "Bengaluru" },
  { label: "busiest page: Berlin", cityId: "R62422", slug: "Berlin" },
  { label: "~25 pages (Germany, capped at 25)", cityId: "R51477", slug: "Germany", maxPages: 25 },
  { label: "worst: Germany (itself + 74 pages)", cityId: "R51477", slug: "Germany" },
];
// dryWrites: the Worker's own work only. The local R2 simulator runs on the
// same thread as the Worker, so real local writes add its time too (an upper
// bound; production R2 runs elsewhere).
const VARIANTS = [
  { label: "template, own work", render: "template", reparse: false, dryWrites: true },
  { label: "template, + local R2 writes", render: "template", reparse: false, dryWrites: false },
  { label: "template, re-parse abouts", render: "template", reparse: true, dryWrites: true },
  { label: "React renderToString", render: "react", reparse: false, dryWrites: true },
] as const;

// --- inspector (Chrome DevTools Protocol) ---
const targets = (await (await fetch(`${INSPECTOR}/json`)).json()) as { title: string; webSocketDebuggerUrl: string }[];
const target = targets.find((t) => t.title.includes("meet-hn-signup-prototype")) ?? targets[0];
// wrangler's inspector proxy wants an Origin header, which the global WebSocket can't set.
const { default: WS } = await import("ws");
const ws = new WS(target.webSocketDebuggerUrl, { headers: { Origin: "http://localhost" } }) as unknown as WebSocket;
await new Promise((ok, ko) => ((ws.onopen = ok), (ws.onerror = ko)));
let nextId = 1;
const pending = new Map<number, (v: any) => void>();
ws.onmessage = (e) => {
  const m = JSON.parse(String(e.data));
  if (m.id && pending.has(m.id)) (pending.get(m.id)!(m.result ?? m.error), pending.delete(m.id));
};
const cdp = (method: string, params: object = {}) =>
  new Promise<any>((ok) => {
    const id = nextId++;
    pending.set(id, ok);
    ws.send(JSON.stringify({ id, method, params }));
  });
await cdp("Profiler.enable");
await cdp("Profiler.setSamplingInterval", { interval: Number(process.env.INTERVAL ?? 50) }); // µs

type Profile = { nodes: { id: number; callFrame: { functionName: string; url: string } }[]; samples: number[]; timeDeltas: number[] };
function busyMs(p: Profile) {
  const byId = new Map(p.nodes.map((n) => [n.id, n]));
  let busy = 0;
  const self = new Map<string, number>();
  p.samples.forEach((s, i) => {
    const n = byId.get(s)!;
    const dt = p.timeDeltas[i + 1] ?? 0; // a sample's delta is the time until the next one
    if (n.callFrame.functionName === "(idle)") return;
    busy += dt;
    const key = n.callFrame.functionName || "(anonymous)";
    self.set(key, (self.get(key) ?? 0) + dt);
  });
  const top = [...self].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, v]) => `${k} ${(v / 1000).toFixed(2)}`);
  return { ms: busy / 1000, top };
}

let n = 0;
async function signUp(c: Case, v: (typeof VARIANTS)[number]) {
  const username = `proto-${Date.now()}-${n++}`;
  const about = `meet.hn/city/${c.cityId}/${c.slug}<p>Socials:<p>- github.com/${username}<p>- x.com/${username}<p>- ${username}.at.hn<p>- linkedin.com/in/${username}<p>Interests:<p>Programming, Open Source, Hiking<p>---`;
  await fetch(`${MOCK}/__hn`, { method: "POST", body: JSON.stringify({ username, about }) });
  await cdp("Profiler.start");
  const t0 = performance.now();
  const res = await fetch(`${WORKER}/api/signup-direct`, {
    method: "POST",
    body: JSON.stringify({ username, cityId: c.cityId, render: v.render, reparse: v.reparse, dryWrites: v.dryWrites, maxPages: c.maxPages }),
  });
  const body = (await res.json()) as any;
  const wall = performance.now() - t0;
  const { profile } = await cdp("Profiler.stop");
  if (!body.ok) throw new Error(JSON.stringify(body));
  return { ...busyMs(profile), wall, body };
}

const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const results: any[] = [];
for (const v of VARIANTS) {
  for (const c of CASES) {
    const runs = [];
    for (let i = 0; i < RUNS; i++) runs.push(await signUp(c, v));
    const warm = runs.slice(1).map((r) => r.ms);
    const last = runs.at(-1)!;
    const row = {
      variant: v.label,
      case: c.label,
      pages: last.body.pages,
      users: last.body.users,
      firstRunMs: +runs[0].ms.toFixed(2),
      warmMedianMs: +median(warm).toFixed(2),
      warmMaxMs: +Math.max(...warm).toFixed(2),
      wallMedianMs: +median(runs.slice(1).map((r) => r.wall)).toFixed(1),
      calls: last.body.calls,
      d1Rows: last.body.d1Rows,
      htmlKB: +(last.body.htmlBytes / 1024).toFixed(1),
      mapKB: +(last.body.mapBytes / 1024).toFixed(1),
      topSelfMs: last.top,
    };
    results.push(row);
    console.log(JSON.stringify(row));
  }
}
ws.close();
const out = process.env.OUT;
if (out) (await import("node:fs")).writeFileSync(out, JSON.stringify(results, null, 2));
