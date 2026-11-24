# The hybrid: sign-ups on Vercel, pages on R2 (LOCAL prototype)

Nothing here is deployed. Every piece runs on this Mac: `next start` stands in
for the Vercel Function, DynamoDB Local for the table, and a local `wrangler`
Worker (`src/edge.ts`) for R2 behind Cloudflare's rules. "[checked]" means
read in docs or code or measured here; "[unconfirmed]" means it must be
checked on Cloudflare or Vercel before it is relied on.

## The parts

| Part | Where | What it does |
|---|---|---|
| Static site | R2 bucket on a custom domain, behind Cloudflare's cache and rules | Every page, the map's two files and the build's JS and CSS. No Worker in the read path. |
| Sign-up API | Vercel Function: the live app built with `hybrid/app` added (`hybrid/build.sh`) | `POST /api/sign-up`, `POST /api/lookup` (the form's checks), `GET /api/redo` (daily cron) |
| Table | DynamoDB, the same table and schema as today | Users and pages as today, plus two item kinds: `MARK` (work a sign-up still owes) and `LIMIT` (per-profile limits) |

The browser loads pages from R2 only. The form posts to the API as a
`text/plain` body, a "simple" CORS request, so there is no preflight and one
invocation per call [checked]. On success the browser goes to the landing page,
which is already on R2.

## One sign-up (`hybrid/app/api/sign-up/route.ts`)

1. The same checks as the live `addUser`: the HN profile and its meet.hn link, the plan and the link check.
2. Nothing to do if nothing changed (same page, same profile text): no write, no render.
3. The profile's limits (`limits.ts`).
4. The plan's own writes, as today (redirect rows, a new page, suspects).
5. **One transaction:** the user row, both pages' counts, the limit item, and one `MARK` per thing the sign-up owes:
   - each changed page, with the member that must or must not be on it;
   - the counts file;
   - neighbour pages whose map zoom changes when a place gains its first member or loses its last;
   - each Bulk Redirect;
   - the Telegram message;
   - a suspects alert.
6. **Each mark redone, then deleted** (`redo.ts`; `redoMarks` runs them in parallel). For a page:
   1. read the ETags of its six R2 files;
   2. render it on this function: a self-fetch with Next's on-demand revalidation header (see "Next notes");
   3. check that the member is on it (or gone) in the HTML, the navigation data and the page segment, and retry otherwise;
   4. write each file with `If-Match` (or `If-None-Match: *` for a new file), and start again on a 412 or a 429 (R2 takes one write a second per key);
   5. purge the page's URL (its HTML), then delete the mark.

   A page left with no members gets a small redirect to the map. That HTML is
   written first, on its ETag (it is the lock); the other five files are then
   deleted without a condition, since R2 documents no conditional delete.

   The counts file: read it with its ETag, read the pages' rows, patch them in, write it with `If-Match`. On a 412, wait 200–1000 ms at random and retry (up to 10 times).
7. The reply says where to land.

Only the first 8 neighbour pages (at most 30 are marked) are redone inside
the sign-up; the rest wait for the stale pass, since only their zoom is behind.

A mark left open (a crash, a failed purge, a 412 storm) is taken:
- by the next API call once it is a minute old (at most 3 per call, once a minute per instance);
- by the same profile's next submit at once, even when nothing changed, so a retry lands on a page that holds the sign-up;
- by the daily cron after 5 minutes.

Marks are taken oldest first. A claim lasts 60 s, so two calls never redo the
same mark at once. Each claim counts an attempt. After 5 failed attempts a
mark is set aside, with one Telegram alert, so it can't hold up the rest; the
cron reports how many are set aside. Each step is idempotent: a page is
rendered from the table as it is now, and the counts are set, never added to.

## Bill protections (Fable's list, 2026-11-24)

| Protection | State |
|---|---|
| Stay on Vercel Hobby (going over pauses a feature, no bill) | Config. Nothing to build. |
| Vercel's one free rate-limit rule, on `/api/*` (sign-up, lookups, cron) | Config, to set in the Vercel firewall: per IP, for example 20 requests a minute. |
| Vercel serves nothing but `/api` | Built: `hybrid/proxy.ts` returns a no-index 404 unless the render secret header is present. |
| HN check before any write | Built (as live). |
| Skip unchanged resubmits | Built. Measured at 43 ms with no write. |
| 10 s between real changes, at most 10 a day per profile | Built: `limits.ts`. The limit item is written in the same transaction, conditioned on the value read, so two parallel submits can't both pass. |
| Body cap | Built: 4 KB (`http.ts`). |
| DynamoDB capacity | **Boris, 2026-11-24: stays on-demand.** No change on AWS. A worst case under $200 a month is accepted. At the caps the repo lists for the table (100 writes and 15 reads a second, `db.md`; not checked on the live table), a full month at the caps is about $165 [judgement: $0.625 per million writes and $0.125 per million reads, checked]. |
| Cloudflare: cache everything, including 404s | Config (see the rules below). |
| Cloudflare: one firewall rule blocking URLs not shaped like the site's | Config: allow `/`, `/feedback`, `/delete`, `/city/*`, `/_next/static/*`, `/map/*.json` and the public files; block the rest. |
| Cloudflare's free rate-limit rule, per IP | Config: 1 rule, 10 s window [checked: the Free plan's limits]. |
| Nominatim at 1 request a second, for the whole site | Built: `osm.ts`. Before each server-side call, the function takes a turn: one conditional write on one table item, spaced 1.1 s. It waits up to 5 s, then answers "try again" (429 on the sign-up, 503 on the form's check). Results stay cached 24 h, as live. The picker's search runs in each visitor's browser, on their own IP. |
| Alerts on AWS and Cloudflare, and a written off-switch | Config. Off-switch: detach the R2 custom domain (site), or pause the Vercel project (sign-ups). |

Two costs have no hard cap:
- DynamoDB on-demand, bounded only by the table's caps (above);
- R2 reads that miss the cache: $0.36 per million after 10 million free a month [checked: R2 pricing].

## Cloudflare rules (to configure; the local Worker does what they would)

`src/edge.ts` `keyFor` is the reference for what these rules must do.

**URL rewrites** (Transform Rules; the Free plan allows 10 and no regex [checked]):

| Request | R2 key |
|---|---|
| `/city/<id>/<Name>`, `/feedback`, `/delete`, no `rsc` header | `<path>.html` |
| same paths, `rsc: 1`, no `next-router-segment-prefetch` | `<path>.rsc` |
| same paths, `rsc: 1`, with `next-router-segment-prefetch: <seg>` | `<path>.segments<seg>.segment.rsc` |
| `/`, the same three cases | `index.html`, `index.rsc`, `index.segments<seg>.segment.rsc` |

That makes 6 rules with filters that exclude each other.

**Response headers** (3 rules):
- `vary` on pages;
- `x-nextjs-postponed: 2` on segment answers;
- `x-nextjs-stale-time: 300` on navigation answers.

Next's router reads the last two [checked in `segment-cache/cache.js`].

**Cache:**
- Cache Everything on the hostname [checked: needed for HTML and JSON].
- The cache key ignores the query string (`?me=`, `?at=`, made-up ones), so a query can't force an R2 read.
- A long edge TTL on HTML and the map files, since every change is purged.
- A one-minute edge TTL on navigation and segment answers (requests with `rsc: 1`). They are not purged, so other visitors' in-app navigation can lag a sign-up by up to a minute. The signed-up user lands with a full page load, which is purged.
- The browser TTL from the object (`max-age=0, must-revalidate` on pages and map files; a year, immutable, on `/_next/static`).
- 404s cached, with a Custom Error page serving `_not-found.html`.
- Smart Tiered Cache.

**Purge:** by URL, the page and `map/counts.json`. Single-URL purges allow 800 a second; prefix purges are limited to 5 a minute on Free [Fable, checked in Cloudflare's purge limits].

## Next notes (16.4.6, checked in its code)

- `revalidateTag` in a Route Handler is applied only after the response. A
  self-fetch in the same request would get the old page. The self-fetch
  therefore sends `x-prerender-revalidate: <previewModeId>`: that renders the
  page fresh, skips `unstable_cache` and stores the result (`x-nextjs-cache:
  REVALIDATED`). The navigation and segment fetches that follow are served from
  that new entry [checked: they list the new member].
- A navigation request without the right `?_rsc=` gets a 307 to it. The hash
  depends only on the router headers, so the self-fetch learns it once per
  variant.
- A page has six files: `.html`, `.rsc` and four segments (`deploy.ts`
  asserts the build's list matches `redo.ts`).

## Deploy (`hybrid/deploy.ts`, local)

1. Upload the build's JS, CSS and public files, keeping the old ones (open tabs and cached pages still use them).
2. Upload every page as the build prerendered it, so every page points at the new scripts.
3. Write the map files from the table.

**Not built:** a sign-up during a deploy can be overwritten by the build's
older copy. The fix is to redo every page changed since the build started.

On Vercel, the render secret and `PRERENDER_BYPASS` (the previewModeId) must be
set as environment variables. This is untested on Vercel.

## Measured locally (2026-11-24, desktop, no real network)

All on the final build unless marked "earlier".

- **Join through the form, click to own row on the landing page:**
  - 317 ms with no added latency;
  - 836 ms with 100 ms added per request.

  The server took 110–132 ms: the page 98–117 ms, the counts 18–40 ms. One document load, no page errors.
- **API only (earlier builds):**
  - join 344 ms;
  - move 216 ms;
  - a join that changed a neighbour's zoom 504 ms (three pages in parallel).
- **Five simultaneous sign-ups to one page:** all succeeded in 0.5–0.8 s, with ETag conflicts retried. The page lists all five, and the count rose by exactly 5 (19 → 24).
- **A move that emptied a page:**
  - 221 ms;
  - the redirect to the map was written, and its navigation file answers 404;
  - the neighbour whose zoom changed was redone.
- **A new place, through Nominatim (mock):** 155 ms. The page was created and lists the user, and the place is in the counts file's `added`.
- **Nominatim limit:** 7 simultaneous new-place checks made 5 Nominatim calls in 4.7 s, never closer than 1,053 ms apart. The other 2 answered "busy" after 5 s.
- **Marks left open:**
  - earlier, a fault in my local R2 stand-in left 4 marks, and later API calls redid all 4;
  - a resubmit with an open mark redid it (288 ms), and the next resubmit did nothing (6 ms).
- **The cron:** answers 401 without its secret, and 72 ms with it.

## Fable's review of the result (2026-11-24)

Fixed:
- R2's 429 is retried;
- deletes are unconditional, with the emptied page's HTML as the lock;
- purges go by URL;
- marks carry an attempt count, are taken oldest first, and are set aside with an alert after 5 attempts;
- the counts' retries fit the time budget (`maxDuration` 60);
- a resubmit finishes its profile's open marks;
- neighbours are capped at 30, with 8 redone inline;
- the client survives a non-JSON 429;
- the cache key ignores query strings.

Not fixed:
- **A render stamp.** Zoom-only page marks have no freshness check. On Vercel, the five follow-up fetches might be answered from an older stored render. A stamp in all six bodies would cover every mark kind.
- **One mark item per sign-up** (a list) instead of one per file. That means fewer writes.
- **Redirects as files.** Old ids could get the same small redirect page as emptied pages. That removes Bulk Redirects, but it is a meta-refresh, not a 301.

## Open risks

- **[unconfirmed] Cloudflare:**
  - whether a rewrite can put a request header's value into the path (the segment rule needs it; otherwise 4 fixed rules per page kind, which goes over the Free plan's 10);
  - whether the cache key uses the rewritten URL, and whether a purge of the page URL reaches it;
  - R2's S3 API honouring `If-Match` on PUT (documented, per Fable);
  - Bulk Redirects limits and duplicate items;
  - how R2 maps percent-encoded names to keys.
- **Old links** (`/city/<id>`, wrong names, merged ids): today Next redirects them. On R2 they are 404s unless each gets a Bulk Redirect or a redirect file.
- **[unconfirmed] on Vercel:** the on-demand render key (it changes with every build, and the manifest file may not be bundled into the function) and the render secret. Tested only with `next start`. This is the first thing to test on a preview, and the whole render path depends on it.
- **The table's read cap:**
  - each render bypasses `unstable_cache` and reads the whole city list, about 45–60 read units [judgement: ~367 KB];
  - the live table is capped at 15 reads a second (`db.md`, and the memory note), so a render can be throttled and leave its mark for later;
  - raising that cap is an AWS change for Boris, and costs cents. The other fix is a render that doesn't read every place (store the zoom on the page row).
- **Not built:**
  - delete (Fable: it belongs in scope);
  - the deploy race;
  - serving the form's lookups from R2.
- **A failed inline redo** leaves the landing page stale until the profile's next submit, the next API call or the cron.
- **Local only:** DynamoDB Local has no capacity limits or index lag, `next start` has no Vercel cache, and the numbers have no real network.
