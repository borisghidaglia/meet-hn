import { describe, expect, it } from "vitest";

import { cityGeo, distanceKm, GeoPlace, GROUP_OVER, placeLists } from "./nearby";

const place = (id: string, lat: number, lon: number, extra: Partial<GeoPlace> = {}): GeoPlace => ({
  id, name: id, hackers: 1, lat, lon, ...extra,
});
const chain = (...ids: string[]) => ids.map((id) => ({ id, name: `${id} (OSM)` }));

describe("nearby (pages no chain names)", () => {
  const manhattan = place("Manhattan", 40.7831, -73.9712, { hackers: 2 });
  const brooklyn = place("Brooklyn", 40.6526, -73.9497, { hackers: 3 });
  const sf = place("San Francisco", 37.7793, -122.4193);
  const oakland = place("Oakland", 37.8044, -122.2712);

  it("lists places within 25 km, closest first, but never itself", () => {
    const l = placeLists(manhattan, [manhattan, brooklyn, sf]);
    expect(l.kind).toBe("nearby");
    if (l.kind !== "nearby") return;
    expect(l.near.map((x) => x.place.id)).toEqual(["Brooklyn"]);
    expect(l.hackers).toBe(3);
  });
  it("is symmetric and skips empty pages", () => {
    expect(placeLists(sf, [oakland])).toMatchObject({ kind: "nearby", near: [{ place: { id: "Oakland" } }] });
    expect(placeLists(oakland, [sf])).toMatchObject({ kind: "nearby", near: [{ place: { id: "San Francisco" } }] });
    expect(placeLists(manhattan, [{ ...brooklyn, hackers: 0 }])).toMatchObject({ near: [] });
  });
  it("keeps Nearby for an island: no chain ever names it", () => {
    const tenerife = place("R2108882", 28.2936, -16.6214, { placeType: "island", countryCode: "es" });
    const puerto = place("R345394", 28.4159, -16.5533, { countryCode: "es", parents: chain("R1675167", "R349030") });
    const l = placeLists(tenerife, [tenerife, puerto]);
    expect(l).toMatchObject({ kind: "nearby", near: [{ place: { id: "R345394" } }] });
  });
});

describe("inside (pages other chains name)", () => {
  const occitanie = place("R3792883", 43.7, 2.1, { placeType: "state", countryCode: "fr", hackers: 1 });
  const toulouse = place("R35738", 43.6, 1.44, { countryCode: "fr", hackers: 9, parents: chain("R7398", "R3792883", "R1403916") });
  const balma = place("R35741", 43.61, 1.5, { countryCode: "fr", hackers: 2, parents: chain("R7398", "R3792883", "R1403916") });
  const lyon = place("R120965", 45.76, 4.83, { countryCode: "fr", hackers: 5, parents: chain("R3227", "R3792486", "R1403916") });

  it("lists every page whose chain names it, most hackers first, instead of Nearby", () => {
    const l = placeLists(occitanie, [occitanie, toulouse, balma, lyon]);
    expect(l.kind).toBe("inside");
    if (l.kind !== "inside") return;
    expect(l.groups).toHaveLength(1);
    expect(l.groups[0]!.places.map((p) => p.id)).toEqual(["R35738", "R35741"]);
    expect(l).toMatchObject({ places: 2, hackers: 11 });
  });
  it("matches a country by its code (the chain's country row has no id)", () => {
    const france = place("R2202162", 46.6, 2.2, { placeType: "country", countryCode: "fr", hackers: 1 });
    const l = placeLists(france, [france, toulouse, lyon]);
    expect(l).toMatchObject({ kind: "inside", places: 2, hackers: 14 });
  });
  it("shows the containers a page sits in, nearest first, country last", () => {
    const france = place("R2202162", 46.6, 2.2, { placeType: "country", countryCode: "fr", hackers: 1 });
    const l = placeLists(toulouse, [toulouse, occitanie, france, balma]);
    expect(l.partOf.map((p) => p.id)).toEqual(["R3792883", "R2202162"]);
    // Nearby leaves out what is already listed as a container.
    expect(l).toMatchObject({ kind: "nearby", near: [{ place: { id: "R35741" } }] });
  });
  it("groups a long list by the next area down, the biggest group first", () => {
    const de = place("R51477", 51, 10, { placeType: "country", countryCode: "de", hackers: 3 });
    const bavaria = place("R2145268", 48.9, 11.4, { placeType: "state", countryCode: "de", hackers: 1, parents: [] });
    const towns = Array.from({ length: GROUP_OVER + 1 }, (_, i) =>
      place(`T${i}`, 48, 11, {
        countryCode: "de", hackers: i < 4 ? 1 : 2,
        parents: i < 4 ? chain("Rx", "R2145268") : [{ id: "R62422", name: "Berlin" }],
      }),
    );
    const l = placeLists(de, [de, bavaria, ...towns]);
    expect(l.kind).toBe("inside");
    if (l.kind !== "inside") return;
    expect(l.groups.map((g) => [g.area?.id, g.area?.name, g.places.length, g.hackers])).toEqual([
      ["R62422", "Berlin", 9, 18],
      ["R2145268", "R2145268", 5, 5], // named after the Bavaria page, which heads its own group
    ]);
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
