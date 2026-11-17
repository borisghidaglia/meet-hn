# 0002 — Users choose where they land; correction over classification

- Status: Accepted (not implemented yet)
- Date: 2026-11-16
- Builds on: [0001](0001-osm-place-identity.md)

## Context

Rules for which places may get their own page (cities vs regions vs streets,
roll-ups, tiers) kept breaking on real data. Examples: Barcelona province vs
the city, Shanghai's region and city pages, Weserstraße. Rules like these won't
hold at planet scale.

## Decisions

1. **Don't restrict locations.** Users pick where they land. The site makes
   the landing easy to understand and easy to correct. No classification rules.
2. **Sign-up shows where you'll land.** Picking a place flies the map to it.
   A brand-new place shows as a grey pin, unlike the orange existing ones, so
   it is clearly new. Existing places are listed first (done).
3. **Self-correction on place pages.** The page offers "Move here" only when
   the username in the saved sign-up form (localStorage) is actually listed
   on meet.hn. Otherwise it offers "Add yourself here", which also moves an
   already-listed user (decision 4). This covers a form filled in but never
   submitted, a shared browser, and a new device. Approved by Boris on
   2026-11-16. "Move here" opens sign-up with this place
   pre-filled, clearly flagged as changed. It also makes plain that the move
   only happens once they update the link in their HN profile; nothing
   implies it is done before then. Boris's HN posts are when people return
   to fix it.
4. **Signing up again moves, never duplicates.** One user row; the old page
   −1, the new page +1.
5. **Merge only provable same-place duplicates:** the same Wikidata item or
   the same OSM object (e.g. Shanghai). A different place the user picked,
   like Barcelona province, stays; users can move themselves.
6. **Empty places are not deleted.** Each becomes a redirect to the map,
   centred on its spot. If someone signs up there later, the page comes back.
7. **Perfect backward compatibility for links.** Every old link in any
   profile lands on the right live OSM page in one hop; nothing ever 404s.
   Old pages keep the level the user picked (Chelsea stays Chelsea,
   Weserstraße stays the street).
8. **Hard invariant: a page's hacker count is never negative.** It is
   enforced in code and in data:
   - Every decrement is guarded. It is conditional on the page existing and
     on `hackers > 0`. It never creates a row and never goes below 0.
   - A sign-up or move reads the user straight from the database, not the
     cache.
   - It writes the user row and both counts in one all-or-nothing
     transaction: the user row conditional on the cityId just read, the old
     page −1 only if that page exists, the new page +1.
   - A double submit or a stale read then fails cleanly instead of
     miscounting.
   - Data checks (smoke checks, migrations) treat a negative or phantom
     count as an error.
9. **Keep the same-tier check in the sign-up Wikidata rule** (in
   `app/_lib/resolvePlace.ts`) as it is. Future sign-ups get no automatic
   region↔city joins: users pick, and can move themselves (decision 1).
   - The one exception is a one-time merge of the 3 checked same-Wikidata
     groups: Shanghai (Q8686), Mexico City (Q1489) and Singapore (Q334).
   - It runs as a one-off script, applied later with Boris's OK.
   - Barcelona province stays.
10. **Continents are excluded from the sign-up search results** (OSM
    `place=continent`). The one existing continent page today is Antarctica
    (N36966060, 0 hackers). Being empty, it falls under decision 6.
11. **One "Nearest" list on every page** (revised 2026-11-17; it replaced
    "the inside list instead of a 25 km Nearby", which took Oakland and
    Berkeley off San Francisco because one small page sat inside it).
    - At most 10 rows, shared. First the pages inside this one, most hackers
      first. A page is inside when its OSM parent chain names this one, or
      it has this country's code (the chain's country row has no ID), or by
      shape: its pin is inside this page's outline and its own outline fits
      inside it (a pin-only page needs only its pin). This page's own
      containers never count.
    - The rows left go to other pages within 100 km, closest first, each
      with its distance. Nothing farther, ever. With none in reach, that part
      is simply absent: no "nobody nearby" line, no far fallback.
    - Distances run from this page's OSM outline (simplified by Nominatim to
      about 500 m) to the other page's pin; a page with no outline is
      measured from its pin. So distances are not symmetric: A to B can
      differ from B to A.
    - More than 10 inside (Germany): the top 10 by hackers and a grey note
      "10 of 52 places inside Germany"; no "show all".
    - A short caption: counts are only the people on each page, distances
      are straight lines to each marker, people may live anywhere in the
      place they chose. "Part of" stays below.
    - Outlines live in their own OUTLINE items, never in the map's markers.
      A new page fetches its outline at sign-up (one Nominatim request); a
      failed fetch leaves it on its pin, and `scripts/places/outlines.ts`
      fills the gaps (batches of 50, one request a second, journaled).
    - Not done, by choice: a reach control, a list of what is on screen,
      edge-to-edge distances, widening the reach automatically, "show all".
    - Later, not now: measuring from the visitor's own location.
12. **Converting old IDs never moves anyone.** A user is only upgraded to the
    new OSM ID of the same place they picked: same name, same spot.
    - All 70 users on the 54 old-ID pages were checked against OSM on the
      local copy (2026-11-16). 45 of the 46 pages with users keep the exact
      same name; the one change is postcode SK13 1EF → Padfield, the village
      it is in.
    - Kerobokan, Bali (1 user) stays on the "Kerobokan" page (R17841136),
      even though the old pin sits 1.5 km away in neighbouring Kerobokan Kaja
      (R17841137). The user picked "Kerobokan"; it is not switched.

## Consequences

- The same-tier check in `app/_lib/resolvePlace.ts` (wikidata rule) is what
  kept Shanghai, Mexico City and Singapore split. It stays (decision 9). Those
  three are fixed once by a one-off script, not by changing the rule.
- Any code path that changes a page's count must handle a page that went
  empty (decision 6) or no longer exists.
