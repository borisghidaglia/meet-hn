// CPU time of each step of the Workflow sign-up, in the local Worker.
// Same method as measure.ts (a V8 CPU profile of the Worker's isolate through
// wrangler dev's inspector; idle samples dropped), each sample attributed to
// the step function on its stack; a sleep between steps (gapMs) separates the
// render chunks in time.
//   wrangler dev --local (port 8787, inspector 9229) and scripts/mock.ts must run.
//   node --experimental-strip-types scripts/measure-wf.ts [runs]

const WORKER = "http://127.0.0.1:8787";
const MOCK = "http://127.0.0.1:8788";
const RUNS = Number(process.argv[2] ?? 5);
const GAP_MS = 1500;
const CHUNK = Number(process.env.CHUNK ?? 10);

type Case = { label: string; cityId: string; slug: string; pages: number; maxPages?: number };
const CASES: Case[] = [
  { label: "typical: Bengaluru", cityId: "R7902476", slug: "Bengaluru", pages: 1 },
  { label: "Berlin", cityId: "R62422", slug: "Berlin", pages: 3 },
  { label: "~25 pages (Germany capped)", cityId: "R51477", slug: "Germany", pages: 25, maxPages: 25 },
  { label: "worst: Germany (75 pages)", cityId: "R51477", slug: "Germany", pages: 75 },
];

const targets = (await (await fetch("http://127.0.0.1:9229/json")).json()) as { title: string; webSocketDebuggerUrl: string }[];
const target = targets.find((t) => t.title.includes("meet-hn-signup-prototype")) ?? targets[0];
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
await cdp("Profiler.setSamplingInterval", { interval: 50 });

type Profile = { startTime: number; nodes: { id: number; children?: number[]; callFrame: { functionName: string } }[]; samples: number[]; timeDeltas: number[] };
// CPU per step: each busy sample goes to the step function on its call stack
// (resumed async frames stay on the stack). Render chunks all run renderChunk,
// so they are told apart by time: >700 ms between renderChunk samples = next chunk.
// Busy samples under none of these are the Workflow runtime and the local
// simulators ("other"), reported apart.
const STEP_FN: Record<string, string> = { startSignUp: "request", save: "save", updateMap: "map", renderChunk: "render", purge: "purge" };
function perStep(p: Profile) {
  const byId = new Map(p.nodes.map((n) => [n.id, n]));
  const parent = new Map<number, number>();
  for (const n of p.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const stepOf = new Map<number, string>();
  const find = (id: number): string => {
    if (stepOf.has(id)) return stepOf.get(id)!;
    const fn = byId.get(id)!.callFrame.functionName;
    const r = STEP_FN[fn] ?? (parent.has(id) ? find(parent.get(id)!) : "other");
    stepOf.set(id, r);
    return r;
  };
  const out: Record<string, number> = { request: 0, save: 0, map: 0, purge: 0, other: 0 };
  const renders: number[] = [];
  let t = p.startTime;
  let lastRender = -Infinity;
  p.samples.forEach((s, i) => {
    t += p.timeDeltas[i];
    // A sample before a wait carries the whole wait (no samples while parked): cap at 0.5 ms (sampling is every 50 µs).
    const dt = Math.min(p.timeDeltas[i + 1] ?? 0, 500) / 1000;
    const fn = byId.get(s)!.callFrame.functionName;
    if (fn === "(idle)") return;
    const k = find(s);
    if (k !== "render") return void (out[k] += dt);
    if (t - lastRender > 700_000) renders.push(0);
    renders[renders.length - 1] += dt;
    lastRender = t;
  });
  renders.forEach((ms, i) => (out[`render-${i}`] = ms));
  return out;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let n = 0;
async function run(c: Case) {
  const username = `wf-${Date.now()}-${n++}`;
  const about = `meet.hn/city/${c.cityId}/${c.slug}<p>Socials:<p>- github.com/${username}<p>- x.com/${username}<p>- ${username}.at.hn<p>- linkedin.com/in/${username}<p>Interests:<p>Programming, Open Source, Hiking<p>---`;
  await fetch(`${MOCK}/__hn`, { method: "POST", body: JSON.stringify({ username, about }) });
  const chunks = Math.ceil(c.pages / CHUNK);
  const labels = ["request", "save", "map", ...Array.from({ length: chunks }, (_, i) => `render-${i}`), "purge"];
  await cdp("Profiler.start");
  const res = (await (await fetch(`${WORKER}/api/signup`, { method: "POST", body: JSON.stringify({ username, cityId: c.cityId, maxPages: c.maxPages, chunk: CHUNK, gapMs: GAP_MS }) })).json()) as any;
  await sleep((labels.length - 1) * (GAP_MS + 400) + 1500);
  const { profile } = await cdp("Profiler.stop");
  const status = (await (await fetch(`${WORKER}/__status?id=${res.instanceId}`)).json()) as any;
  if (status.status !== "complete") throw new Error(`not complete: ${JSON.stringify(status).slice(0, 300)}`);
  const ms = perStep(profile);
  const steps = labels.filter((l) => l in ms).length;
  if (steps !== labels.length) console.error(`  ${c.label}: found ${Object.keys(ms).join(",")}`);
  return { labels, ms, ok: steps === labels.length, output: status.output };
}

const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const results: any[] = [];
for (const c of CASES) {
  const runs = [];
  for (let i = 0; i < RUNS; i++) runs.push(await run(c));
  const ok = runs.slice(1).filter((r) => r.ok); // first run warms up
  const labels = runs[0].labels;
  const perStep = Object.fromEntries([...labels, "other"].map((l) => [l, +median(ok.map((r) => r.ms[l])).toFixed(2)]));
  const renders = labels.filter((l) => l.startsWith("render-")).map((l) => perStep[l]);
  const row = {
    case: c.label,
    pages: c.pages,
    steps: labels.length - 1,
    runsUsed: ok.length,
    perStepMs: perStep,
    maxStepMs: Math.max(...labels.slice(1).map((l) => perStep[l])),
    renderStepMedianMs: +median(renders).toFixed(2),
    totalOwnMs: +labels.reduce((s, l) => s + perStep[l], 0).toFixed(2),
    output: runs.at(-1)!.output,
  };
  results.push(row);
  console.log(JSON.stringify(row));
}
ws.close();
if (process.env.OUT) (await import("node:fs")).writeFileSync(process.env.OUT, JSON.stringify(results, null, 2));
