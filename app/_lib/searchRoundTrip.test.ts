// Search round-trip: for every merged page (and the ones people complained
// about), replay what a newcomer got when searching its name, and check where
// each result would land at sign-up. Real Nominatim responses, recorded once
// (by scripts/recordSearchRoundTrip.ts, in git history at 27e800f), so this
// runs offline. To test against today's OSM, restore that script and re-record.

import { describe, expect, it } from "vitest";

import fixture from "./__fixtures__/searchRoundTrip.json";
import { Place, toPlace } from "./nominatim";
import { Directory, resolvePlace, sameCountry, stateRelation } from "./resolvePlace";

const pages = fixture.directory as Place[];
const byId = new Map(pages.map((p) => [p.id, p]));
const dir: Directory = { page: (id) => byId.get(id), redirect: () => undefined, pages };
const land = (p: Place) => {
  const r = resolvePlace(p, dir);
  return "pageId" in r ? r.pageId : null;
};
const searches = fixture.searches.map((s) => ({
  ...s,
  page: byId.get(s.pageId)!,
  results: s.results.map((r) => ({ ...toPlace(r)!, addresstype: r.addresstype ?? "" })),
}));


describe("search round-trip", () => {
  it("recorded enough searches to mean something", () => {
    expect(searches.length).toBeGreaterThan(40);
  });

  it("a result lands on another page only when it carries that page's Wikidata", () => {
    const unproven = searches.flatMap((s) =>
      s.results.flatMap((r) => {
        const id = land(r);
        const p = id && id !== r.id ? byId.get(id) : undefined;
        return p && !(r.wikidata && r.wikidata === p.wikidata) ? [`${s.query}: ${r.id} → ${p.id}`] : [];
      }),
    );
    expect(unproven).toEqual([]);
  });

  it("no two pages in the plan are ones sign-up would join (pipeline = sign-up rules)", () => {
    const joinable = pages.flatMap((p) => {
      const r = resolvePlace(p, { page: () => undefined, redirect: () => undefined, pages: pages.filter((q) => q.id !== p.id) });
      return r.kind === "match" ? [`${p.id} ${p.fullName} ⇒ ${r.pageId} by ${r.rule}`] : [];
    });
    expect(joinable).toEqual([]);
  });

  it("never merges across countries or states", () => {
    const bad = searches.flatMap((s) =>
      s.results.flatMap((r) => {
        const id = land(r);
        const p = id ? byId.get(id) : undefined;
        if (!p || p.id === r.id) return [];
        return !sameCountry(r, p) || stateRelation(r, p) === "different" ? [`${r.id} ${r.fullName} → ${p.id} ${p.fullName}`] : [];
      }),
    );
    expect(bad).toEqual([]);
  });

  it("Paris's same-Wikidata sibling joins the city page; same-label siblings don't", () => {
    const at = (q: string, id: string) => land(searches.find((s) => s.query === q)!.results.find((r) => r.id === id)!);
    expect(at("Paris", "R7444")).toBe("R71525"); // suburb, same Wikidata
    expect(at("Paris", "R1641193")).toBeNull(); // city_district, same label only
    expect(at("Toulouse", "R1649040")).toBeNull(); // Toulouse Métropole, same label only
  });

  it("keeps a region separate from its city (New York State, Málaga province)", () => {
    const at = (q: string, id: string) => searches.find((s) => s.query === q)!.results.find((r) => r.id === id)!;
    expect(land(at("New York", "R61320"))).toBeNull();
    expect(resolvePlace(at("Málaga", "R5275848"), dir)).toMatchObject({ kind: "new", suspects: [{ pageId: "N21750065" }] });
  });
});
