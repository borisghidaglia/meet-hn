// One sign-up through the form, timed, LOCAL ONLY: the static site (the edge
// Worker on R2) → the API (`next start`) → the landing page from R2.
//   node hosting/test/signup-e2e.mjs <edge> <mock> <placeId> <username> <outDir> [latencyMs]
// The username is a test one, registered on the local HN mock (hosting/test/mock.ts)
// with a link to the place.
import fs from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(new URL("../../package.json", import.meta.url));
const { chromium } = require("playwright");
const [edge, mock, placeId, username, OUT, latency = "0"] = process.argv.slice(2);
fs.mkdirSync(OUT, { recursive: true });

const base = await (await fetch(`${edge}/map/base.json`)).json();
const place = base.places.find((p) => p.id === placeId);
const slug = place.name.split(" ").join("-");
await fetch(`${mock}/__hn`, { method: "POST", body: JSON.stringify({ username, about: `meet.hn/city/${placeId}/${slug}` }) });

const browser = await chromium.launch({ channel: "chrome", headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const p = await ctx.newPage();
if (Number(latency)) {
  const cdp = await ctx.newCDPSession(p);
  await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: Number(latency), downloadThroughput: -1, uploadThroughput: -1 });
}
const errors = [];
p.on("pageerror", (e) => errors.push(e.message.slice(0, 160)));
const api = [];
p.on("requestfinished", (r) => {
  if (r.url().includes("/api/")) api.push({ path: new URL(r.url()).pathname, ms: Math.round(r.timing().responseEnd) });
});
// The sign-up's reply, kept before the page navigates away from it.
let signUpBody;
await p.route("**/api/sign-up", async (route) => {
  const res = await route.fetch();
  const text = await res.text();
  signUpBody = JSON.parse(text);
  await route.fulfill({ response: res, body: text });
});

await p.goto(`${edge}/?place=${placeId}`, { waitUntil: "networkidle" });
await p.locator('input[name="username"]').fill(username);
await p.waitForTimeout(800); // the form's debounced lookup
await p.screenshot({ path: `${OUT}/1-form.png` });
const submit = p.locator('form button[type="submit"]').first();
const t0 = Date.now();
await submit.click();
await p.waitForURL((u) => u.pathname === `/city/${placeId}/${encodeURIComponent(slug)}` || u.pathname === `/city/${placeId}/${slug}`, { timeout: 15000 });
const tLanded = Date.now() - t0;
await p.locator(`[data-hn-user="${username}"]`).first().waitFor({ timeout: 15000 });
const tRow = Date.now() - t0;
await p.waitForTimeout(1500);
await p.screenshot({ path: `${OUT}/2-landed.png` });
const signUp = api.find((a) => a.path === "/api/sign-up");
console.log(JSON.stringify({
  latencyMs: Number(latency),
  clickToLandingUrlMs: tLanded,
  clickToOwnRowMs: tRow,
  signUpRequestMs: signUp?.ms,
  server: signUpBody && { kind: signUpBody.kind, ms: signUpBody.ms, redone: signUpBody.redone?.map((r) => ({ mark: r.mark, ok: r.ok, ms: Math.round(r.ms) })) },
  apiCalls: api.map((a) => `${a.path} ${a.ms}ms`),
  documentLoads: await p.evaluate(() => performance.getEntriesByType("navigation").map((n) => new URL(n.name).pathname)),
  errors,
}, null, 1));
await browser.close();
