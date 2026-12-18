// The sign-up form's own behaviour, end to end: Join's errors (no forced
// wait), the landing after a sign-up, and filling the form by pasting a
// meet.hn block. Local table only (playwright.signup.config.ts); HN is
// stubbed (stubExternal.mjs): the test writes what the HN API answers.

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
const PARIS = "R71525";

const getUser = async (username: string) =>
  (await db.send(new GetCommand({ TableName: TABLE, Key: { entityType: "USER", entityId: username } }))).Item;
// What the user pastes, as the HN API then serves it: blank lines become
// <p>, slashes &#x2F; (as HN does).
const hnProfile = (user: string, text: string) => {
  fs.mkdirSync(HN_DIR, { recursive: true });
  fs.writeFileSync(path.join(HN_DIR, `${user}.html`), text.trim().replace(/\n\n/g, "<p>").replace(/\//g, "&#x2F;"));
};
const textFor = (link: string, user: string) =>
  `${link}\n\nSocials:\n- github.com/${user}\n\nInterests:\nStartups, Web Development\n\n---\n`;

async function formFor(page: Page, user: string) {
  await page.goto(`/?place=${PARIS}`);
  await expect(page.getByPlaceholder("HN username")).toBeVisible({ timeout: 30_000 });
  await page.getByPlaceholder("HN username").fill(user);
  const join = page.getByRole("button", { name: "Join", exact: true });
  await expect(join).toBeEnabled({ timeout: 20_000 });
  return join;
}

const LAG = "HN can take a minute to show it: wait a moment, then try again.";

test("Join's errors say what was checked and what is missing; Join is never locked", async ({ page }) => {
  const user = `e2e-errors-${Date.now().toString(36)}`;
  const join = await formFor(page, user);
  const error = page.locator("form .text-red-800");

  // No such HN profile.
  await join.click();
  await expect(error).toHaveText(
    `We couldn't find the HN profile ${user}. Check the spelling of your HN username, capitals included: HN usernames are case-sensitive. If you just created your account, ${LAG}`,
    { timeout: 20_000 },
  );
  await expect(join).toBeEnabled();

  // A profile whose "about" is empty.
  hnProfile(user, "");
  await join.click();
  await expect(error).toHaveText(
    `We checked the "about" of the HN profile ${user}: it's empty, so it has no meet.hn link yet. ` +
      `Paste your meet.hn text into it and save. If you just did, ${LAG}`,
    { timeout: 20_000 },
  );
  await expect(join).toBeEnabled();

  // An "about" without a meet.hn link.
  hnProfile(user, "Building things in Paris.");
  await join.click();
  await expect(error).toContainText("it has no meet.hn link yet.", { timeout: 20_000 });
  await expect(join).toBeEnabled();

  // The link is there now: Join right away (no cooldown) signs them up.
  hnProfile(user, textFor("meet.hn/city/R71525/Paris", user));
  await join.click();
  await page.waitForURL(new RegExp(`/city/${PARIS}/`), { timeout: 30_000 });
  expect((await getUser(user))?.cityId).toBe(PARIS);
});

test("a sign-up lands on its place's page, scrolled to their row, highlighted, then ?me is dropped", async ({ page }) => {
  const user = `e2e-land-${Date.now().toString(36)}`;
  hnProfile(user, textFor("meet.hn/city/R71525/Paris", user));
  const join = await formFor(page, user);
  await join.click();
  const row = page.locator(`[data-hn-user="${user}"]`);
  await expect(row).toHaveAttribute("data-highlight", "", { timeout: 30_000 });
  await expect(row).toBeInViewport();
  await expect(page).toHaveURL(new RegExp(`/city/${PARIS}/Paris$`));
  await expect(row).not.toHaveAttribute("data-highlight", { timeout: 5_000 });
});

test("Cmd+V of a meet.hn block, with no field focused, fills the form; other pastes are left alone", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByPlaceholder("HN username")).toBeVisible({ timeout: 30_000 });
  // A paste as Cmd+V sends it, to whatever has the focus.
  const paste = (text: string) =>
    page.evaluate((t) => {
      const data = new DataTransfer();
      data.setData("text/plain", t);
      (document.activeElement ?? document.body).dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
      );
    }, text);
  const generated = page.getByTestId("generated-text");
  const block = textFor("meet.hn/city/R71525/Paris", "paster");

  // No field focused: the block fills the place, socials and interests. (Sent
  // again until the paste handler, loaded after the form, is there.)
  await expect(async () => {
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await paste(block);
    await expect(generated).toContainText("meet.hn/city/R71525/Paris", { timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await expect(generated).toContainText("github.com/paster");
  await expect(generated).toContainText("Startups, Web Development");

  // Into a field: not ours (the field gets it, as usual).
  await page.getByPlaceholder("HN username").focus();
  await paste(textFor("meet.hn/city/R35738/Toulouse", "other"));
  // Not a block: nothing happens.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await paste("just some text");
  await page.waitForTimeout(1500);
  await expect(generated).toContainText("meet.hn/city/R71525/Paris");
  await expect(generated).not.toContainText("Toulouse");
  await expect(generated).not.toContainText("github.com/other");

  // A block whose place can't be looked up (the request fails): the form
  // shows no place, not the one it had (Paris) under the new socials.
  await page.route("**/*", (r) => (r.request().method() === "POST" && r.request().headers()["next-action"] ? r.abort() : r.fallback()));
  await paste(textFor("meet.hn/city/R35738/Toulouse", "unresolved"));
  await expect(generated).toContainText("github.com/unresolved", { timeout: 10_000 });
  await expect(generated).not.toContainText("meet.hn/city/R71525/Paris");
  await page.unroute("**/*");
});
