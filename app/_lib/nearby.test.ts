import { describe, expect, it } from "vitest";

import { cityGeo, distanceKm, GeoPlace, LIST_ROWS, pinsInside, placeLists, REACH_KM } from "./nearby";
import { Outline, outlineOf } from "./outline";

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

  it("lists the places within REACH_KM, closest first, never itself, nothing farther", () => {
    const newark = place("Newark", 40.7357, -74.1724);
    const l = placeLists(manhattan, [manhattan, sf, newark, brooklyn]);
    expect(ids(l)).toEqual(["Brooklyn", "Newark"]);
    expect(l.rows.every((r) => !r.inside && r.km <= REACH_KM)).toBe(true);
    expect(placeLists(sf, [sf, manhattan]).rows).toEqual([]);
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
    const many = Array.from({ length: LIST_ROWS + 5 }, (_, i) => place(`P${i}`, 40.7 + i / 100, -74));
    expect(placeLists(manhattan, many).rows).toHaveLength(LIST_ROWS);
  });
});

describe("inside first, then nearest", () => {
  const occitanie = place("R3792883", 43.7, 2.1, { placeType: "state", countryCode: "fr", hackers: 1 });
  const toulouse = place("R35738", 43.6, 1.44, { countryCode: "fr", hackers: 9, parents: chain("R7398", "R3792883", "R1403916") });
  const balma = place("R35741", 43.61, 1.5, { countryCode: "fr", hackers: 2, parents: chain("R7398", "R3792883", "R1403916") });
  const lyon = place("R120965", 45.76, 4.83, { countryCode: "fr", hackers: 5, parents: chain("R3227", "R3792486", "R1403916") });
  const france = place("R2202162", 46.6, 2.2, { placeType: "country", countryCode: "fr", hackers: 1 });

  it("lists the pages whose chain names it, most hackers first, then only others in reach", () => {
    const carcassonne = place("R1", 43.21, 2.35, { countryCode: "fr", hackers: 1, parents: chain("R7398") });
    const l = placeLists(occitanie, [occitanie, balma, lyon, carcassonne, toulouse]);
    // Lyon is ~300 km away: never listed. Carcassonne (in reach, its chain not naming Occitanie) comes last.
    expect(l.rows.map((r) => [r.place.id, r.inside])).toEqual([["R35738", true], ["R35741", true], ["R1", false]]);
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

describe("with outlines", () => {
  // A city about 22 km wide around (0.5, 0.5); distances in km are ~111 a degree.
  const sq = (w: number, s: number, e: number, n: number): Outline =>
    outlineOf({ type: "Polygon", coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] })!;
  const city = place("R1", 0.5, 0.5, { hackers: 9 });
  const own = sq(0.4, 0.4, 0.6, 0.6);
  const district = place("R2", 0.45, 0.45); // its outline fits inside the city
  const block = place("N3", 0.55, 0.55); // pin only, pin inside
  const region = place("R4", 0.58, 0.58); // pin inside, but its outline is far bigger
  const town = place("N5", 0.5, 1.4); // 0.8° east of the city's edge: ~89 km, ~100 km from its pin
  const far = place("N6", 0.5, 1.6); // ~111 km from the edge
  const all = [city, district, block, region, town, far];
  const outlines = new Map<string, Outline>([["R1", own], ["R2", sq(0.42, 0.42, 0.5, 0.5)], ["R4", sq(0, 0, 2, 2)]]);

  it("a place whose pin is inside and whose outline fits is inside; a pin-only place needs only its pin", () => {
    expect(pinsInside(own, all)).toEqual(["R1", "R2", "N3", "R4"]);
    const l = placeLists(city, all, outlines);
    expect(l.rows.filter((r) => r.inside).map((r) => r.place.id).sort()).toEqual(["N3", "R2"]);
    expect(l.inside).toBe(2);
  });
  it("measures from the outline to the other place's pin, and stops at REACH_KM", () => {
    const out = placeLists(city, all, outlines).rows.filter((r) => !r.inside);
    expect(out.map((r) => r.place.id)).toEqual(["R4", "N5"]); // the big region: pin inside, 0 km
    expect(out[1]!.inside === false && Math.round(out[1]!.km)).toBe(89);
  });
  it("without an outline, it measures from the pin, and only the chain says what is inside", () => {
    const l = placeLists(city, all);
    expect(l.inside).toBe(0);
    expect(ids(l)).not.toContain("N5"); // ~100.1 km from the pin
  });
  it("a page's own containers never show as inside or nearby", () => {
    const inRegion = { ...city, parents: chain("R4") };
    const l = placeLists(inRegion, [inRegion, district, block, region, town], outlines);
    expect(ids(l)).not.toContain("R4");
    expect(l.partOf.map((p) => p.id)).toEqual(["R4"]);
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
