// A sign-up never moves or re-keys a page (docs/adr/0002 decision 15): the
// person joins the page they picked, whatever OSM or Nominatim say about it.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/app/_db/Client", () => ({ docClient: {} }));
vi.mock("next/cache", () => ({ unstable_cache: <T,>(fn: T) => fn, updateTag: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("@/app/_db/Place", async (actual) => ({
  ...(await actual<typeof import("@/app/_db/Place")>()),
  loadDirectory: vi.fn(),
  lookupOsm: vi.fn(),
  containingCity: vi.fn(),
}));

import { containingCity, loadDirectory, lookupOsm } from "@/app/_db/Place";
import type { City } from "@/app/_db/schema";
import { planSignUp } from "@/app/_db/signUpPlan";
import type { Place } from "@/app/_lib/nominatim";

// Milan's page: R44915, Wikidata Q490.
const milan: City = {
  id: "R44915", name: "Milan", fullName: "Milan, Lombardy, Italy", country: "Italy", countryCode: "it",
  hackers: 12, createdAt: 1, lat: 45.46, lon: 9.19, bbox: [45.38, 45.54, 9.04, 9.28], placeType: "city", state: "Lombardy", wikidata: "Q490",
};
// Another OSM object for the same city (the place node), same Wikidata.
const milanNode: Place = {
  id: "N21226369", name: "Milano", fullName: "Milan, Lombardy, Italy", country: "Italy", countryCode: "it", state: "Lombardy",
  lat: 45.46, lon: 9.19, bbox: [45.3, 45.6, 9.0, 9.4], placeType: "city", wikidata: "Q490", category: "place", type: "city",
};

function directory(pages: City[], redirects: [string, string][] = []) {
  const cities = new Map(pages.map((c) => [c.id, c]));
  const redirectMap = new Map(redirects);
  const places = pages.map((c) => ({ ...c, state: c.state ?? null, bbox: c.bbox ?? null, placeType: c.placeType ?? null, wikidata: c.wikidata ?? null }) as Place);
  return {
    page: (id: string) => places.find((p) => p.id === id), redirect: (id: string) => redirectMap.get(id),
    pages: places, cities, redirectMap,
  };
}

beforeEach(() => {
  vi.mocked(loadDirectory).mockResolvedValue(directory([milan]) as never);
  vi.mocked(containingCity).mockResolvedValue(null);
  // Nominatim has nothing for the page's own object (as for Milan after its
  // tags were wiped): it must change nothing.
  vi.mocked(lookupOsm).mockImplementation(async (id: string) => (id === milanNode.id ? milanNode : null));
});

describe("planSignUp never re-keys a page", () => {
  it("picking the page joins it, with no OSM lookup at all", async () => {
    const plan = (await planSignUp("R44915"))!;
    expect(plan).toMatchObject({ pageId: "R44915", resolution: "page", create: false });
    expect(plan).not.toHaveProperty("rekey");
    expect(lookupOsm).not.toHaveBeenCalled();
  });

  it("Milan-style vandalism: a pick of another object with the page's Wikidata joins the page, which keeps its id", async () => {
    const plan = (await planSignUp(milanNode.id))!;
    expect(plan).toMatchObject({ pageId: "R44915", matchedPageId: "R44915", resolution: "match", rule: "wikidata", create: false });
    expect(plan.city).toBe(milan); // the stored page, unchanged
    expect(plan.redirect).toMatchObject({ from: milanNode.id, to: "R44915" });
    expect(plan).not.toHaveProperty("rekey");
    // Only the pick is looked up; the page's own object never is.
    expect(vi.mocked(lookupOsm).mock.calls).toEqual([[milanNode.id]]);
  });

  it("an old id that redirects joins the page it lands on", async () => {
    vi.mocked(loadDirectory).mockResolvedValue(directory([milan], [["45.46,9.19", "R44915"]]) as never);
    expect(await planSignUp("45.46,9.19")).toMatchObject({ pageId: "R44915", resolution: "redirect", create: false });
  });
});

// No sign-ups on a continent (docs/adr/0002 decision 10), however the pick
// reaches it.
describe("planSignUp never lands on a continent", () => {
  const antarctica: City = {
    id: "N36966060", name: "Antarctica", fullName: "Antarctica", country: "", countryCode: "aq",
    hackers: 0, createdAt: 1, lat: -79.4, lon: 0, placeType: "continent", wikidata: "Q51",
  };
  const station: Place = {
    id: "N123", name: "A station", fullName: "A station, Antarctica", country: "", countryCode: "aq", state: null,
    lat: -77.8, lon: 166.7, bbox: null, placeType: "village", wikidata: null, category: "place", type: "village",
  };

  it("not through a redirect to it", async () => {
    vi.mocked(loadDirectory).mockResolvedValue(directory([antarctica], [[station.id, antarctica.id]]) as never);
    vi.mocked(lookupOsm).mockResolvedValue(station);
    expect(await planSignUp(station.id)).toBeNull();
  });

  it("not through the same Wikidata item", async () => {
    vi.mocked(loadDirectory).mockResolvedValue(directory([antarctica]) as never);
    vi.mocked(lookupOsm).mockResolvedValue({ ...station, wikidata: "Q51" });
    expect(await planSignUp(station.id)).toBeNull();
  });
});
