# 0002 — Users choose where they land; correction over classification

> **Note (2026-12-18):** the scripts and files named below that are no
> longer in the repo were removed once the migration was done. They are in
> git history at `27e800f`.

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
3. **Self-correction on place pages** (revised 2026-11-17, move panel
   2026-11-18). Every place page offers the same small "Live here? Join"
   pill, beside its flag. No "Move here", and no place name in it, so a
   long name never breaks it; it never pushes the list of hackers down.
   What it does depends on the username saved in the sign-up form
   (localStorage):
   - none, or one not listed anywhere: it opens sign-up with this place
     pre-filled, as before;
   - listed on another page: it opens the move panel right on the page, a
     popover on desktop and a bottom sheet on phones (shadcn's, on Base UI: Popover and Drawer;
     not a modal, not a tooltip). It says "You're listed in X", shows their text with this
     place's link and their socials and interests kept, in the form's exact
     multi-line format (one builder for both, components/aboutText.ts), with
     one copy button, "Open my HN profile", three short steps (copy, paste
     over the old meet.hn text in the HN "about", press "Confirm") and
     "Confirm". Confirm runs the same server check as the form; on a
     mismatch it shows the form's readable message (
     "Your HN profile links to X (id), but you picked Y (id)"), with no
     automatic retry. The panel is open while the URL has ?move=1 (set with
     the History API, read with Next's useSearchParams), so a trip to HN or a
     reload on a phone does not lose it. On desktop a click elsewhere keeps
     it open; its close button or Escape closes it. The phone sheet (Base
     UI's Drawer) has no close button: swipe it down or tap outside it;
   - listed on this page: hidden (the form edits socials and interests).
   The move panel is the only way to move from a page: the form's earlier
   "You're listed in X" notice, opened with /?place=<id>&from=<id>, is gone,
   and the form ignores a `from` parameter.
   Success, from the panel or the form, lands on the place's page with fresh
   data and `?me=<username>`: the page scrolls to their row, highlights it
   for two seconds, then drops the parameter. Once the page confirms that
   the username saved in this browser is listed there, it saves the form as
   that place with their socials and interests as listed, so the form never
   shows the old place's link (pasting it back would move them back). An
   open form (another tab) takes up what is saved instead of writing its own
   older state over it.
   The form's button says "Join" ("Save" for a user already listed on the
   picked place). Nothing implies the move is done before the HN profile
   links the new place and the user confirms. Places not on meet.hn yet
   still go through search and the full form. Boris's HN posts are when
   people return to fix it.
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
11. **A place page is its pin and its hackers, nothing else** (2026-11-17).
    Every place is a point. A page lists no other places: no nearby list,
    no list of places inside it, no "Part of". People use the map to see
    what is around.
    - Why: each list rule tried (25 km nearby, the inside list, one shared
      "Nearest" list, outline distances with a 100 km reach) broke on real
      pages: big areas like Germany, cities losing their neighbours,
      same-name clashes (Zurich canton and city), far-off islands, distances
      that differ each way. The map already answers "what is near".
    - So pages store no OSM parent chain and no outline, and sign-up makes
      no request for either. The earlier versions are in git history
      (commits 99a5875, 31400db, 1d6e899 on places-all-local).
12. **Converting old IDs never moves anyone.** A user is only upgraded to the
    new OSM ID of the same place they picked: same name, same spot.
    - All 70 users on the 54 old-ID pages were checked against OSM on the
      local copy (2026-11-16). 45 of the 46 pages with users keep the exact
      same name; the one change is postcode SK13 1EF → Padfield, the village
      it is in.
    - Kerobokan, Bali (1 user) stays on the "Kerobokan" page (R17841136),
      even though the old pin sits 1.5 km away in neighbouring Kerobokan Kaja
      (R17841137). The user picked "Kerobokan"; it is not switched.

13. **A user whose HN account is deleted is removed, on Boris's decision,
    one by one** (2026-11-17). The first is the one Mendoza user. The
    migration step `remove-users` deletes the user row (matched by a hash
    of the username, so no name is in this public repo), journals it for
    rollback, and recomputes the page's count. An emptied page follows
    decision 6.
14. **Every page is on its current OSM object.** Checked 2026-11-17 against
    the OSM API itself: all 1,011 OSM ids in use exist and are visible.
    Milan's R44915 had its tags wiped that day by a new account (vandalism,
    not a replacement), so it is not re-keyed. Re-check it before the prod
    migration.
    - Bắc Ninh (N369487046) is the same OSM object, renamed in OSM to
      "Kinh Bắc". The page follows (migration step `renames`, journaled).
      Its id is unchanged, and links with the old name redirect in one hop.
15. **Sign-up never moves or re-keys a page, and joins only provable
    same-place picks** (2026-11-17). A person lands exactly where they
    picked. A pick joins an existing page only when it is that page's OSM
    id, an old id that redirects to it, or carries that page's Wikidata item
    (the search shows such a result as the page itself).
    - Dropped: joining by an identical label (Paris city vs its district) or
      by name and area (London inside Greater London). Names and areas prove
      nothing. Same-name pages nearby are still sent to Boris as suspected
      duplicates, never joined. On the 2026-11-16 prod snapshot and the
      local copy, these rules joined no page (0 sign-up redirects, and 0
      current pages they would have joined).
    - Dropped: re-keying a page at sign-up when Nominatim no longer finds
      its object. Nominatim also drops a vandalised object (Milan), so that
      would have moved Milan's page on a vandal's edit.
    - Instead, `scripts/places/osmCheck.ts` checks every page against the
      OSM API itself, read-only and re-runnable: deleted or unknown ids,
      nameless objects, changed names, redirects not one hop. It writes
      proposed fixes only. A rename or a re-key is applied by
      `scripts/places/cleanup.ts --step=renames|rekeys`: dry run first,
      journaled, with a rollback, and only with Boris's OK. A re-key is
      proposed only for an object deleted at least 7 days ago with exactly
      one live successor carrying the same Wikidata item.

## Consequences

- The same-tier check in `app/_lib/resolvePlace.ts` (wikidata rule) is what
  kept Shanghai, Mexico City and Singapore split. It stays (decision 9). Those
  three are fixed once by a one-off script, not by changing the rule.
- Any code path that changes a page's count must handle a page that went
  empty (decision 6) or no longer exists.
