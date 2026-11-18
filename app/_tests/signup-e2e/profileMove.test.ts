// Boris's manual test of 2026-11-18, end to end, with the exact links he used:
// listed in Toulouse with the OLD link in his HN profile, he moves to Paris.
// While the profile (as the HN API serves it) still has the old link, Join
// refuses, with a message that names both places; once it has the new link
// he copied from the form, Join moves him, and Save then keeps him there.
//
// Local table only (playwright.signup.config.ts); HN is stubbed
// (stubExternal.mjs): the test writes what the HN API answers.

import fs from "node:fs";
import path from "node:path";

import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb";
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

// From his HN profile before and after the move.
const OLD_TOULOUSE_LINK = "meet.hn/city/43.6044622,1.4442469/Toulouse";
const NEW_PARIS_LINK = "meet.hn/city/R71525/Paris";
const TOULOUSE = "R35738";
const PARIS = "R71525";

const get = async (entityType: string, entityId: string) =>
  (await db.send(new GetCommand({ TableName: TABLE, Key: { entityType, entityId } }))).Item;
const hackers = async (id: string) => Number((await get("CITY", id))?.hackers ?? 0);
const hnProfile = (user: string, about: string) => {
  fs.mkdirSync(HN_DIR, { recursive: true });
  fs.writeFileSync(path.join(HN_DIR, `${user}.html`), about);
};

// The form with a place picked (a page's "Live here? Join" opens this URL).
async function openForm(page: Page, user: string, placeId: string, label: "Join" | "Save") {
  await page.goto(`/?place=${placeId}`);
  await expect(page.getByPlaceholder("HN username")).toBeVisible({ timeout: 30_000 });
  await page.getByPlaceholder("HN username").fill(user);
  const button = page.getByRole("button", { name: label, exact: true });
  await expect(button).toBeEnabled({ timeout: 20_000 });
  return button;
}

test("old link in the profile → move → new link in the profile → Join, then Save, succeed", async ({ page }) => {
  // The old id still lands on Toulouse in one hop.
  expect((await get("REDIRECT", "43.6044622,1.4442469"))?.to).toBe(TOULOUSE);
  const user = `e2e-tlse-paris-${Date.now().toString(36)}`;
  const toulouse0 = await hackers(TOULOUSE);
  const paris0 = await hackers(PARIS);

  // 1. Listed in Toulouse, with the old link in the profile.
  hnProfile(user, OLD_TOULOUSE_LINK);
  await (await openForm(page, user, TOULOUSE, "Join")).click();
  await page.waitForURL(new RegExp(`/city/${TOULOUSE}/`), { timeout: 30_000 });
  expect((await get("USER", user))?.cityId).toBe(TOULOUSE);
  expect(await hackers(TOULOUSE)).toBe(toulouse0 + 1);

  // 2. Picks Paris; the form shows the link he copied.
  const join = await openForm(page, user, PARIS, "Join");
  await expect(page.getByTestId("generated-text").locator("p").first()).toHaveText(NEW_PARIS_LINK);

  // 3. The profile still has the old link: refused, nothing moves.
  await join.click();
  await expect(
    page.getByText("Your HN profile links to Toulouse (R35738), but you picked Paris (R71525)."),
  ).toBeVisible({ timeout: 20_000 });
  expect((await get("USER", user))?.cityId).toBe(TOULOUSE);
  expect(await hackers(TOULOUSE)).toBe(toulouse0 + 1);
  expect(await hackers(PARIS)).toBe(paris0);

  // 4. The profile now has the new link: Join moves him.
  hnProfile(user, NEW_PARIS_LINK);
  await join.click();
  await page.waitForURL(new RegExp(`/city/${PARIS}/`), { timeout: 30_000 });
  expect((await get("USER", user))?.cityId).toBe(PARIS);
  expect(await hackers(TOULOUSE)).toBe(toulouse0);
  expect(await hackers(PARIS)).toBe(paris0 + 1);

  // 5. Listed in Paris now: the form says Save, and saving keeps him there.
  await (await openForm(page, user, PARIS, "Save")).click();
  await page.waitForURL(new RegExp(`/city/${PARIS}/`), { timeout: 30_000 });
  expect((await get("USER", user))?.cityId).toBe(PARIS);
  expect(await hackers(PARIS)).toBe(paris0 + 1);
});
