// Real sign-ups, end to end: browser → search → pick → paste the link on "HN"
// → "Join" → server writes → landing page. Proves the original
// problem is gone: someone joining Paris lands on THE Paris page (count +1),
// and nothing else in the table moves (no new or merged page anywhere).
//
// Run against a local copy of the data only (playwright.signup.config.ts
// refuses anything else). HN and Telegram are stubbed (stubExternal.mjs);
// OpenStreetMap is live.

import fs from "node:fs";
import path from "node:path";

import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { expect, Page, test } from "@playwright/test";

const TABLE = process.env.E2E_DYNAMODB_TABLE!;
const db = DynamoDBDocumentClient.from(
  new DynamoDBClient({
    region: "us-east-1",
    endpoint: process.env.E2E_DYNAMODB_ENDPOINT,
    credentials: { accessKeyId: "local", secretAccessKey: "local" },
  }),
);
const HN_DIR = path.resolve("test-results/signup-e2e-hn");

type Row = Record<string, any> & { entityId: string };

async function all(entityType: string): Promise<Map<string, Row>> {
  const out = new Map<string, Row>();
  let ExclusiveStartKey: Record<string, any> | undefined;
  do {
    const r = await db.send(new QueryCommand({
      TableName: TABLE, KeyConditionExpression: "entityType = :t",
      ExpressionAttributeValues: { ":t": entityType }, ExclusiveStartKey,
    }));
    for (const i of (r.Items ?? []) as Row[]) out.set(i.entityId, i);
    ExclusiveStartKey = r.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return out;
}

const snapshot = async () => ({
  cities: await all("CITY"),
  redirects: await all("REDIRECT"),
  suspects: await all("SUSPECTED_DUPLICATE"),
});
type Snapshot = Awaited<ReturnType<typeof snapshot>>;

const getUser = async (username: string) =>
  (await db.send(new GetCommand({ TableName: TABLE, Key: { entityType: "USER", entityId: username } }))).Item;

// Pages whose hacker count changed, and pages added or removed.
function cityDiff(before: Snapshot["cities"], after: Snapshot["cities"]) {
  const changed = [...after.values()]
    .filter((c) => before.has(c.entityId) && before.get(c.entityId)!.hackers !== c.hackers)
    .map((c) => ({ id: c.entityId, from: before.get(c.entityId)!.hackers, to: c.hackers }));
  const added = [...after.keys()].filter((id) => !before.has(id));
  const removed = [...before.keys()].filter((id) => !after.has(id));
  return { changed, added, removed };
}
const newKeys = (before: Map<string, Row>, after: Map<string, Row>) => [...after.keys()].filter((k) => !before.has(k));

const username = (label: string) => `e2e-${label}-${Date.now().toString(36)}`;

async function search(page: Page, user: string, query: string) {
  await page.goto("/");
  // The live form, not its server-rendered placeholder: typing earlier is lost.
  await expect(page.getByPlaceholder("Search location")).toBeVisible({ timeout: 30_000 });
  await page.getByPlaceholder("HN username").fill(user);
  await expect(page.getByPlaceholder("HN username")).toHaveValue(user);
  await page.getByPlaceholder("Search location").click();
  await page.getByPlaceholder("Search location").fill(query);
}

// After a pick: wait for the server's dry run, read the link to paste, paste
// it on "HN", submit, and wait for the landing page. Returns the link's id.
async function pasteAndSubmit(page: Page, user: string) {
  const submit = page.getByRole("button", { name: "Join", exact: true });
  await expect(submit).toBeEnabled({ timeout: 20_000 });
  const link = (await page.getByTestId("generated-text").locator("p").first().textContent())!;
  const linkId = link.match(/^meet\.hn\/city\/([^/]+)/)?.[1];
  expect(linkId, `generated link: ${link}`).toBeTruthy();
  return {
    linkId: linkId!,
    submit: async () => {
      fs.mkdirSync(HN_DIR, { recursive: true });
      fs.writeFileSync(path.join(HN_DIR, `${user}.html`), link);
      await submit.click();
      await page.waitForURL(/\/city\//, { timeout: 30_000 });
      return decodeURIComponent(new URL(page.url()).pathname.split("/")[2]!);
    },
  };
}

for (const query of ["Paris", "Barcelona", "Shanghai"]) {
  test(`${query}: picking the "On meet.hn" entry joins that exact page`, async ({ page }) => {
    const user = username(query.toLowerCase());
    await search(page, user, query);

    // The first entry of the "On meet.hn" group, with its count.
    const group = page.locator("[cmdk-group]").filter({ hasText: "On meet.hn" });
    const first = group.locator("[cmdk-item]").first();
    await expect(first).toContainText(/\d+ hackers?/, { timeout: 20_000 });
    const label = (await first.locator("p").first().textContent())!;
    const places = (await (await page.request.get("/places.json")).json()) as { id: string; fullName: string }[];
    const matches = places.filter((p) => p.fullName === label);
    expect(matches, `pages labelled "${label}"`).toHaveLength(1);
    const pageId = matches[0]!.id;

    await first.click();
    const { linkId, submit } = await pasteAndSubmit(page, user);
    expect(linkId).toBe(pageId);

    const before = await snapshot();
    const landed = await submit();
    const after = await snapshot();

    expect(landed).toBe(pageId);
    expect((await getUser(user))?.cityId).toBe(pageId);
    expect(cityDiff(before.cities, after.cities)).toEqual({
      changed: [{ id: pageId, from: before.cities.get(pageId)!.hackers, to: before.cities.get(pageId)!.hackers + 1 }],
      added: [],
      removed: [],
    });
    expect(newKeys(before.redirects, after.redirects)).toEqual([]);
    expect(newKeys(before.suspects, after.suspects)).toEqual([]);
  });
}

test("a brand-new small town creates exactly one new page", async ({ page }) => {
  // The first of these not on meet.hn yet (each run adds one).
  const towns = ["Hallstatt", "Giethoorn", "Bibury", "Reine, Norway", "Gruyères", "Civita di Bagnoregio", "Hội An", "Óbidos"];
  for (const town of towns) {
    const user = username("town");
    await search(page, user, town);
    const first = page.locator("[cmdk-group]").filter({ hasText: "New places" }).locator("[cmdk-item]").first();
    await expect(first).toBeVisible({ timeout: 20_000 });
    if (await page.locator("[cmdk-group]").filter({ hasText: "On meet.hn" }).count()) continue;

    await first.click();
    const { linkId, submit } = await pasteAndSubmit(page, user);
    const before = await snapshot();
    if (before.cities.has(linkId)) continue; // joined an existing page: not new

    const landed = await submit();
    const after = await snapshot();

    expect(landed).toBe(linkId);
    expect((await getUser(user))?.cityId).toBe(linkId);
    expect(cityDiff(before.cities, after.cities)).toEqual({ changed: [], added: [linkId], removed: [] });
    expect(after.cities.get(linkId)!.hackers).toBe(1);
    expect(newKeys(before.redirects, after.redirects)).toEqual([]);
    return;
  }
  throw new Error(`All of ${towns.join(", ")} are on meet.hn already: reseed the local table.`);
});

test('a "new" entry that is really an existing page joins it, no duplicate', async ({ page }) => {
  // OSM's other Paris object (R7444, the commune area). Normally the list ties
  // it to the Paris page through Wikidata; here its Wikidata tag is removed,
  // so the list shows it as a new place. The server must still join Paris.
  await page.route("https://nominatim.openstreetmap.org/search?**", async (route) => {
    const url = new URL(route.request().url());
    url.searchParams.set("q", "Paris");
    const res = await route.fetch({ url: url.href });
    const results = (await res.json()) as any[];
    const commune = results.filter((r) => r.osm_type === "relation" && r.osm_id === 7444);
    for (const r of commune) delete r.extratags?.wikidata;
    await route.fulfill({ response: res, json: commune });
  });

  const user = username("paris-commune");
  // A query that names no page, so the list has nothing to tie it to (OSM
  // is still asked for "Paris", above).
  await search(page, user, "Ville de Paris");
  const groups = page.locator("[cmdk-group]");
  const fresh = groups.filter({ hasText: "New places" }).locator("[cmdk-item]");
  await expect(fresh).toHaveCount(1, { timeout: 20_000 });
  await expect(groups.filter({ hasText: "On meet.hn" })).toHaveCount(0);
  await expect(fresh.first()).toContainText("Paris, Ile-de-France, Metropolitan France, France");
  await expect(fresh.first()).toContainText("New");

  await fresh.first().click();
  const { linkId, submit } = await pasteAndSubmit(page, user);
  expect(linkId).toBe("R71525"); // the dry run already shows the Paris page's link

  const before = await snapshot();
  const landed = await submit();
  const after = await snapshot();

  expect(landed).toBe("R71525");
  expect((await getUser(user))?.cityId).toBe("R71525");
  const parisBefore = before.cities.get("R71525")!.hackers;
  expect(cityDiff(before.cities, after.cities)).toEqual({
    changed: [{ id: "R71525", from: parisBefore, to: parisBefore + 1 }],
    added: [],
    removed: [],
  });
  // At most a pointer from the picked object to the page, never a page.
  for (const id of newKeys(before.redirects, after.redirects)) expect(after.redirects.get(id)!.to).toBe("R71525");
});

test('"Live here? Join" moves a listed user: one row, old page -1, new page +1', async ({ page }) => {
  const user = username("move");
  await search(page, user, "Paris");
  await page.locator("[cmdk-group]").filter({ hasText: "On meet.hn" }).locator("[cmdk-item]").first().click();
  const first = await pasteAndSubmit(page, user);
  const from = await first.submit();

  const places = (await (await page.request.get("/places.json")).json()) as { id: string; name: string; hackers: number }[];
  const to = places.filter((p) => p.name === "Barcelona").sort((a, b) => b.hackers - a.hackers)[0]!.id;
  await page.goto(`/city/${to}`);
  // The form's saved username is listed, on another page: the same "Live here? Join".
  await page.getByRole("link", { name: "Live here? Join" }).click();
  await expect(page.getByText(/You’re listed in|You're listed in/)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(/You stay listed there until/)).toBeVisible();
  // One thing to paste: the form's text block, not a second copy of the link.
  await expect(page.getByTestId("move-notice").getByRole("button")).toHaveCount(0);
  const second = await pasteAndSubmit(page, user);
  expect(second.linkId).toBe(to);

  const before = await snapshot();
  const landed = await second.submit();
  const after = await snapshot();

  expect(landed).toBe(to);
  const row = await getUser(user);
  expect(row?.cityId).toBe(to);
  expect(row?.createdAt).toBeLessThan(row?.updatedAt); // the same user, kept, not a new one
  expect(cityDiff(before.cities, after.cities)).toEqual({
    changed: [
      { id: from, from: before.cities.get(from)!.hackers, to: before.cities.get(from)!.hackers - 1 },
      { id: to, from: before.cities.get(to)!.hackers, to: before.cities.get(to)!.hackers + 1 },
    ].sort((a, b) => [...after.cities.keys()].indexOf(a.id) - [...after.cities.keys()].indexOf(b.id)),
    added: [],
    removed: [],
  });
});

test("an empty page sends its visitors to the map, centred on it", async ({ page }) => {
  const cities = await all("CITY");
  const empty = [...cities.values()].find((c) => (c.hackers ?? 0) === 0 && c.lat !== undefined);
  test.skip(!empty, "no empty page in this copy");
  const res = await page.request.get(`/city/${empty!.entityId}`, { maxRedirects: 0 });
  expect(res.status()).toBe(307);
  expect(res.headers().location).toBe(`/?at=${empty!.lat},${empty!.lon}`);
});
