import { describe, expect, it } from "vitest";

import { cityGeo, distanceKm, GeoPlace, partOf } from "./nearby";

const place = (id: string, lat: number, lon: number, extra: Partial<GeoPlace> = {}): GeoPlace => ({
  id, name: id, hackers: 1, lat, lon, ...extra,
});
const chain = (...ids: string[]) => ids.map((id) => ({ id, name: `${id} (OSM)` }));

describe("partOf", () => {
  const occitanie = place("R3792883", 43.7, 2.1, { placeType: "state", countryCode: "fr" });
  const france = place("R2202162", 46.6, 2.2, { placeType: "country", countryCode: "fr" });
  const toulouse = place("R35738", 43.6, 1.44, { countryCode: "fr", hackers: 9, parents: chain("R7398", "R3792883", "R1403916") });

  it("lists the pages the chain names, nearest first, then the country by its code", () => {
    expect(partOf(toulouse, [toulouse, france, occitanie]).map((p) => p.id)).toEqual(["R3792883", "R2202162"]);
  });
  it("skips empty pages and the page itself, and a country is part of nothing", () => {
    expect(partOf(toulouse, [toulouse, { ...occitanie, hackers: 0 }]).map((p) => p.id)).toEqual([]);
    expect(partOf(france, [france, occitanie, toulouse])).toEqual([]);
  });
  it("a place no chain names (an island) and in no country page's code is part of nothing", () => {
    const tenerife = place("R2108882", 28.29, -16.62, { placeType: "island", countryCode: "es" });
    expect(partOf(tenerife, [tenerife, france])).toEqual([]);
  });
});

describe("cityGeo", () => {
  it("reads legacy lat,lon ids and explicit fields", () => {
    expect(cityGeo({ id: "48.85,2.35", name: "Paris", hackers: 1 })).toMatchObject({ lat: 48.85, lon: 2.35 });
    expect(cityGeo({ id: "R71525", name: "Paris", hackers: 1, lat: 1, lon: 2 })).toMatchObject({ lat: 1, lon: 2 });
    expect(cityGeo({ id: "fr-Paris", name: "Paris", hackers: 1 })).toBeNull();
  });
  it("distanceKm is roughly right (Manhattan–Brooklyn ≈ 14 km centre to centre)", () => {
    expect(distanceKm({ lat: 40.7831, lon: -73.9712 }, { lat: 40.6526, lon: -73.9497 })).toBeCloseTo(14.6, 0);
  });
});
