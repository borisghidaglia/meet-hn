// After scripts/build-ui.sh's Next build: the Worker's copy of the live UI.
//   ui/_next/static/…   the build's JS, CSS, fonts and images
//   ui/…                the app's public/ files
//   ui/_pages/*.html|rsc|segments the pages a sign-up never changes (the map, feedback,
//                        delete, not found), as Next prerendered them
//   src/ui/generated/template.json  what src/ui/page.ts fills in for a city
//                        page: Next's HTML and flight around the page's own
//                        part, from one prerendered city page, and the
//                        client modules a city page can use
//   src/ui/generated/*.ts the static images Socials imports
import fs from "node:fs";

import { flightFromHtml, parseFlight } from "./lib/flight.ts";

// UI_APP / TEMPLATE_OUT: another build's template only (hybrid/build.sh: the
// hybrid's own Next build, whose scripts its pages must load).
const APP = process.env.UI_APP ?? ".ui-app";
const ONLY = process.env.TEMPLATE_OUT;
const SERVER = `${APP}/.next/server/app`;
const OUT = "ui";
const GEN = "src/ui/generated";

if (!ONLY) {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.cpSync(`${APP}/public`, OUT, { recursive: true });
  fs.cpSync(`${APP}/.next/static`, `${OUT}/_next/static`, { recursive: true });
  fs.mkdirSync(`${OUT}/_pages`, { recursive: true });
  for (const p of ["index", "feedback", "delete", "_not-found"])
  {
    for (const ext of ["html", "rsc"]) fs.copyFileSync(`${SERVER}/${p}.${ext}`, `${OUT}/_pages/${p}.${ext}`);
    fs.cpSync(`${SERVER}/${p}.segments`, `${OUT}/_pages/${p}.segments`, { recursive: true }); // the router's per-segment prefetches
  }
  // The app's metadata routes (the favicon the pages link to, robots, sitemap), as built.
  for (const f of fs.readdirSync(SERVER)) if (f.endsWith(".body")) fs.copyFileSync(`${SERVER}/${f}`, `${OUT}/${f.slice(0, -5)}`);
}

// --- every prerendered city page ---
const pages: { file: string; id: string; slug: string }[] = [];
for (const id of fs.readdirSync(`${SERVER}/city`)) {
  const dir = `${SERVER}/city/${id}`;
  if (!fs.statSync(dir).isDirectory()) continue;
  for (const f of fs.readdirSync(dir)) if (f.endsWith(".html")) pages.push({ file: `${dir}/${f}`, id, slug: f.slice(0, -5) });
}

// The client modules city pages use, by export name, with their chunks.
const clients: Record<string, [number, string[], string]> = {};
for (const p of pages) {
  const f = parseFlight(fs.readFileSync(p.file.replace(/\.html$/, ".rsc"), "utf8"));
  const str = (v: string) => (v.startsWith("$") ? (f.rows.get(v.slice(1)) as string) : v);
  for (const [, v] of f.rows) {
    const c = (v as { $client?: [number, string[], string] })?.$client;
    if (!c) continue;
    const name = str(c[2]);
    const entry: [number, string[], string] = [c[0], c[1].map(str), name];
    const key = name === "" ? "Link" : name === "default" ? `default:${c[0]}` : name;
    clients[key] ??= entry;
  }
}
const NAMES = ["Link", "Image", "CopyToClipboardBtn", "InterestsSwitch", "InterestsProvider", "Popover", "PopoverTrigger", "PopoverContent", "PopoverAnchor", "PlaceSignUp", "HighlightMe"];
for (const n of ["Link", "Image", "CopyToClipboardBtn", "InterestsSwitch", "Popover", "PopoverTrigger", "PopoverContent", "PlaceSignUp", "HighlightMe"])
  if (!clients[n]) throw new Error(`no ${n} in the build's city pages`);

// --- the template, from one city page ---
const tplPage = pages.find((p) => p.id === "N11212641962") ?? pages[0];
const html = fs.readFileSync(tplPage.file, "utf8");
const rsc = fs.readFileSync(tplPage.file.replace(/\.html$/, ".rsc"), "utf8");
if (flightFromHtml(html) !== rsc) throw new Error("the page's HTML doesn't hold its .rsc");
const flight = parseFlight(rsc);

// Its metadata (title, description, canonical URL), to swap for placeholders.
const meta = /<title>([^<]*)<\/title><meta name="description" content="([^"]*)"\/><link rel="canonical" href="([^"]*)"\/>/.exec(html);
if (!meta) throw new Error("no metadata in the template page");
const unescapeHtml = (s: string) => s.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const [, titleH, descH, urlH] = meta;
const title = unescapeHtml(titleH), desc = unescapeHtml(descH), url = unescapeHtml(urlH);
const T = "\u0000T\u0000", D = "\u0000D\u0000", U = "\u0000U\u0000", ID = "\u0000I\u0000", SLUG = "\u0000S\u0000";
const swapAll = (s: string, from: string, to: string) => {
  if (!s.includes(from)) throw new Error(`template: ${JSON.stringify(from.slice(0, 60))} not found`);
  return s.split(from).join(to);
};

// HTML: before the page (with the metadata), after it up to the flight, and
// the end; the flight scripts are replaced by one.
const BOOT = "<script>(self.__next_f=self.__next_f||[]).push([0])</script>";
const pageStart = html.indexOf("</header>") + "</header>".length;
const pageEnd = html.lastIndexOf('<!--$--><!--/$--></div></div></div><div class="map-pane');
const boot = html.indexOf(BOOT);
if (pageStart < 9 || pageEnd < 0 || boot < 0) throw new Error("template page: markers not found");
let head = html.slice(0, pageStart);
const metaStart = head.indexOf("<title>"), metaEnd = head.indexOf('<link rel="icon"');
let metaHtml = head.slice(metaStart, metaEnd);
metaHtml = swapAll(swapAll(swapAll(metaHtml, titleH, T), descH, D), urlH, U);
const tail = html.slice(boot + BOOT.length).replace(/<script>self\.__next_f\.push\(\[1,[\s\S]*?\]\)<\/script>/g, "");
if (tail !== "</body></html>") throw new Error(`template page: unexpected end ${tail.slice(0, 80)}`);

// Flight: every row but the page's own (and the rows only it uses); the route
// (id and name), the metadata as placeholders.
const refs = (body: string) => [...body.matchAll(/"\$[LQ@]?([0-9a-f]+)(?::[^"]*)?"/g)].map((m) => m[1]);
const rowOf = (pred: (v: string) => boolean) => [...flight.raw].find(([, v]) => pred(v))?.[0];
const pageSeg = rowOf((v) => v.startsWith('[["children",{"s":"__PAGE__"'))!;
const pageWrap = (JSON.parse(flight.raw.get(pageSeg)!)[0][1].d.r as string).slice(2);
const pageRow = (JSON.parse(flight.raw.get(pageWrap)!)[3].children[0] as string).slice(2);
const fragment = rowOf((v) => v === '"$Sreact.fragment"')!;
const suspense = rowOf((v) => v === '"$Sreact.suspense"')!;
const keep = new Set<string>();
const visit = (id: string) => {
  if (keep.has(id) || id === pageRow || !flight.raw.has(id)) return;
  keep.add(id);
  const body = flight.raw.get(id)!;
  if (!body.startsWith("T")) for (const r of refs(body)) visit(r);
};
visit("0");
// Rebuild the text in its order: rows are "id:body\n", text rows "id:T<len>,<text>" (no newline).
let tplFlight = "";
{
  const buf = Buffer.from(rsc, "utf8");
  let i = 0;
  while (i < buf.length) {
    const colon = buf.indexOf(0x3a, i);
    const id = buf.toString("utf8", i, colon);
    let end: number;
    if (buf[colon + 1] === 0x54) { const comma = buf.indexOf(0x2c, colon); end = comma + 1 + parseInt(buf.toString("utf8", colon + 2, comma), 16); }
    else { const nl = buf.indexOf(0x0a, colon); end = nl < 0 ? buf.length : nl + 1; }
    const piece = buf.toString("utf8", i, end);
    if (id === "" || keep.has(id)) tplFlight += piece;
    i = end;
  }
}
const enc = (s: string) => encodeURIComponent(s).replaceAll("%2C", ",");
const idSeg = enc(tplPage.id), slugSeg = enc(decodeURIComponent(tplPage.slug));
tplFlight = swapAll(tplFlight, `"c":["","city",${JSON.stringify(idSeg)},${JSON.stringify(slugSeg)}]`, `"c":["","city",${ID},${SLUG}]`);
tplFlight = swapAll(tplFlight, `"k":${JSON.stringify(idSeg)}`, `"k":${ID}`);
tplFlight = swapAll(tplFlight, `"k":${JSON.stringify(slugSeg)}`, `"k":${SLUG}`);
const j = (s: string) => JSON.stringify(s);
tplFlight = swapAll(swapAll(swapAll(tplFlight, j(title), T), j(desc), D), j(url), U);
if (refs(tplFlight).includes(pageRow) === false) throw new Error("template: the page row isn't referenced");

// The router's first prefetch of a city page (its route tree), the route as placeholders.
let tree = fs.readFileSync(tplPage.file.replace(/\.html$/, ".segments/_tree.segment.rsc"), "utf8");
tree = swapAll(tree, `"k":${JSON.stringify(idSeg)}`, `"k":${ID}`);
tree = swapAll(tree, `"k":${JSON.stringify(slugSeg)}`, `"k":${SLUG}`);

const template = {
  from: tplPage.file.replace(`${SERVER}/`, ""),
  tree,
  html: { before: head.slice(0, metaStart), meta: metaHtml, afterMeta: head.slice(metaEnd), afterPage: html.slice(pageEnd, boot + BOOT.length), end: tail },
  flight: tplFlight,
  rows: { page: pageRow, fragment, suspense },
  clients: Object.fromEntries(NAMES.filter((n) => clients[n]).map((n) => [n, clients[n]])),
};
if (!ONLY) fs.mkdirSync(GEN, { recursive: true });
const mediaOut: Record<string, object> = {};
// Socials' static images (next/image imports), as the build gives them.
const media = fs.readdirSync(`${APP}/.next/static/media`);
for (const [file, out] of [["at.hn.png", "at.hn.ts"], ["cal.com-twitter-pp.jpg", "cal.com.ts"]] as const) {
  const [stem, ext] = [file.slice(0, file.lastIndexOf(".")), file.slice(file.lastIndexOf("."))];
  const built = media.find((m) => m.startsWith(`${stem}.`) && m.endsWith(ext));
  if (!built) throw new Error(`no ${file} in the build`);
  // The page's own flight has the full import (with its blur data), when one uses it.
  let src: unknown = null;
  for (const p of pages) {
    const t = fs.readFileSync(p.file.replace(/\.html$/, ".rsc"), "utf8");
    const m = new RegExp(`\\{"src":"/_next/static/media/${built.replace(/[.]/g, "\\.")}"[^}]*\\}`).exec(t);
    if (m) { src = JSON.parse(m[0]); break; }
  }
  src ??= { src: `/_next/static/media/${built}`, width: 0, height: 0 }; // never on a page (at.hn is left out)
  mediaOut[file] = src as object;
  if (!ONLY) fs.writeFileSync(`${GEN}/${out}`, `// Generated by scripts/ui-assets.ts from the Next build: ${file} as next/image imports it.\nexport default ${JSON.stringify(src)};\n`);
}
fs.writeFileSync(ONLY ?? `${GEN}/template.json`, JSON.stringify({ ...template, media: mediaOut }));

console.log(`ui/: ${pages.length} city pages in the build; template from ${template.from}; clients ${Object.keys(template.clients).join(", ")}`);
