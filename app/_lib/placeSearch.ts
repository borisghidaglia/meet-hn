// What the sign-up search shows: places already on meet.hn first, each with
// its count, then the other OpenStreetMap results, marked as new. Only
// continents are left out (OSM place=continent, docs/adr/0002 decision 10):
// any other result can be picked. The point is that people see where
// others already are (one Paris with 38 hackers, not five unlabeled Parises),
// rather than a rule deciding what counts as a place.

// A page on meet.hn, as the search knows it (served by app/places.json).
export type KnownPlace = {
  id: string;
  name: string;
  fullName: string;
  hackers: number;
  country?: string;
  countryCode?: string;
  placeType?: string; // OSM's own word for it (city, province, …), shown as is
  wikidata?: string;
};

// An OSM search result, as the picker gets it (app/_db/City.client.ts).
export type OsmResult = {
  id: string;
  name: string;
  fullName: string;
  country?: string;
  countryCode?: string;
  addresstype: string;
  wikidata?: string;
};

export type SearchList<T extends OsmResult = OsmResult> = { known: KnownPlace[]; fresh: T[] };

const MAX_KNOWN = 6;

// Case, accents and spacing don't matter: "sao paulo" finds São Paulo.
export const fold = (s: string) =>
  s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();

// OSM's addresstype for a place=continent object.
const isContinent = (type: string | undefined) => type === "continent";

export function searchList<T extends OsmResult>(query: string, allPlaces: KnownPlace[], allOsm: T[]): SearchList<T> {
  const places = allPlaces.filter((p) => !isContinent(p.placeType));
  const osm = allOsm.filter((r) => !isContinent(r.addresstype));
  const byId = new Map(places.map((p) => [p.id, p]));
  const byWikidata = new Map<string, KnownPlace[]>();
  for (const p of places) if (p.wikidata) byWikidata.set(p.wikidata, [...(byWikidata.get(p.wikidata) ?? []), p]);

  // Places OSM itself returned: the same object, or the same Wikidata item
  // (which survives OSM edits that change the object).
  const fromOsm = new Set<string>();
  const fresh: T[] = [];
  for (const r of osm) {
    const hits = byId.has(r.id) ? [byId.get(r.id)!] : r.wikidata ? (byWikidata.get(r.wikidata) ?? []) : [];
    if (hits.length) hits.forEach((p) => fromOsm.add(p.id));
    else fresh.push(r);
  }

  // Places whose name matches what was typed, whatever OSM returns today: a
  // page whose OSM object changed or vanished still shows. Only the part
  // before a comma is a name ("Paris, France" → "Paris").
  const q = fold(query.split(",")[0] ?? "");
  const exact = new Set<string>();
  const prefix: KnownPlace[] = [];
  if (q.length >= 2)
    for (const p of places) {
      const n = fold(p.name);
      if (n === q) exact.add(p.id);
      else if (n.startsWith(q)) prefix.push(p);
    }

  // Exact names and OSM's own matches first, then other names starting with
  // the query; busiest first within each.
  const busiest = (a: KnownPlace, b: KnownPlace) => b.hackers - a.hackers;
  const first = [...new Set([...exact, ...fromOsm])].map((id) => byId.get(id)!).sort(busiest);
  const rest = prefix.filter((p) => !fromOsm.has(p.id)).sort(busiest);
  const known = [...first, ...rest].slice(0, Math.max(MAX_KNOWN, first.length));

  // One new entry per label, and none with the label of a place listed above
  // (Paris the commune and Paris the city read the same: people pick the page
  // that is listed, and land exactly there; the server joins nothing by name).
  const shown = new Set(known.map((p) => p.fullName));
  const seen = new Set<string>();
  const freshList = fresh.filter((r) => {
    if (shown.has(r.fullName) || seen.has(r.fullName)) return false;
    seen.add(r.fullName);
    return true;
  });
  return { known, fresh: freshList };
}

export const hackersLabel = (n: number) => `${n} ${n === 1 ? "hacker" : "hackers"}`;
