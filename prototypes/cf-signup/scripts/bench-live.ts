// CPU of each piece of the live sign-up on its own (src/live.ts bench), profiled
// as scripts/measure-live.ts does.   npm run bench-live -- [runs]
const RUNS = Number(process.argv[2] ?? 15);
const WHAT = ["empty", "d1-one", "fetch-one", "map", "directory-file-get", "directory-file", "directory-d1", "render-56"];
const targets = (await (await fetch("http://127.0.0.1:9229/json")).json()) as any[];
const { default: WS } = await import("ws");
const ws: any = new WS(targets[0].webSocketDebuggerUrl, { headers: { Origin: "http://localhost" } });
await new Promise((ok) => ws.on("open", ok));
let id = 1;
const pend = new Map();
ws.on("message", (d: any) => { const m = JSON.parse(String(d)); if (pend.has(m.id)) (pend.get(m.id)(m.result), pend.delete(m.id)); });
const cdp = (method: string, params = {}) => new Promise<any>((ok) => { const i = id++; pend.set(i, ok); ws.send(JSON.stringify({ id: i, method, params })); });
await cdp("Profiler.enable");
await cdp("Profiler.setSamplingInterval", { interval: Number(process.env.INTERVAL ?? 50) });
const busy = (p: any) => {
  const byId = new Map(p.nodes.map((n: any) => [n.id, n]));
  let t = 0, prog = 0;
  p.samples.forEach((s: number, i: number) => {
    const f = (byId.get(s) as any).callFrame;
    if (f.functionName === "(idle)") return;
    t += p.timeDeltas[i + 1] ?? 0;
    if (f.functionName === "(program)") prog += p.timeDeltas[i + 1] ?? 0;
  });
  return [t / 1000, prog / 1000];
};
const med = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
for (const w of WHAT) {
  const ms: number[] = [], prog: number[] = [];
  for (let k = 0; k < RUNS; k++) {
    await cdp("Profiler.start");
    const r = await (await fetch(`http://127.0.0.1:8787/__bench?what=${w}`)).json();
    const { profile } = await cdp("Profiler.stop");
    if (!r.ok) throw new Error(w);
    const [t, p] = busy(profile);
    ms.push(t); prog.push(p);
  }
  console.log(`${w.padEnd(20)} median ${med(ms.slice(1)).toFixed(2)} ms  (of which "(program)" ${med(prog.slice(1)).toFixed(2)})  min ${Math.min(...ms.slice(1)).toFixed(2)}`);
}
ws.close();
