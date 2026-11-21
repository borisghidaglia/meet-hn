// The move panel (components/MoveHere.tsx), end to end: a user listed in
// Paris presses "Live here? Join" on the Toulouse page and moves right there,
// in a popover on desktop and a bottom sheet on phones. It must show their
// text with Toulouse's link and their socials and interests kept, stay open
// across a reload and outside clicks, show the form's message while the HN
// profile still links Paris, and move them once it links Toulouse: they land
// on Toulouse's page, scrolled to their row, highlighted.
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
const PARIS = "R71525";
const TOULOUSE = "R35738";
const TOULOUSE_URL = "/city/R35738/Toulouse";

const get = async (entityType: string, entityId: string) =>
  (await db.send(new GetCommand({ TableName: TABLE, Key: { entityType, entityId } }))).Item;
const hackers = async (id: string) => Number((await get("CITY", id))?.hackers ?? 0);

// What the user pastes, as the HN API then serves it: blank lines become
// <p>, slashes &#x2F; (as HN does).
const hnProfile = (user: string, text: string) => {
  fs.mkdirSync(HN_DIR, { recursive: true });
  fs.writeFileSync(path.join(HN_DIR, `${user}.html`), text.trim().replace(/\n\n/g, "<p>").replace(/\//g, "&#x2F;"));
};
const textFor = (link: string, user: string) =>
  `${link}\n\nSocials:\n- github.com/${user}\n\nInterests:\nStartups, Web Development\n\n---\n`;

// A user listed in Paris, with socials and interests, saved in this browser.
async function listedInParis(page: Page, label: string) {
  const user = `e2e-${label}-${Date.now().toString(36)}`;
  hnProfile(user, textFor("meet.hn/city/R71525/Paris", user));
  await page.goto(`/?place=${PARIS}`);
  await expect(page.getByPlaceholder("HN username")).toBeVisible({ timeout: 30_000 });
  await page.getByPlaceholder("HN username").fill(user);
  const join = page.getByRole("button", { name: "Join", exact: true });
  await expect(join).toBeEnabled({ timeout: 20_000 });
  await join.click();
  await page.waitForURL(new RegExp(`/city/${PARIS}/`), { timeout: 30_000 });
  expect((await get("USER", user))?.cityId).toBe(PARIS);
  return user;
}

async function moveFlow(page: Page, panelTestId: "move-panel" | "move-sheet", user: string) {
  const toulouse0 = await hackers(TOULOUSE);
  const paris0 = await hackers(PARIS);

  await page.goto(TOULOUSE_URL);
  const pill = page.getByRole("button", { name: "Live here? Join" });
  await pill.click();
  await expect(page).toHaveURL(/[?&]move=1/);
  const panel = page.getByTestId(panelTestId);
  await expect(panel).toBeVisible();

  // Their text: Toulouse's link, their socials and interests, the form's format.
  const expected = textFor("meet.hn/city/R35738/Toulouse", user);
  const shown = () => page.getByTestId("move-text").textContent();
  await expect.poll(shown).toBe(expected); // exactly, line breaks and all
  await expect(panel).toContainText("You're listed in Paris, France");
  await expect(page.getByRole("link", { name: "Open my HN profile ↗" })).toHaveAttribute(
    "href", `https://news.ycombinator.com/user?id=${user}`);

  // One copy button; it copies exactly that text.
  await page.getByRole("button", { name: "Copy text" }).click();
  await expect(page.getByRole("button", { name: "Copied ✓" })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(expected);

  // Desktop: survives a click elsewhere. Both: survive a reload (a trip to HN
  // on a phone).
  if (panelTestId === "move-panel") {
    await page.getByText("hackers in").first().click({ force: true });
    await expect(panel).toBeVisible();
  }
  await page.reload();
  await expect(page.getByTestId(panelTestId)).toBeVisible({ timeout: 30_000 });
  await expect.poll(shown).toBe(expected);

  // HN still links Paris: the form's message, nothing moves, no retry.
  const confirm = page.getByRole("button", { name: "Confirm" });
  await confirm.click();
  await expect(panel.getByRole("alert")).toHaveText(
    "Your HN profile links to Paris (R71525), but you picked Toulouse (R35738). " +
      "If you just changed your profile, HN can take a minute to show it: wait a moment, then try again.",
    { timeout: 20_000 },
  );
  expect((await get("USER", user))?.cityId).toBe(PARIS);
  expect(await hackers(PARIS)).toBe(paris0);

  // HN now links Toulouse (the text they copied): Confirm moves them, to
  // Toulouse's page with their row highlighted (?me=, then dropped).
  hnProfile(user, expected);
  await confirm.click();
  const row = page.locator(`[data-hn-user="${user}"]`);
  await expect(row).toHaveAttribute("data-highlight", "", { timeout: 30_000 });
  await expect(row).toBeInViewport();
  await expect(page).toHaveURL(new RegExp(`${TOULOUSE_URL}$`));
  await expect(row).not.toHaveAttribute("data-highlight", { timeout: 5_000 });
  await expect(page.getByTestId(panelTestId)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Live here? Join" })).toHaveCount(0, { timeout: 20_000 });
  await expect.poll(async () => (await get("USER", user))?.cityId).toBe(TOULOUSE);
  expect(await hackers(TOULOUSE)).toBe(toulouse0 + 1);
  expect(await hackers(PARIS)).toBe(paris0 - 1);
  // Their socials came along: the page lists them in Toulouse.
  await expect(page.getByText(user)).toBeVisible({ timeout: 20_000 });
  // The saved sign-up form now says Toulouse, so editing socials later never
  // shows (or re-pastes) Paris's link.
  const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem("signUpFormState") ?? "null"));
  await expect.poll(async () => (await saved())?.city?.id, { timeout: 20_000 }).toBe(TOULOUSE);
  await page.goto("/");
  await expect(page.getByTestId("generated-text")).toContainText("meet.hn/city/R35738/Toulouse", { timeout: 30_000 });
}

test.describe("desktop", () => {
  test.use({ viewport: { width: 1280, height: 800 }, permissions: ["clipboard-read", "clipboard-write"] });

  test("listed elsewhere: a popover moves them from the place page", async ({ page }) => {
    const user = await listedInParis(page, "move-desk");
    await moveFlow(page, "move-panel", user);
    await expect(page.getByTestId("move-sheet")).toHaveCount(0);
  });

  test("Escape closes the popover and drops ?move", async ({ page }) => {
    await listedInParis(page, "move-esc");
    await page.goto(`${TOULOUSE_URL}?move=1`);
    await expect(page.getByTestId("move-panel")).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("move-panel")).toHaveCount(0);
    await expect(page).not.toHaveURL(/move=1/);
  });

  test("no saved username: the pill opens the sign-up form", async ({ page }) => {
    await page.goto(TOULOUSE_URL);
    const pill = page.getByRole("link", { name: "Live here? Join" });
    await expect(pill).toHaveAttribute("href", `/?place=${TOULOUSE}`, { timeout: 30_000 });
    await pill.click();
    await expect(page.getByPlaceholder("HN username")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("move-panel")).toHaveCount(0);
  });

  test("a landing saves its place in the form, and an open form shows it", async ({ page, context }) => {
    // Listed in Paris (a sign-up landed there: the saved form says Paris).
    const user = await listedInParis(page, "landing");
    const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem("signUpFormState") ?? "null"));
    await expect.poll(async () => (await saved())?.city?.id).toBe(PARIS);

    // A form open in another tab, then saved with an old place, as before a
    // move; the form in that tab shows Toulouse.
    const form = await context.newPage();
    await form.goto(`/?place=${TOULOUSE}`);
    await expect(form.getByPlaceholder("HN username")).toHaveValue(user, { timeout: 30_000 });
    await expect(form.getByText("meet.hn/city/R35738/Toulouse").first()).toBeVisible({ timeout: 20_000 });

    // Landing on Paris with ?me= (where a move to Paris lands): the saved form
    // says Paris, with their socials and interests, and the open form follows.
    await page.goto(`/city/${PARIS}/Paris?me=${user}`);
    await expect.poll(async () => (await saved())?.city?.id, { timeout: 20_000 }).toBe(PARIS);
    const after = await saved();
    expect(after.username).toBe(user);
    expect(after.selectedTags).toEqual(["Startups", "Web Development"]);
    expect(after.selectedSocialsNamesToValue).toEqual({ Github: `github.com/${user}` });
    await expect(form.getByText("meet.hn/city/R71525/Paris").first()).toBeVisible({ timeout: 20_000 });
    // ...and it doesn't write its older state back.
    await form.waitForTimeout(1000);
    expect((await saved())?.city?.id).toBe(PARIS);
  });

  test("a form open in another tab follows a move: the new place, and Save (they're listed there)", async ({ page, context }) => {
    const user = await listedInParis(page, "tabs");
    const form = await context.newPage();
    await form.goto("/");
    await expect(form.getByRole("button", { name: "Save", exact: true })).toBeVisible({ timeout: 30_000 });

    // Moved to Toulouse from its page, in the first tab.
    await page.goto(TOULOUSE_URL);
    await page.getByRole("button", { name: "Live here? Join" }).click();
    await expect(page.getByTestId("move-panel")).toBeVisible();
    hnProfile(user, textFor("meet.hn/city/R35738/Toulouse", user));
    await page.getByRole("button", { name: "Confirm" }).click();
    await expect(page).toHaveURL(new RegExp(`${TOULOUSE_URL}$`), { timeout: 30_000 });
    await expect.poll(async () => (await get("USER", user))?.cityId).toBe(TOULOUSE);

    // The open form: Toulouse, and it knows they're listed there now (not
    // "Join", and its autofill would not bring Paris back).
    await expect(form.getByTestId("generated-text")).toContainText("meet.hn/city/R35738/Toulouse", { timeout: 20_000 });
    await expect(form.getByRole("button", { name: "Save", exact: true })).toBeVisible({ timeout: 20_000 });
  });

  test("the old move link (/?place=&from=) is gone: it opens the plain form", async ({ page }) => {
    await listedInParis(page, "from");
    await page.goto(`/?place=${TOULOUSE}&from=${PARIS}`);
    await expect(page.getByTestId("generated-text")).toContainText("meet.hn/city/R35738/Toulouse", { timeout: 30_000 });
    await expect(page.getByTestId("move-notice")).toHaveCount(0);
    await expect(page.getByText(/listed in/i)).toHaveCount(0);
    await expect(page.getByTestId("move-panel")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Join", exact: true })).toBeVisible();
  });

  test("listed on this page: no pill", async ({ page }) => {
    const user = await listedInParis(page, "here");
    await page.goto(`/city/${PARIS}/Paris`);
    await expect(page.getByText(user)).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1500); // the lookup that would show it
    await expect(page.getByText("Live here? Join")).toHaveCount(0);
  });
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, permissions: ["clipboard-read", "clipboard-write"] });

  test("listed elsewhere: a bottom sheet moves them from the place page", async ({ page }) => {
    const user = await listedInParis(page, "move-phone");
    await moveFlow(page, "move-sheet", user);
  });

  test("the sheet has no close button; a tap outside closes it and drops ?move", async ({ page }) => {
    await listedInParis(page, "move-close");
    await page.goto(`${TOULOUSE_URL}?move=1`);
    await expect(page.getByTestId("move-sheet")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("button", { name: "Close" })).toHaveCount(0);
    await page.mouse.click(195, 40); // above the sheet
    await expect(page.getByTestId("move-sheet")).toHaveCount(0);
    await expect(page).not.toHaveURL(/move=1/);
  });
});
