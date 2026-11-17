import { describe, expect, it } from "vitest";

import { cityGeo, distanceKm, GeoPlace, LIST_ROWS, placeLists } from "./nearby";

const place = (id: string, lat: number, lon: number, extra: Partial<GeoPlace> = {}): GeoPlace => ({
  id, name: id, hackers: 1, lat, lon, ...extra,
});
const chain = (...ids: string[]) => ids.map((id) => ({ id, name: `${id} (OSM)` }));
const ids = (l: ReturnType<typeof placeLists>) => l.rows.map((r) => r.place.id);

describe("nearest outside (a page nothing is inside)", () => {
  const manhattan = place("Manhattan", 40.7831, -73.9712, { hackers: 2 });
  const brooklyn = place("Brooklyn", 40.6526, -73.9497, { hackers: 3 });
  const sf = place("San Francisco", 37.7793, -122.4193);
  const oakland = place("Oakland", 37.8044, -122.2712);

  it("lists the nearest places, closest first, with no radius, never itself", () => {
    const l = placeLists(manhattan, [manhattan, sf, brooklyn]);
    expect(ids(l)).toEqual(["Brooklyn", "San Francisco"]);
    expect(l.rows[1]).toMatchObject({ inside: false });
    expect(l.rows[1]!.inside === false && Math.round(l.rows[1]!.km)).toBeGreaterThan(4000);
  });
  it("is symmetric and skips empty pages", () => {
    expect(ids(placeLists(sf, [oakland]))).toEqual(["Oakland"]);
    expect(ids(placeLists(oakland, [sf]))).toEqual(["San Francisco"]);
    expect(placeLists(manhattan, [{ ...brooklyn, hackers: 0 }]).rows).toEqual([]);
  });
  it("an island lists its nearest: no chain ever names it", () => {
    const tenerife = place("R2108882", 28.2936, -16.6214, { placeType: "island", countryCode: "es" });
    const puerto = place("R345394", 28.4159, -16.5533, { countryCode: "es", parents: chain("R1675167", "R349030") });
    expect(placeLists(tenerife, [tenerife, puerto]).rows).toMatchObject([{ place: { id: "R345394" }, inside: false }]);
  });
  it("stops at LIST_ROWS rows", () => {
    const many = Array.from({ length: LIST_ROWS + 5 }, (_, i) => place(`P${i}`, 40 + i / 100, -74));
    expect(placeLists(manhattan, many).rows).toHaveLength(LIST_ROWS);
  });
});

describe("inside first, then nearest", () => {
  const occitanie = place("R3792883", 43.7, 2.1, { placeType: "state", countryCode: "fr", hackers: 1 });
  const toulouse = place("R35738", 43.6, 1.44, { countryCode: "fr", hackers: 9, parents: chain("R7398", "R3792883", "R1403916") });
  const balma = place("R35741", 43.61, 1.5, { countryCode: "fr", hackers: 2, parents: chain("R7398", "R3792883", "R1403916") });
  const lyon = place("R120965", 45.76, 4.83, { countryCode: "fr", hackers: 5, parents: chain("R3227", "R3792486", "R1403916") });
  const france = place("R2202162", 46.6, 2.2, { placeType: "country", countryCode: "fr", hackers: 1 });

  it("lists the pages whose chain names it, most hackers first, then the nearest others", () => {
    const l = placeLists(occitanie, [occitanie, balma, lyon, toulouse]);
    expect(l.rows.map((r) => [r.place.id, r.inside])).toEqual([["R35738", true], ["R35741", true], ["R120965", false]]);
  });
  it("matches a country by its code (the chain's country row has no id)", () => {
    expect(placeLists(france, [france, toulouse, lyon]).rows.map((r) => [r.place.id, r.inside])).toEqual([
      ["R35738", true], ["R120965", true],
    ]);
  });
  it("a city with one page inside keeps its neighbours after it", () => {
    const sf = place("R111968", 37.7793, -122.4193, { countryCode: "us", hackers: 20 });
    const mission = place("N1", 37.76, -122.42, { countryCode: "us", parents: chain("R111968") });
    const oakland = place("R2833530", 37.8044, -122.2712, { countryCode: "us", hackers: 5 });
    expect(placeLists(sf, [sf, mission, oakland]).rows.map((r) => [r.place.id, r.inside])).toEqual([
      ["N1", true], ["R2833530", false],
    ]);
  });
  it("shows the containers a page sits in, nearest first, country last, and not again below", () => {
    const l = placeLists(toulouse, [toulouse, occitanie, france, balma]);
    expect(l.partOf.map((p) => p.id)).toEqual(["R3792883", "R2202162"]);
    expect(ids(l)).toEqual(["R35741"]);
  });
  it("more than LIST_ROWS inside: the top ones by hackers, nothing from outside", () => {
    const de = place("R51477", 51, 10, { placeType: "country", countryCode: "de", hackers: 3 });
    const towns = Array.from({ length: LIST_ROWS + 3 }, (_, i) =>
      place(`T${String(i).padStart(2, "0")}`, 48, 11, { countryCode: "de", hackers: i + 1, parents: chain("Rx") }),
    );
    const near = place("Strasbourg", 48.58, 7.75, { countryCode: "fr", hackers: 50 });
    const l = placeLists(de, [de, near, ...towns]);
    expect(l.rows).toHaveLength(LIST_ROWS);
    expect(l.rows.every((r) => r.inside)).toBe(true);
    expect(l.rows[0]!.place.hackers).toBe(LIST_ROWS + 3);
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
