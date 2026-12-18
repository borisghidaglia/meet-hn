// The forms' messages in a browser, LOCAL ONLY (the stack of
// hosting/test/scenarios-e2e.mjs): the "Almost there" note on a slow sign-up, the
// fallback when the page couldn't be updated, and a leave from /delete.
//   node hosting/test/ui-e2e.mjs <outDir>
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(new URL("../../package.json", import.meta.url));
const { chromium } = require("playwright");
const EDGE = "http://localhost:8796", MOCK = "http://127.0.0.1:8798";
const OUT = process.argv[2];
fs.mkdirSync(OUT, { recursive: true });
const RUN = `zz-ui-${Date.now().toString(36)}`;
const base = await (await fetch(`${EDGE}/map/base.json`)).json();
const counts = (await (await fetch(`${EDGE}/map/counts.json`)).json()).counts;
const p0 = base.places.find((p) => counts[p.id] >= 2);
const slug = p0.name.split(" ").join("-");
const hn = (username, about) => fetch(`${MOCK}/__hn`, { method: "POST", body: JSON.stringify({ username, about }) });
const NOT_PUBLISHED = "You're signed up, but your page couldn't be updated right now. If it doesn't appear shortly, email hi@meet.hn and we'll fix it.";

const browser = await chromium.launch({ channel: "chrome", headless: true });
const results = [];
async function check(name, fn) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message.slice(0, 160)));
  try {
    await fn(page);
    assert.deepEqual(errors, [], "no page errors");
    results.push({ name, ok: true });
  } catch (e) {
    results.push({ name, ok: false, error: e.message.slice(0, 400) });
  }
  console.log(JSON.stringify(results.at(-1)));
  await ctx.close();
}
async function fillSignUp(page, username) {
  await page.goto(`${EDGE}/?place=${p0.id}`, { waitUntil: "networkidle" });
  await page.locator('input[name="username"]').fill(username);
  await page.waitForTimeout(800); // the form's debounced lookup
  return page.locator('form button[type="submit"]').first();
}

await check("slow sign-up: 'Almost there' after a second, then the page", async (page) => {
  const u = `${RUN}-slow`;
  await hn(u, `meet.hn/city/${p0.id}/${slug}`);
  await page.route("**/api/sign-up", async (route) => {
    const res = await route.fetch(); // the real sign-up, its reply held 2.5 s
    await new Promise((r) => setTimeout(r, 2500));
    await route.fulfill({ response: res });
  });
  const submit = await fillSignUp(page, u);
  await submit.click();
  await page.waitForTimeout(400);
  assert.equal(await page.getByText("Almost there, updating your city page…").count(), 0, "nothing in the first second");
  await page.getByText("Almost there, updating your city page…").waitFor({ timeout: 2000 });
  await page.screenshot({ path: `${OUT}/1-almost-there.png` });
  await page.waitForURL((url) => url.pathname.startsWith(`/city/${p0.id}/`), { timeout: 15000 });
  await page.locator(`[data-hn-user="${u}"]`).first().waitFor({ timeout: 10000 });
  await page.screenshot({ path: `${OUT}/2-landed.png` });
});

await check("page not updated: the fallback message", async (page) => {
  const u = `${RUN}-fallback`;
  await hn(u, `meet.hn/city/${p0.id}/${slug}`);
  // The API's own reply when the publish gives up (seen for real with R2 down).
  await page.route("**/api/sign-up", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: false, published: false, message: NOT_PUBLISHED }) }));
  const submit = await fillSignUp(page, u);
  await submit.click();
  await page.getByText(NOT_PUBLISHED).waitFor({ timeout: 5000 });
  await page.screenshot({ path: `${OUT}/3-fallback.png` });
});

await check("leave from /delete", async (page) => {
  const u = `${RUN}-slow`; // signed up above
  await hn(u, "no more link");
  await page.goto(`${EDGE}/delete`, { waitUntil: "networkidle" });
  await page.locator('input[name="username"]').fill(u);
  await page.waitForTimeout(10_500); // the profile's 10 s limit since its sign-up
  await page.locator('form button[type="submit"]').first().click();
  await page.getByText(`${u} has been deleted successfully ✅`).waitFor({ timeout: 10000 });
  await page.screenshot({ path: `${OUT}/4-deleted.png` });
  const html = await (await fetch(`${EDGE}/city/${p0.id}/${encodeURIComponent(slug)}`)).text();
  assert.ok(!html.includes(`data-hn-user="${u}"`), "gone from the page");
});

await browser.close();
const failed = results.filter((r) => !r.ok).length;
console.log(JSON.stringify({ passed: results.length - failed, failed }));
process.exit(failed ? 1 : 0);
