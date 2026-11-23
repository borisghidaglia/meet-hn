// One profiled sign-up, printing busy time by script URL and the top frames,
// to tell the Worker's own code from the local binding simulators.
const { default: WS } = await import("ws");
const targets = (await (await fetch("http://127.0.0.1:9229/json")).json()) as any[];
const ws: any = new WS(targets[0].webSocketDebuggerUrl, { headers: { Origin: "http://localhost" } });
await new Promise((ok) => ws.on("open", ok));
let id = 1; const pend = new Map();
ws.on("message", (d: any) => { const m = JSON.parse(String(d)); if (pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); } });
const cdp = (method: string, params = {}) => new Promise<any>((ok) => { const i = id++; pend.set(i, ok); ws.send(JSON.stringify({ id: i, method, params })); });
await cdp("Profiler.enable"); await cdp("Profiler.setSamplingInterval", { interval: 50 });
const [cityId, slug, maxPages] = [process.argv[2] ?? "R51477", process.argv[3] ?? "Germany", process.argv[4]];
const username = `probe-${Date.now()}`;
await fetch("http://127.0.0.1:8788/__hn", { method: "POST", body: JSON.stringify({ username, about: `meet.hn/city/${cityId}/${slug}<p>Socials:<p>- github.com/${username}<p>---` }) });
await cdp("Profiler.start");
const r = await (await fetch("http://127.0.0.1:8787/api/signup-direct", { method: "POST", body: JSON.stringify({ username, cityId, maxPages: maxPages ? +maxPages : undefined, dryWrites: process.env.DRY === "1" }) })).json();
const { profile } = await cdp("Profiler.stop");
const byId = new Map(profile.nodes.map((n: any) => [n.id, n]));
const parent = new Map<number, number>(); for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
const byUrl = new Map<string, number>(); const top = new Map<string, number>(); let busy = 0;
profile.samples.forEach((s: number, i: number) => {
  const dt = profile.timeDeltas[i + 1] ?? 0; const n: any = byId.get(s);
  if (n.callFrame.functionName === "(idle)") return; busy += dt;
  // the nearest frame with a URL decides whose time it is
  let cur: any = n; while (cur && !cur.callFrame.url && parent.has(cur.id)) cur = byId.get(parent.get(cur.id)!);
  const u = (cur?.callFrame.url || n.callFrame.functionName).replace(/.*\/(\.wrangler|node_modules)\//, "$1/").slice(0, 90);
  byUrl.set(u, (byUrl.get(u) ?? 0) + dt);
  const k = `${n.callFrame.functionName || "(anon)"} @ ${(n.callFrame.url || "-").split("/").slice(-2).join("/")}:${n.callFrame.lineNumber}`;
  top.set(k, (top.get(k) ?? 0) + dt);
});
console.log("pages", r.pages, "busy ms", (busy / 1000).toFixed(2));
for (const [k, v] of [...byUrl].sort((a, b) => b[1] - a[1]).slice(0, 8)) console.log("  by script:", (v / 1000).toFixed(2), k);
for (const [k, v] of [...top].sort((a, b) => b[1] - a[1]).slice(0, 12)) console.log("  frame:", (v / 1000).toFixed(2), k);
ws.close();
