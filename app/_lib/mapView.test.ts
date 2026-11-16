import { describe, expect, it } from "vitest";

import { CITY_ZOOM, MAP_PREVIEW_ID, mapPreviewScript, parseAtParam, REGION_ZOOM, TILE_URL } from "./mapView";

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
  const previewTiles = (search: string) => {
    window.history.replaceState(null, "", `/${search}`);
    document.body.innerHTML = `<div id="${MAP_PREVIEW_ID}"></div>`;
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

  it("ignores an invalid ?at= and opens on the region", () => {
    const tiles = previewTiles("?at=91,0");
    expect(tiles.length).toBeGreaterThan(0);
    expect(tiles.every((t) => t?.startsWith(TILE_URL.split("{z}")[0] + `${REGION_ZOOM}/`))).toBe(true);
  });
});
