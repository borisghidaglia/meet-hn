# Brief: map markers in every page without a site-wide re-render (2026-11-12)

Boris rejects loading the markers with a client-side fetch of `/cities.json`.
He wants the markers in the page's own response, with no extra browser
request, while a sign-up still doesn't force every page to re-render. This
brief compares the options. Sources: the docs bundled with Next 16.4.6
(`node_modules/next/dist/docs`, as AGENTS.md says), the installed source, and
vercel.com/docs. The earlier brief, `docs/perf/cold-cache-brief-2026-11-12.md`,
has the full context.

## Where things stand (production since today, dd61f42)

- **Map code:** `app/layout.tsx` renders `components/MapComponent.tsx`. It calls
  `getCities()` (`unstable_cache`, tag `cities`) and passes 914
  `{id,name,hackers,lat,lon}` to a client-only Leaflet map (`ssr:false`).
  Markers can only be drawn once Leaflet's JS has loaded. So "in the HTML"
  means no extra round trip after hydration; it doesn't mean they show
  before JS. A static map preview paints the tiles before JS.
- **What the list costs.** It is about 88 KB raw (24 KB compressed) of each
  HTML page. Measured on the local build:
  - The list is stored about 4 times per page: the HTML, `.rsc`,
    `.segments/_full.segment.rsc` and `_index.segment.rsc` (root-layout
    segment, 81 KB).
  - Bern: 286 KB stored per page, about 250 KB of it the list.
  - All 921 pages: 202 MB of HTML+RSC (segments not counted), about 25,000
    ISR write units of 8 KB per full wave of regenerations.
- **On a sign-up:** `revalidateTag("cities","max")`, plus `updateTag` on the
  user's own page.
  - Every page is marked stale. Each one is served from cache once more and
    regenerated in the background on its next visit.
  - Measured: the first visit is a median 222 ms STALE, then HIT.
  - The new user's page is fresh at once.
- **Sign-up rate:** 3 in the last 30 days, 20 in 90; an HN launch day could
  bring hundreds.
- **Plan:** Vercel Hobby. Functions and ISR storage are in iad1.
  - Included per month: 1M function invocations, 4 CPU-h Active CPU, 10 GB
    Fast Origin Transfer, 1M CDN requests.
  - Runtime Cache: 1M read / 200K write units (8 KB). When exceeded, "runtime
    cache is paused for the rest of the period".
  - Hobby's included ISR reads/writes: not stated in the docs.
  - Over a limit, Hobby features generally stop until the 30-day period ends.
  - Revalidation API: 50 calls/s per team.

## Verified facts that decide it

1. **A cached component's tags reach every page.**
   - Source: `next/dist/server/use-cache/use-cache-wrapper.js:601-666`.
     `propagateCacheLifeAndTagsToRevalidateStore` copies an inner `"use cache"`
     entry's tags (and its minimum revalidate/expire) into the outer
     `prerender` store. `"use cache: remote"` takes the same path (`:1386-1406`).
   - The tags end up as `x-next-cache-tags` on each page entry
     (`app-render.js:1967`, `app-page-runtime.js:670`).
   - So `"use cache"` + `cacheTag("cities")` in the layout behaves exactly like
     today: invalidating `cities` touches every page.
2. **Page HTML is stored per route.** "Both artifacts are stored together in
   the same cache entry" (`docs/01-app/02-guides/how-revalidation-works.md:29`).
   Nothing in the Next or Vercel docs composes cached HTML from a shared
   fragment. Vercel has no ESI.
3. **A regeneration reuses the other cache entries**, within a deployment
   (`use-cache.md:35`, `cache-handlers/default.js:83`). But: "in a serverless
   environment, a cached function shared by two pages executes on each static
   shell revalidation" (`use-cache.md:254`).
4. **Short cacheLife makes a hole.** A `cacheLife` with `expire` under 5 min
   (or `revalidate: 0`) is "excluded from prerenders, becoming a dynamic hole
   resolved at request time" (`cacheLife.md:266`).
5. **PPR holes on Vercel.**
   - The hole is delivered in the same response: "client receives one HTTP
     response: [shell bytes][resumed bytes]"
     (`implementing-ppr-in-an-adapter.md:60`).
   - "PPR uses ISR for the static shell … and Vercel Functions to render the
     dynamic parts"; "most PPR requests incur a function invocation"
     (vercel.com/docs/partial-prerendering).
   - The hole streams in; it is not in the prerendered file
     (`08-caching.md:136`).
6. **Stale-while-revalidate is visit-driven.** "Pages using the tag revalidate
   as they are visited rather than all at once" (`revalidateTag.md:30`). So
   the regenerations per sign-up are at most the pages visited before the next
   sign-up. Under a burst of sign-ups, the total is bounded by page views, not
   by sign-ups × pages.
   - An unchanged regeneration costs no ISR write (Vercel ISR pricing).
   - Each regeneration is a function invocation.
7. **Enabling Cache Components** requires removing `export const dynamic =
   "error"` (`migrating-to-cache-components.md:242`).

## Options (markers in the page's response, no browser fetch)

| | markers in response | page re-renders per sign-up | staleness elsewhere | Hobby cost | complexity |
|---|---|---|---|---|---|
| **A. As shipped** (SWR on `cities`) | yes, in the HTML | each page visited afterwards, once, in the background | one visit per page | ≤ 915 invocations and up to ~25k+ write units per wave; at 3 sign-ups/month, tiny | none (live) |
| **B. Cache Components, `"use cache"` + `cacheTag`** on the map | yes | same as A (fact 1) | same as A | same, plus a migration | high, for no gain |
| **C. `"use cache"`, no tag, time-based `cacheLife`** (e.g. `days`) | yes | every visited page once per period, sign-ups or not | up to the period | worse than A at today's rate | medium (migration) |
| **D. PPR, map as a request-time hole** (data from `"use cache: remote"`) | streamed in the same response, after the shell | none | none | one invocation per page view. At ~11 Runtime Cache read units (88 KB) per view, the 1M read units last about 90k views/month, then the cache pauses. Fast Origin Transfer 10 GB ≈ 110k views. Cold start (2.6 s measured) and iad1 latency go back on the path. | high (migration, Suspense) |
| **E. Decouple counts: debounced refresh** | yes | at most one wave per day with changes | other pages' map counts and new markers ≤ 1 day | ≤ A | low |
| **F. Shrink the list** (arrays not objects, rounded coordinates, short ids) | yes | same as A or E | same | each wave and each page ~½ | low |

**E in detail.**
- Sign-up/delete keep `updateTag` on the user's own page, and mark only that
  page's Nearby neighbours stale.
- They no longer mark `cities` stale. A once-a-day job does that, only if
  anything changed (a Vercel cron or the revalidate script; Hobby cron
  frequency to check).
- The map overrides the current page's own marker with the page's fresh count,
  so the city you are looking at is always right.

**F in detail.** Combined with A or E, it halves every page and every write.

For reference, the rejected option, a client fetch of `/cities.json`: zero
re-renders, but an extra request; it could be preloaded in `<head>` so it
loads in parallel with the JS.

## Questions for Fable

1. Which option or combination would you choose under these constraints, and
   why?
   - Static pages served from the CDN, low Hobby cost.
   - Markers in the page's response.
   - The new user's page correct at once; other pages may lag briefly but
     must converge.
   - One maintainer.
2. Is there a mechanism I missed that keeps the list in the page's response
   without per-page regeneration or a per-view function?
3. Are any of the facts above wrong, given the files cited?
4. For the chosen option: risks, order of steps, and what to measure on a
   preview.
