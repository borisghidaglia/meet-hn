// Is the flight inside the Worker's pages escaped exactly as Next escapes it?
//   1. src/ui/escape.ts against Next's own htmlEscapeJsonString (the function
//      Next applies to JSON.stringify([1, chunk])): every UTF-16 code unit
//      alone, hostile strings, random mixes, and a real page's flight.
//   2. End to end, with hostile members: the same users (usernames and
//      profiles holding </script>, <!--, U+2028, &, quotes, a leading $) added
//      to one page in the prototype's D1 and in the reference Next server's
//      local DynamoDB; Next re-renders the page (its real React), and the two
//      pages are compared: the HTML outside the flight byte for byte, the
//      flight as a tree, every flight <script> as Next's formula gives it,
//      and no "<" or line separator inside any of them. Then both are put back.
// Local only: the prototype (wrangler dev, 8787) and the reference Next build
// (next start on .ui-app, 3092) on its DynamoDB Local (8899), REVALIDATE_API_KEY set.
// That server needs LOCAL_ONLY=1 DYNAMODB_ENDPOINT=http://localhost:8899
// DYNAMODB_TABLE=CityUserTable-ref-local at run time too, not only at build:
// without them its re-render fails and it keeps serving the prerendered page.
//   node --experimental-strip-types --no-warnings scripts/test-escape.ts
import fs from "node:fs";
import { createRequire } from "node:module";

import { flightFromHtml, parseFlight, resolve } from "./lib/flight.ts";
import { flightScript, scriptJson } from "../src/ui/escape.ts";

const require = createRequire(import.meta.url);
const { htmlEscapeJsonString } = require("../../../node_modules/next/dist/shared/lib/htmlescape.js") as { htmlEscapeJsonString: (s: string) => string };
const nextScript = (chunk: string) => `<script>self.__next_f.push(${htmlEscapeJsonString(JSON.stringify([1, chunk]))})</script>`;

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
  if (!ok) failures++;
};

// --- 1. the function ---
const HOSTILE = [
  "</script><script>alert(1)</script>", "</SCRIPT >", "<!--", "<!-- <script>", "-->", "<![CDATA[", "]]>", "\u2028", "\u2029",
  "&amp;&lt;&gt;", "&", ">", "<", '"', "'", "\\", "\\u003c", "$", "$$", "\n\r\t\b\f\v\0", "\ud800", "\udfff", "😀",
  "</script\u2028>", "<\u2029/script>", "a<b>c&d\u2028e\u2029f",
];
let mismatches = 0, tried = 0;
const same = (s: string) => { tried++; if (`[1,${scriptJson(s)}]` !== htmlEscapeJsonString(JSON.stringify([1, s]))) mismatches++; };
for (let c = 0; c <= 0xffff; c++) same(String.fromCharCode(c));
for (const s of HOSTILE) same(s);
const pool = [...HOSTILE, "a", "é", "日", " ", "\u2028<&>", String.fromCharCode(0x7f)];
let seed = 42;
const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed % n);
for (let i = 0; i < 20000; i++) { let s = ""; for (let k = rand(12); k >= 0; k--) s += pool[rand(pool.length)]; same(s); }
const berlin = await (await fetch("http://127.0.0.1:8787/city/R62422/Berlin", { headers: { RSC: "1" } })).text();
same(berlin);
check("escape.ts equals Next's htmlEscapeJsonString(JSON.stringify([1, s]))", mismatches === 0, `${tried} strings (all 65,536 code units, ${HOSTILE.length} hostile, 20,000 random mixes, Berlin's flight), ${mismatches} differ`);
check("flightScript equals Next's script for Berlin's flight", flightScript(berlin) === nextScript(berlin));

// --- 2. end to end ---
const CITY = "N11212641962", PATH = "/city/N11212641962/Sakarya";
const LINK = `meet.hn/city/${CITY}/Sakarya`;
const about = (x: string) =>
  `${LINK}<p>Socials:<p>- discord:</script><script>alert(2)</script><!--\u2028${x}<p>- discord:$${x}<p>- mastodon:@a&lt;/script&gt;${x}@b.social<p>- github.com/${x}</script><p>- ${x}@example.com<p>- x.com/${x}?q=<!--&amp;\u2029<p>Interests:<p>Programming, AI/ML, </script><p>---`;
const t0 = Date.now();
const USERS = [
  { username: "esc-a</script><script>alert(1)</script>", about: about("a") },
  { username: "esc-b<!--<script>x", about: about("b") },
  { username: "esc-c\u2028\u2029&amp;&<>\"'$", about: about("c\u2028") },
].map((u, i) => ({ ...u, updatedAt: t0 + i }));

const { DynamoDBClient, PutItemCommand, DeleteItemCommand, UpdateItemCommand, GetItemCommand } = require("../../../node_modules/@aws-sdk/client-dynamodb");
const ENDPOINT = "http://localhost:8899", TABLE = "CityUserTable-ref-local";
const ddb = new DynamoDBClient({ region: "us-east-1", endpoint: ENDPOINT, credentials: { accessKeyId: "local", secretAccessKey: "local" } });
const KEY = process.env.REVALIDATE_API_KEY;
if (!KEY) throw new Error("REVALIDATE_API_KEY (the reference server's) is needed");
const cityKey = { entityType: { S: "CITY" }, entityId: { S: CITY } };
const hackers0 = Number((await ddb.send(new GetItemCommand({ TableName: TABLE, Key: cityKey }))).Item.hackers.N);
const setHackers = (n: number) => ddb.send(new UpdateItemCommand({ TableName: TABLE, Key: cityKey, UpdateExpression: "SET hackers = :n", ExpressionAttributeValues: { ":n": { N: String(n) } } }));
// Next re-renders the page on its next visit once its data's tags expire.
const nextPage = async () => {
  const r = await fetch("http://127.0.0.1:3092/revalidate", { method: "POST", headers: { "api-key": KEY, "content-type": "application/json" }, body: JSON.stringify({ tags: ["city", CITY, `${CITY}-users`], now: true }) });
  if (!(await r.text()).startsWith("Done")) throw new Error("revalidate refused");
  await fetch(`http://127.0.0.1:3092${PATH}`); // the visit that renders it
  return (await fetch(`http://127.0.0.1:3092${PATH}`)).text();
};
const worker = async (body: object) => {
  const r = (await (await fetch("http://127.0.0.1:8787/__test-users", { method: "POST", body: JSON.stringify({ cityId: CITY, ...body }) })).json()) as { ok: boolean };
  if (!r.ok) throw new Error("worker test route failed");
  return (await fetch(`http://127.0.0.1:8787${PATH}`)).text();
};

const SCRIPT = /<script>self\.__next_f\.push\((\[[\s\S]*?\])\)<\/script>/g;
// Next's render on revalidation differs from its build-time prerender (which
// the Worker's template copies) in two ways that have nothing to do with the
// page's data: it may leave out an empty <meta name="next-size-adjust">, and
// the router tree's segment flags ("h") lack the prerendered bit. Both are set
// aside here, and counted.
const META = '<meta name="next-size-adjust" content=""/>';
let setAside = { meta: 0, flags: 0 };
const strip = (h: string) => { const s = h.replace(SCRIPT, ""); if (s.includes(META)) setAside.meta++; return s.replace(META, ""); };
const tree = (h: string) => {
  const f = parseFlight(flightFromHtml(h));
  return JSON.stringify(resolve(f, f.rows.get("0"))).replace(/"h":\d+/g, () => (setAside.flags++, '"h":0'));
};
try {
  for (const u of USERS)
    await ddb.send(new PutItemCommand({ TableName: TABLE, Item: { entityType: { S: "USER" }, entityId: { S: u.username }, username: { S: u.username }, cityId: { S: CITY }, about: { S: u.about }, createdAt: { N: String(u.updatedAt) }, updatedAt: { N: String(u.updatedAt) } } }));
  await setHackers(hackers0 + USERS.length);
  const next = await nextPage();
  const mine = await worker({ add: USERS });

  if (process.env.DUMP) { fs.writeFileSync(`${process.env.DUMP}/next.html`, next); fs.writeFileSync(`${process.env.DUMP}/mine.html`, mine); }
  check("Next rendered the hostile members", USERS.every((u) => next.includes(`data-hn-user="${u.username.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#x27;")}"`)));
  check("HTML outside the flight: byte for byte as Next's", strip(next) === strip(mine), `${strip(next).length} vs ${strip(mine).length} bytes`);
  check("flight: the same tree as Next's", tree(next) === tree(mine));
  const nextScripts = [...next.matchAll(SCRIPT)], myScripts = [...mine.matchAll(SCRIPT)];
  check("every Next flight script is Next's formula applied to its chunk (the reference holds)", nextScripts.every((m) => m[0] === nextScript(JSON.parse(m[1])[1])), `${nextScripts.length} scripts`);
  check("the Worker's flight script is Next's formula applied to its flight", myScripts.length === 1 && myScripts[0][0] === nextScript(flightFromHtml(mine)));
  const unsafe = (m: RegExpMatchArray) => /[<\u2028\u2029]/.test(m[0].slice("<script>".length, -"</script>".length));
  check("no '<', U+2028 or U+2029 inside any flight script (Next's or the Worker's)", !nextScripts.some(unsafe) && !myScripts.some(unsafe));
  check("the hostile text is in the flight (decoded back)", USERS.every((u) => flightFromHtml(mine).includes(JSON.stringify(u.username).slice(1, -1))));
} finally {
  for (const u of USERS) await ddb.send(new DeleteItemCommand({ TableName: TABLE, Key: { entityType: { S: "USER" }, entityId: { S: u.username } } }));
  await setHackers(hackers0);
  const next = await nextPage();
  const mine = await worker({ remove: USERS.map((u) => u.username) });
  if (process.env.DUMP) { fs.writeFileSync(`${process.env.DUMP}/next-back.html`, next); fs.writeFileSync(`${process.env.DUMP}/mine-back.html`, mine); }
  check("put back: both pages as before, and equal", strip(next) === strip(mine) && tree(next) === tree(mine) && !next.includes("esc-a"));
}
console.log(`set aside: the empty meta in ${setAside.meta} of the pages compared, ${setAside.flags} segment flags`);
console.log(failures ? `${failures} FAILED` : "all passed");
process.exit(failures ? 1 : 0);
