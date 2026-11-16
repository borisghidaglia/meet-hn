import { describe, expect, it } from "vitest";

import { fold, hackersLabel, KnownPlace, OsmResult, searchList } from "./placeSearch";

const K = (p: Partial<KnownPlace> & { id: string; name: string; hackers: number }): KnownPlace => ({ fullName: p.name, ...p });
const O = (p: Partial<OsmResult> & { id: string; name: string }): OsmResult => ({
  fullName: p.name, country: "", countryCode: "", addresstype: "city", ...p,
});
const ids = (l: { id: string }[]) => l.map((x) => x.id);

const places = [
  K({ id: "R347950", name: "Barcelona", fullName: "Barcelona, Barcelonès, Barcelona, Catalonia, Spain", hackers: 16, wikidata: "Q1492" }),
  K({ id: "R349035", name: "Barcelona", fullName: "Barcelona, Catalonia, Spain", hackers: 1, placeType: "province" }),
  K({ id: "es-Barcelona", name: "Barcelona", fullName: "Barcelona, Spain", hackers: 1 }),
  K({ id: "R71525", name: "Paris", fullName: "Paris, Ile-de-France, Metropolitan France, France", hackers: 38, wikidata: "Q90" }),
  K({ id: "R1", name: "São Paulo", hackers: 20 }),
  K({ id: "R2", name: "Parisot", hackers: 1 }),
];

describe("searchList", () => {
  it("lists every page with the typed name, busiest first, before new places", () => {
    const osm = [O({ id: "R347950", name: "Barcelona" }), O({ id: "R349035", name: "Barcelona" }), O({ id: "N9", name: "Barcelona", fullName: "Barcelona, Anzoátegui, Venezuela" })];
    const l = searchList("Barcelona", places, osm);
    expect(ids(l.known)).toEqual(["R347950", "R349035", "es-Barcelona"]);
    expect(ids(l.fresh)).toEqual(["N9"]);
  });

  it("finds a page by Wikidata when OSM returns another object for it", () => {
    const l = searchList("Paris, France", places, [O({ id: "R7444", name: "Paris", fullName: "Paris (commune)", wikidata: "Q90" })]);
    expect(ids(l.known)[0]).toBe("R71525");
    expect(l.fresh).toEqual([]);
  });

  it("hides a new entry whose label is already listed as a page", () => {
    const label = "Paris, Ile-de-France, Metropolitan France, France";
    const l = searchList("Paris", places, [O({ id: "R71525", name: "Paris", fullName: label }), O({ id: "R7444", name: "Paris", fullName: label })]);
    expect(ids(l.fresh)).toEqual([]);
  });

  it("finds pages by name with no OSM answer yet, ignoring accents and case", () => {
    expect(ids(searchList("sao paulo", places, []).known)).toEqual(["R1"]);
    expect(ids(searchList("pari", places, []).known)).toEqual(["R71525", "R2"]);
    expect(searchList("p", places, []).known).toEqual([]);
  });

  it("keeps everything OSM returns pickable, even a country", () => {
    const l = searchList("Germany", places, [O({ id: "R51477", name: "Germany", addresstype: "country" })]);
    expect(ids(l.fresh)).toEqual(["R51477"]);
  });

  it("leaves continents out, new or already a page", () => {
    const withAntarctica = [...places, K({ id: "N36966060", name: "Antarctica", hackers: 0, placeType: "continent" })];
    const osm = [
      O({ id: "N36966060", name: "Antarctica", addresstype: "continent" }),
      O({ id: "N2", name: "Europe", addresstype: "continent" }),
      O({ id: "R3", name: "Antarctica", fullName: "Antarctica (country)", addresstype: "country" }),
    ];
    expect(searchList("Antarctica", withAntarctica, osm)).toEqual({ known: [], fresh: [osm[2]] });
    expect(searchList("Europe", places, osm.slice(1, 2)).fresh).toEqual([]);
  });
});

describe("fold", () => {
  it("drops accents, case and extra spaces", () => expect(fold("  İzmir  Köln ")).toBe("izmir koln"));
});

describe("hackersLabel", () => {
  it("counts hackers, singular for one", () => {
    expect(hackersLabel(1)).toBe("1 hacker");
    expect(hackersLabel(38)).toBe("38 hackers");
  });
});
