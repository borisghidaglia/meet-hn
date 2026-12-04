// Is every city page the Worker serves the page Next prerenders? For each page
// of the Next build (scripts/build-ui.sh, same data), the Worker's page
// (wrangler dev on 8787, after POST /__rebuild {render:true,reparse:true}):
//   - its HTML without the flight scripts, byte for byte;
//   - its flight (the RSC payload in those scripts, and what an RSC request
//     returns), as the tree it describes once every reference is resolved;
//   - the flight's <script> is what Next's own escaping writes for it;
//   - the RSC response equals the flight in the HTML;
//   - the route tree the router prefetches first (_tree) is Next's.
// Differences go to OUT (default .seed/check-ui.txt), not to the console.
//   node --experimental-strip-types --no-warnings scripts/check-ui.ts [limit]
import fs from "node:fs";

import { flightFromHtml, parseFlight, resolve } from "./lib/flight.ts";
import { createRequire } from "node:module";
// Next's own escaping of the flight inside a <script> (app-render/use-flight-response.js).
const { htmlEscapeJsonString } = createRequire(import.meta.url)("../../../node_modules/next/dist/shared/lib/htmlescape.js") as { htmlEscapeJsonString: (s: string) => string };

const WORKER = process.env.WORKER ?? "http://127.0.0.1:8787"; // the hybrid: its edge Worker (8796)
const SERVER = process.env.SERVER ?? ".ui-app/.next/server/app"; // the hybrid: .hybrid-app/.next/server/app
const OUT = process.env.OUT ?? ".seed/check-ui.txt";
const LIMIT = Number(process.argv[2] ?? Infinity);

const pages: string[] = [];
for (const id of fs.readdirSync(`${SERVER}/city`)) {
  const dir = `${SERVER}/city/${id}`;
  if (fs.statSync(dir).isDirectory()) for (const f of fs.readdirSync(dir)) if (f.endsWith(".html")) pages.push(`/city/${id}/${f.slice(0, -5)}`);
}
const strip = (html: string) => html.replace(/<script>self\.__next_f\.push\(\[1,[\s\S]*?\]\)<\/script>/g, "");
const tree = (flight: string) => { const f = parseFlight(flight); return JSON.stringify(resolve(f, f.rows.get("0"))); };
const firstDiff = (a: string, b: string) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return i; };

let ok = 0, n = 0;
const out: string[] = [];
const kinds = new Map<string, number>();
for (const path of pages.slice(0, LIMIT)) {
  n++;
  const file = `${SERVER}${decodeURIComponent(path)}`;
  const gold = fs.readFileSync(`${file}.html`, "utf8");
  const res = await fetch(`${WORKER}${path}`);
  const mine = await res.text();
  const problems: string[] = [];
  if (res.status !== 200) problems.push(`status ${res.status}`);
  else {
    const [g, m] = [strip(gold), strip(mine)];
    if (g !== m) {
      const i = firstDiff(g, m);
      problems.push(`html at ${i}/${g.length}:\n  next:   ${JSON.stringify(g.slice(Math.max(0, i - 120), i + 120))}\n  worker: ${JSON.stringify(m.slice(Math.max(0, i - 120), i + 120))}`);
    }
    const [gt, mt] = [tree(flightFromHtml(gold)), tree(flightFromHtml(mine))];
    if (gt !== mt) {
      const i = firstDiff(gt, mt);
      problems.push(`flight at ${i}/${gt.length}:\n  next:   ${JSON.stringify(gt.slice(Math.max(0, i - 160), i + 160))}\n  worker: ${JSON.stringify(mt.slice(Math.max(0, i - 160), i + 160))}`);
    }
    // Every flight script exactly as Next would write it for that flight.
    const scripts = [...mine.matchAll(/<script>self\.__next_f\.push\(\[1,[\s\S]*?\]\)<\/script>/g)].map((m) => m[0]);
    if (scripts.length !== 1 || scripts[0] !== `<script>self.__next_f.push(${htmlEscapeJsonString(JSON.stringify([1, flightFromHtml(mine)]))})</script>`) problems.push("script escaping differs from Next's");
    const rsc = await (await fetch(`${WORKER}${path}`, { headers: { RSC: "1" } })).text();
    if (rsc !== flightFromHtml(mine)) problems.push("rsc response differs from the HTML's flight");
    const routeTree = await (await fetch(`${WORKER}${path}`, { headers: { RSC: "1", "Next-Router-Prefetch": "1", "Next-Router-Segment-Prefetch": "/_tree" } })).text();
    if (routeTree !== fs.readFileSync(`${file}.segments/_tree.segment.rsc`, "utf8")) problems.push("route tree (_tree prefetch) differs from Next's");
  }
  if (problems.length === 0) ok++;
  else {
    out.push(`== ${path}\n${problems.join("\n")}`);
    for (const p of problems) kinds.set(p.split(" ")[0], (kinds.get(p.split(" ")[0]) ?? 0) + 1);
  }
}
fs.writeFileSync(OUT, out.join("\n\n"));
console.log(JSON.stringify({ pages: n, identical: ok, differ: n - ok, byKind: Object.fromEntries(kinds), details: OUT }));
