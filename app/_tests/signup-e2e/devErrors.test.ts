// An address no page has goes to the map (components/RedirectHome.tsx, from
// app/not-found.tsx), and the dev server shows no error on the way.
// app/not-found.test.tsx pins why the redirect must be a browser one.

import { expect, test } from "@playwright/test";

test("a missing page goes to the map, with no error", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(e.message));

  await page.goto("/city/R71525/Paris");
  await expect(page.getByText("hackers in")).toBeVisible({ timeout: 30_000 });
  await page.goto("/no-such-page-at-all");
  await page.waitForURL((u) => u.pathname === "/", { timeout: 30_000 });
  await expect(page.getByPlaceholder("HN username")).toBeVisible({ timeout: 30_000 });
  expect(errors).toEqual([]);
});
