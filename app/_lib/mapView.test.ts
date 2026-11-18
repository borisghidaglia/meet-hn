import { describe, expect, it } from "vitest";

import { CITY_ZOOM, MAP_PREVIEW_CITY_ATTR, MAP_PREVIEW_ID, mapPreviewScript, MAX_PLACE_ZOOM, parseAtParam, placeZoom, REGION_ZOOM, TILE_URL } from "./mapView";

describe("parseAtParam", () => {
  it("reads lat,lon", () => {
    expect(parseAtParam("-75.0,0.0")).toEqual({ lat: -75, lon: 0 });
    expect(parseAtParam("48.8566, 2.3522")).toEqual({ lat: 48.8566, lon: 2.3522 });
    expect(parseAtParam("90,-180")).toEqual({ lat: 90, lon: -180 });
  });

  it("gives null for anything else, so the map opens as usual", () => {
    for (const v of [null, "", "48.8", "48.8,", ",2.3", "a,b", "1e3,2", "NaN,0", "Infinity,0", "48.8,2.3,1", "91,0", "-90.5,0", "0,180.1", "0,-181", "0x10,0"])
      expect(parseAtParam(v), String(v)).toBeNull();
  });

  // The pre-JS preview runs the function's own source: it must work as is.
  it("is embedded in the preview script, and its source runs on its own", () => {
    expect(mapPreviewScript).toContain(String(parseAtParam));
    const copy = new Function(`return (${String(parseAtParam)})`)() as typeof parseAtParam;
    expect(copy("-75.0,0.0")).toEqual({ lat: -75, lon: 0 });
    expect(copy("91,0")).toBeNull();
  });
});

describe("mapPreviewScript", () => {
  // Runs the inline script on a 512x256 preview and returns its tile URLs.
  const previewTiles = (search: string, city?: string) => {
    window.history.replaceState(null, "", `/${search}`);
    document.body.innerHTML = (city ? `<div ${MAP_PREVIEW_CITY_ATTR}="${city}"></div>` : "") + `<div id="${MAP_PREVIEW_ID}"></div>`;
    const el = document.getElementById(MAP_PREVIEW_ID)!;
    Object.defineProperty(el, "clientWidth", { value: 512 });
    Object.defineProperty(el, "clientHeight", { value: 256 });
    new Function(mapPreviewScript)();
    return [...el.querySelectorAll("img")].map((i) => i.getAttribute("src"));
  };

  it("opens on ?at= at the city zoom", () => {
    // 48.85,2.35 (Paris) at zoom 6 is tile 32/22.
    expect(previewTiles("?at=48.85,2.35")).toContain(TILE_URL.replace("{z}", String(CITY_ZOOM)).replace("{x}", "32").replace("{y}", "22"));
  });

  it("opens a city page on the city, at the zoom the page gives", () => {
    // 48.85,2.35 (Paris) at zoom 9 is tile 259/176.
    expect(previewTiles("", "48.85,2.35,9")).toContain(TILE_URL.replace("{z}", "9").replace("{x}", "259").replace("{y}", "176"));
  });

  it("ignores an invalid ?at= and opens on the region", () => {
    const tiles = previewTiles("?at=91,0");
    expect(tiles.length).toBeGreaterThan(0);
    expect(tiles.every((t) => t?.startsWith(TILE_URL.split("{z}")[0] + `${REGION_ZOOM}/`))).toBe(true);
  });
});

describe("placeZoom", () => {
  const paris = { lat: 48.8566, lon: 2.3522 };

  it("shows a place with no close neighbour at the city zoom", () => {
    expect(placeZoom(paris, [paris])).toBe(CITY_ZOOM);
    expect(placeZoom(paris, [paris, { lat: 40.4168, lon: -3.7038 }])).toBe(CITY_ZOOM); // Madrid
    expect(placeZoom(paris, [])).toBe(CITY_ZOOM);
  });

  it("zooms in until the nearest neighbour is 48px away, up to the cap", () => {
    // Versailles, ~17 km: at zoom 9 (~200 m/px here) about 70px away, at 8 about 35px.
    expect(placeZoom(paris, [paris, { lat: 48.8049, lon: 2.1204 }])).toBe(9);
    // 1 km away: closer each level, so the deepest the map shows a place at.
    const near = placeZoom(paris, [{ lat: 48.8656, lon: 2.3522 }]);
    expect(near).toBeGreaterThan(9);
    expect(near).toBeLessThanOrEqual(MAX_PLACE_ZOOM);
    expect(placeZoom(paris, [{ lat: 48.8567, lon: 2.3522 }])).toBe(MAX_PLACE_ZOOM);
  });

  it("only the nearest neighbour counts", () => {
    const far = { lat: 48.8049, lon: 2.1204 };
    const near = { lat: 48.8656, lon: 2.3522 };
    expect(placeZoom(paris, [far, near, paris])).toBe(placeZoom(paris, [near]));
  });
});
