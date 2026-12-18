// The map shows a place close enough that it stands apart from its
// neighbours (placeZoom, app/_lib/mapView.ts): on a place page's first view
// and after a marker click. Tiles are answered empty here: only their URLs
// (the zoom) matter, and OSM's tile policy asks not to fetch tiles needlessly.

import { expect, Page, test } from "@playwright/test";

const PARIS = "R71525";
const SPACING = 48; // PLACE_SPACING_PX
const MAX_ZOOM = 13; // MAX_PLACE_ZOOM

test.beforeEach(async ({ page }) => {
  await page.route("https://tile.openstreetmap.org/**", (r) => r.fulfill({ status: 204 }));
});

// The marker at the map's centre, how far the nearest other marker is from
// it, and the zoom of the tiles shown.
const view = (page: Page) =>
  page.evaluate(() => {
    const box = document.querySelector(".leaflet-container")!.getBoundingClientRect();
    const cx = box.left + box.width / 2, cy = box.top + box.height / 2;
    const centres = [...document.querySelectorAll(".leaflet-marker-icon")].map((m) => {
      const r = m.getBoundingClientRect();
      return [r.left + r.width / 2, r.top + r.height / 2];
    });
    const d = (a: number[], b: number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!);
    const centre = centres.reduce((a, b) => (d(b, [cx, cy]) < d(a, [cx, cy]) ? b : a));
    const others = centres.filter((c) => c !== centre).map((c) => d(c, centre));
    const zooms = [...document.querySelectorAll<HTMLImageElement>(".leaflet-tile")].map((t) => Number(t.src.split("/").at(-3)));
    return { offCentre: d(centre, [cx, cy]), nearest: Math.min(...others), zoom: Math.max(...zooms) };
  });

const standsApart = async (page: Page) =>
  expect(async () => {
    const v = await view(page);
    expect(v.offCentre).toBeLessThan(3);
    if (v.zoom < MAX_ZOOM) expect(v.nearest).toBeGreaterThanOrEqual(SPACING);
  }).toPass({ timeout: 20_000 });

test("a place page opens zoomed in on the place, apart from its neighbours, as its preview does", async ({ page }) => {
  await page.goto(`/city/${PARIS}/Paris`);
  await expect(page.locator(".leaflet-marker-icon").first()).toBeVisible({ timeout: 30_000 });
  const zoom = Number((await page.locator("[data-map-preview-city]").getAttribute("data-map-preview-city"))!.split(",")[2]);
  expect(zoom).toBeGreaterThanOrEqual(6);
  await expect.poll(async () => (await view(page)).zoom, { timeout: 30_000 }).toBe(zoom);
  await standsApart(page);
});

test("a click on a crowded marker zooms in until that place stands apart", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".leaflet-marker-icon").first()).toBeVisible({ timeout: 30_000 });
  // The marker with the most others within 15px at the world view.
  const target = await page.evaluate(() => {
    const cs = [...document.querySelectorAll(".leaflet-marker-icon")].map((m) => {
      const r = m.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    const crowd = (a: { x: number; y: number }) => cs.filter((b) => Math.hypot(a.x - b.x, a.y - b.y) < 15).length;
    const best = cs.reduce((a, b) => (crowd(b) > crowd(a) ? b : a));
    return { ...best, crowd: crowd(best) };
  });
  expect(target.crowd).toBeGreaterThan(3); // really overlapping
  await page.mouse.click(target.x, target.y);
  await page.waitForURL(/\/city\//, { timeout: 30_000 });
  await standsApart(page);
});
