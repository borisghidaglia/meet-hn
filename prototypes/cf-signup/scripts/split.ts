// Splits each sign-up's CPU into: the Worker's own JavaScript, the D1/R2/fetch
// client code inside the runtime (native frames and cloudflare-internal
// modules; locally this also includes simulator work on the same thread), and
// garbage collection. Template renderer, files encoded but not sent to the
// local R2 simulator.   npm run measure is the per-variant table; this is the split.
const { default: WS } = await import("ws");
const targets = (await (await fetch("http://127.0.0.1:9229/json")).json()) as any[];
const ws: any = new WS(targets[0].webSocketDebuggerUrl, { headers: { Origin: "http://localhost" } });
await new Promise((ok) => ws.on("open", ok));
let id = 1; const pend = new Map();
ws.on("message", (d: any) => { const m = JSON.parse(String(d)); if (pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); } });
const cdp = (method: string, params = {}) => new Promise<any>((ok) => { const i = id++; pend.set(i, ok); ws.send(JSON.stringify({ id: i, method, params })); });
await cdp("Profiler.enable"); await cdp("Profiler.setSamplingInterval", { interval: Number(process.env.INTERVAL ?? 50) });
const CASES = [["R7902476", "Bengaluru"], ["R62422", "Berlin"], ["R51477", "Germany", 25], ["R51477", "Germany"]] as const;
const RUNS = Number(process.argv[2] ?? 9);
const med = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
for (const [cityId, slug, maxPages] of CASES) {
  const acc: Record<string, number[]> = { total: [], own: [], runtime: [], gc: [] };
  let pages = 0;
  for (let k = 0; k < RUNS; k++) {
    const username = `split-${Date.now()}-${k}`;
    await fetch("http://127.0.0.1:8788/__hn", { method: "POST", body: JSON.stringify({ username, about: `meet.hn/city/${cityId}/${slug}<p>Socials:<p>- github.com/${username}<p>---` }) });
    await cdp("Profiler.start");
    const r = await (await fetch("http://127.0.0.1:8787/api/signup-direct", { method: "POST", body: JSON.stringify({ username, cityId, maxPages, dryWrites: true }) })).json();
    const { profile } = await cdp("Profiler.stop");
    pages = r.pages;
    const byId = new Map(profile.nodes.map((n: any) => [n.id, n]));
    const parent = new Map<number, number>(); for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
    const s = { total: 0, own: 0, runtime: 0, gc: 0 };
    profile.samples.forEach((sid: number, i: number) => {
      const dt = profile.timeDeltas[i + 1] ?? 0; const n: any = byId.get(sid); const f = n.callFrame;
      if (f.functionName === "(idle)") return;
      s.total += dt;
      if (f.functionName === "(garbage collector)") return void (s.gc += dt);
      let inInternal = false; for (let cur: any = n; cur; cur = parent.has(cur.id) ? byId.get(parent.get(cur.id)!) : null) if (String(cur.callFrame.url).startsWith("cloudflare-internal")) inInternal = true;
      const native = !f.url && f.functionName !== "(program)" && f.functionName !== "(root)";
      if (inInternal || native || f.functionName === "(program)") s.runtime += dt; else s.own += dt;
    });
    for (const k2 of Object.keys(s)) acc[k2].push((s as any)[k2] / 1000);
  }
  const w = (k: string) => med(acc[k].slice(1)).toFixed(1);
  console.log(`${slug}${maxPages ? " (25)" : ""}: ${pages} pages | total ${w("total")} ms = own JS ${w("own")} + runtime/bindings ${w("runtime")} + GC ${w("gc")}`);
}
ws.close();
