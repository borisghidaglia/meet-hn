import { test, expect, type Page } from "@playwright/test";

// Marker taps while a city's page is still loading. Pages are held back by
// delaying RSC responses, as on a slow connection. Runs against
// PLAYWRIGHT_BASE_URL; for a protected preview, pass its share token in
// VERCEL_SHARE.

const DELAY_MS = 1500;

async function openParisWithMarkers(page: Page) {
  if (process.env.VERCEL_SHARE)
    await page.goto(`/?_vercel_share=${process.env.VERCEL_SHARE}`);
  await page.goto("/city/R71525/Paris");
  await expect(page.locator("[data-city-bar]:visible")).toContainText("Paris");
  await page.locator(".leaflet-control-zoom-out").click();
  await page.waitForTimeout(700);
  // Tag Paris (a) and two other cities (b, c) in view, read from their
  // tooltips.
  const names = await page.evaluate(() => {
    const map = document
      .querySelector(".leaflet-container")!
      .getBoundingClientRect();
    const found: Record<string, string> = {};
    for (const m of document.querySelectorAll(".leaflet-marker-icon")) {
      const r = m.getBoundingClientRect();
      if (r.top < map.top || r.bottom > map.bottom) continue;
      if (r.left < map.left || r.right > map.right) continue;
      m.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      const tips = document.querySelectorAll(".leaflet-tooltip");
      const tip = tips[tips.length - 1]?.textContent ?? "";
      m.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
      const key = /^Paris,/.test(tip) ? "a" : !found.b ? "b" : "c";
      if (found[key] || !/\d+ hacker/.test(tip)) continue;
      m.setAttribute(`data-${key}`, "");
      found[key] = tip.split(",")[0] ?? tip;
    }
    return found as { a: string; b: string; c: string };
  });
  expect(Object.keys(names).sort()).toEqual(["a", "b", "c"]);
  await page.route("**/*", async (route) => {
    if (route.request().headers()["rsc"])
      await new Promise((r) => setTimeout(r, DELAY_MS));
    await route.continue().catch(() => {});
  });
  return names;
}

const tap = (page: Page, key: string) =>
  page.evaluate(
    (key) =>
      document
        .querySelector(`[data-${key}]`)!
        .dispatchEvent(new MouseEvent("click", { bubbles: true })),
    key,
  );

for (const [device, use] of [
  ["phone", { viewport: { width: 390, height: 664 }, isMobile: true }],
  ["desktop", { viewport: { width: 1280, height: 800 } }],
] as const) {
  test.describe(device, () => {
    test.use(use);

    test("tapping back on this city while another loads stays here", async ({
      page,
    }) => {
      await openParisWithMarkers(page);
      const historyLength = await page.evaluate(() => history.length);
      await tap(page, "b");
      await page.waitForTimeout(300);
      await tap(page, "a");
      await page.waitForTimeout(DELAY_MS * 2 + 1000);
      expect(decodeURI(new URL(page.url()).pathname)).toBe(
        "/city/R71525/Paris",
      );
      await expect(page.locator("[aria-busy=true]")).toHaveCount(0);
      await expect(page.locator("[data-city-bar]:visible")).toContainText(
        "Paris, France",
      );
      // No new history entry for the abandoned city.
      expect(await page.evaluate(() => history.length)).toBe(historyLength);
    });

    test("the last of two taps wins", async ({ page }) => {
      const names = await openParisWithMarkers(page);
      await tap(page, "b");
      await page.waitForTimeout(300);
      await tap(page, "c");
      await page.waitForTimeout(DELAY_MS * 2 + 1000);
      await expect(page.locator("[aria-busy=true]")).toHaveCount(0);
      await expect(page.locator("[data-city-bar]:visible")).toContainText(
        names.c,
      );
    });
  });
}
