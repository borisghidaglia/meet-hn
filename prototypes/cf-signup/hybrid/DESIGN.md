# The hybrid: sign-ups on Vercel, pages on R2 (LOCAL prototype)

Nothing here is deployed. Every piece runs on this Mac: `next start` stands in
for the Vercel Function, DynamoDB Local for the table, and a local `wrangler`
Worker (`src/edge.ts`) for R2 behind Cloudflare's rules. "[checked]" means
read in docs or code or measured here; "[unconfirmed]" means it must be
checked on Cloudflare or Vercel before it is relied on.

## The parts

| Part | Where | What it does |
|---|---|---|
| Static site | R2 bucket on a custom domain, behind Cloudflare's cache and rules | Every page (a city page is 3 files), each city's data file, the map's two files, the build's JS and CSS. No Worker in the read path. |
| API | Vercel Function: the live app built with `hybrid/app` added (`hybrid/build.sh`) | `POST /api/sign-up`, `/api/delete`, `/api/lookup` (the form's checks), `/api/alerts` (the alert window's end), `/api/admin` (a city rebuilt on demand). Nothing else: `proxy.ts` answers 404 to every other path. No cron. |
| Writer | Cloudflare Worker (`src/edge.ts`, `wrangler.writer.toml`) | R2 with conditional writes for the function (`/__s3`), the alert window's alarm (a Durable Object), the admin's alert email (`send_email`). For the deploy only: the bucket's listing (`/__list`) and several files in one request (`/__batch`). |
| Table | DynamoDB, the same table and schema as today, plus one index | New item kinds: `MARK` (a note: work a change still owes), `LIMIT` (per profile), `ALERT` (alerts waiting, and the window's state). New index `entityType-markedAt-index` (keys only, sparse: notes only). |

The browser loads pages from R2 only. The form posts to the API as a
`text/plain` body, a "simple" CORS request, so there is no preflight and one
invocation per call [checked]. On success the browser goes to the landing page,
which is already on R2.

## Patch in place

Each city has a **data file** on R2, `members/<cityId>.json`: its members
ready for the page (socials and interests parsed once), in the live page's
order (last change last). A change patches the file and re-renders the city's
page from it, with no table read that grows with the city
(`app/_hybrid/pages.ts`, `publish.ts`).

**One sign-up, move, edit or leave** (`api/sign-up/route.ts`, `api/delete/route.ts`):

1. The same checks as the live `addUser` / `deleteUser`, with the same messages.
2. A resubmit that changes nothing writes nothing (its city is published if it still owes something).
3. The profile's limit (`limits.ts`): 10 s between changes, 10 a day; leaves count too.
4. The plan's own writes, as today (redirect rows, a new page, suspects).
5. **One all-or-nothing write:** the user row, both counts (never below 0: a leave from a city already at 0 is let through, logged and alerted, and the city's next publish sets the count from its rows), the limit, and a **note** for each thing the change owes: each changed city with the person (`page#<city>#<user>`, one per city and person), the neighbours whose map zoom changes (`page#<city>#@<changed city>`, at most 60; also on a leave that empties a city), each redirect, the Telegram message, the suspects alert.
6. **Its own cities published** (target and origin, before the reply), then, after the reply, the neighbours and the one-off notes.
7. The reply: where to land, or "You're signed up, but your page couldn't be updated right now…" if the landing city couldn't be published (its note waits for the sweep; the admin is alerted). After a second pending, the form says "Almost there, updating your city page…" (`components/SlowNote.tsx`).

**A publish** (`publishCity`), up to 8 tries with jittered backoff:

1. The city row (strong read), then the ETags of the page's 3 files, then the data file, then the city's notes (strong query), then each noted person's row (strong read). The request's own change is taken as saved, without a read, on its first try if under 8 s have passed (the profile limit allows no newer change for 10 s).
2. Each noted person set from their row as it is now: listed if their row is on this city, absent otherwise. Setting, never adding: a repeat is harmless.
3. **Integrity:** the members listed must equal the city's count. If not, the city, notes and file are read again; if anything moved, start again; if not, alert `mismatch` and rebuild. A missing file, or one older than 30 days, is rebuilt too. A rebuild reads the city index, then reads strongly every row the index and the file disagree on. If the rows then differ from the count, the count is set to the rows (on condition it is still the value read) and `countFixed` is alerted.
4. The data file, written on condition it is still the version read (`If-Match`; `If-None-Match: *` when new).
5. The page's 3 files (`.html`, `.rsc`, `.segments/_tree.segment.rsc`), each `If-Match` the ETag read in step 1. A city left empty gets a redirect to the map: that HTML first (the lock), then the other two deleted, then the HTML re-read; if it changed meanwhile, start again. The map zoom comes from the map files, not the table.
6. The counts file patched (if a person changed or the count was fixed): read, then the city rows (strong), then `If-Match`, up to 10 tries.
7. Check the data file is still the version this publish wrote or read; if not, start again (a newer publish may have written the page files in between with content equal to what was read, so an `If-Match` passed: R2's ETag is the content's MD5, and each data file write carries a new `rev` so its versions never repeat).
8. Purge the page URL, then delete the notes applied (each on its `markedAt`, so a newer note is kept). A zoom note is applied only once the city whose change it follows has no person left to publish (its counts are on the map); until then it is kept, and the sweep publishes cities with people before zoom-only ones.

Any refused write (412, or R2's 429 on a second write within a second) starts the publish again from fresh reads, so the last write is always from the newest data.

**The sweep** (`sweep.ts`): after any sign-up or leave replies (at most every 30 s per instance), one query on the notes index for notes older than 120 s (twice the function's 60 s maximum). Normally none (about half a read unit). Each found note (at most 25) is claimed for 70 s by a conditional write, which also confirms, strongly, that it is still there. Cities with people are published first, then zoom-only ones; each recovery is alerted (`recovered`). A note claimed more than 5 times is set aside (`stuck` alert). On a quiet site a note waits for the next change.

## Alerts (`alerts.ts`, `alertText.ts`)

Every problem is saved as an `ALERT` event and the admin is emailed, batched: the first problem at once; any that follow within 15 minutes of an email wait, and go out together in one summary when the window ends. One `ALERT #state` item holds when the last email went out; whoever claims the window (a conditional write) sends. The window's end is a one-off alarm in the writer's Durable Object, which calls `/api/alerts`. The summary groups problems by city (the first 20 in full), lists what fixed itself, and says how many notes still wait. The email goes through the writer (`send_email`, to the verified address in its `ALERT_TO` secret); Telegram if that fails.

Kinds: `failed` (a publish gave up in its request), `recovered`, `mismatch`, `countFixed`, `floor`, `stuck`.

## Bill protections (Fable's list, 2026-11-24)

| Protection | State |
|---|---|
| Stay on Vercel Hobby (going over pauses a feature, no bill) | Config. Nothing to build. |
| Vercel's one free rate-limit rule, on `/api/*` | Config, to set in the Vercel firewall: per IP, for example 20 requests a minute. |
| Vercel serves nothing but `/api` | Built: `hybrid/proxy.ts` returns a no-index 404 for every other path. |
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
- `x-nextjs-postponed: 2` on segment answers, **except a city page's `_tree`**: that answer is complete, so the router asks for no other segment (a city page has only 3 files);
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

## Deploy (`hybrid/deploy.ts`)

Steps, each runnable alone (`deploy.ts assets,map,data,pages,purge`):

1. **assets:** the build's JS, CSS and public files (old ones kept, for open tabs and cached pages), the fixed pages (map, feedback, delete, not found), and this build's city-page template `_hybrid/template-<build>.json`, which the function renders with.
2. **map:** `base.json`, then `counts.json` from strongly consistent reads (pages missing from the base in `added`), on condition it is still the version read. Instances re-check `base.json` at most once a minute.
3. **data:** a data file for each city with members that has none (the first deploy: all), from the city index, `If-None-Match: *`.
4. **pages:** every city page rendered from its data file with this build's template (its zoom from the counts read after the page's versions), each file `If-Match` the version read before the data, then the data file checked unchanged; otherwise that city is redone from the newer data. A city with members but no data file stops the deploy (never a stub over a real page).
5. **purge:** the site's whole host purged from the CDN, which keeps pages a year and otherwise purges them one at a time on change (found on the test site: without it, a redeploy's pages wait for their next sign-up).

**What a run asks of the writer** (`hybrid/deploySteps.ts`; every request is one Worker request, and the free plan's 100,000 a day are shared by all the account's Workers). Measured on the test site (1,008 cities, 906 with members; the deploy's last log line counts them by step), with the bucket's files the same afterwards:

| Run | Before | Now |
|---|---|---|
| All steps after a new build (every page differs) | 9,965 | 736 |
| All steps with `REFRESH=1`, nothing changed | 10,871 | 566 |

- **Listings, not a HEAD per file.** `/__list` gives a page of keys with their ETag, size, content type and cache control (100 a page: a page costs 2 ms of the invocation's 10 ms of CPU on the free plan [measured]). The deploy lists one prefix per top folder and keeps only the keys it asked for, so its memory follows the site's files, not the bucket's.
- **A file already as this run would write it is not written:** same bytes (R2's ETag is the MD5 of a file put in one piece [checked: all 6,581 files of the test bucket]), same content type, same cache control. Its upload date then stays the older one; nothing reads it (browsers revalidate on the ETag).
- **Several files to a request.** `/__batch` carries up to 6 data files or page files (a file costs about 0.3 ms of CPU on the writer whatever its size; a batch of 6 measured 2 ms at the median and 7 at most, of the invocation's 10). Each file is still its own R2 call with its own condition and its own answer: a batch is not one step. A batch that fails is sent again file by file.
- **The pages' order of reads is the same:** every page's versions (one listing) before any data file and before the counts; each write on the version listed. After the writes, one listing checks that each data file is still the version rendered from.
- **The map's counts are read twice a run, not once per page:** after the page versions, and again after the writes. If they changed in between, every page whose zoom the new counts change is redone. A zoom publish in between changes the page's ETag, so the write is refused, as before.
- **A city whose write was refused, or whose data or zoom moved, is redone alone** exactly as every city was done before (its three HEADs, its data file, the counts, three writes, the data file's HEAD), up to 6 tries in all, then the deploy fails with "not settled".
- **`REFRESH=1` still writes every data file,** also one whose members are the same: `builtAt` is when the file was last checked against the table, and a publish rebuilds a file older than 30 days. Skipping would bring those rebuilds (a city-index query each) forward. `rev` is read by nothing: it only makes each version's ETag new. `map/base.json` and `map/counts.json` are written every run as before (three requests).
- **The writer first.** `/__list` and `/__batch` are additions: an older deploy and the function (`/__s3` only) work unchanged on the new writer. This deploy on an older writer stops at its first listing ("the writer has no /__list").

The function is deployed between steps 1 and 4. A sign-up during a deploy is never overwritten: its publish and the deploy both write on condition. An old warm instance may still render with the previous template for a while; its scripts are kept, so the page still works.

Locally: 907 data files in 3 s, 1008 pages (907 rendered, 101 stubs) in 10 s.

**Production** (`TARGET=prod`; the steps in `hybrid/GO-LIVE.md`): the build
records its target and API (`.hybrid-app/HYBRID_TARGET`) and `deploy.ts` deploys
it only to that target. `REFRESH=1` rebuilds every data file, not only missing
ones (the go-live, so files written before it can't be stale): where the city
index and the current file disagree, the user's row, read strongly, decides, as
in a publish. `DATA_CONCURRENCY` (prod 2) keeps the live table's read cap
mostly for the live app. The zone's rules are `hybrid/cf-rules.sh`; the writer
is `wrangler.writer.prod.toml`; the API is the Vercel project meet-hn-api
(api.meet.hn, its firewall denying the browser APIs without Cloudflare's edge
header). The feedback form posts to `/api/feedback` with a Cloudflare Turnstile
token (`hybrid/components/Turnstile.tsx`, in place of live's BotID, whose
challenge needs the page on Vercel); the route checks it with siteverify
(success, hostname, action `feedback`) and refuses a missing or bad one with 403.
The honeypot, the rate limit and the edge header remain. Cloudflare's rate-limit
429 carries CORS (the API host's response-header rule), so the three forms
read it and say "Too many tries, please wait a few seconds and try again."

## Tests

- `hybrid/test/*.test.ts` (vitest, from the repo root): the data file's rules, the alert text, and the deploy's data and pages steps on a fake store with R2's conditional writes (a publish landing at each point of a deploy is never overwritten; the counts read twice). 48 tests.
- `scripts/check-ui.ts` (`WORKER=… SERVER=.hybrid-app/.next/server/app`): every rendered page against Next's own prerender. 901 of 907 identical; the other 6 differ only in where Next puts `<meta name="next-size-adjust">`, which Next itself varies between its prerenders.
- `hybrid/scenarios-e2e.mjs` (local stack): join, the limit and an edit, a move into an empty city and a leave out of it (stub again), the zoom neighbour, 5 joins to one city at once, a missing data file, count drift, the floor, a crash left to the sweep, alert batching through the Durable Object alarm, the admin rebuild, no notes left. 14 scenarios, with a leave that moves a neighbour's zoom back (byte for byte) and a zoom note waiting for its source city.
- `hybrid/ui-e2e.mjs`: "Almost there" after a second, the fallback message, a leave from `/delete`.
- `hybrid/notes-index.sh CityUserTable-hybrid-test`: the backup and the notes index, rehearsed on the test copy (2026-12-04): backup AVAILABLE in under a minute, index ACTIVE in 8.5 min, capped at 15 reads / 100 writes like the table.
- An independent review of the first version found 7 minor races and 3 alert issues; all fixed, with the two scenarios above.
- By hand: R2 down during a sign-up: the fallback in 51 ms, the note kept, `failed` alerted; R2 back, the sweep published the city and alerted `recovered`.

## Measured locally (2026-11-24, the earlier redo design; desktop, no real network)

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

## Fable's review of the result (2026-11-24, the earlier redo design)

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

- **[unconfirmed] Cloudflare:** whether a rewrite can put a request header's value into the path (the segment rule); the cache key after a rewrite and the purge reaching it; R2's S3 API honouring `If-Match` / `If-None-Match` on PUT (the function uses the writer Worker's binding meanwhile, which does); how R2 maps percent-encoded names to keys.
- **Old links** (`/city/<id>`, wrong names, merged ids): a Bulk Redirect each, or a redirect file.
- **`map/counts.json` is one hot key:** R2 takes one write a second per key; many cities changing at once retry it (up to 10 times, ~22 s). Fine at today's rate; a burst of hundreds of sign-ups a second would need it split.
- **Data files are public on R2** unless a rule blocks `/members/*`: the same data as the pages.
- **The Next build still prerenders every city page** (as live); the deploy re-renders them from the data files.
- **Local only:** DynamoDB Local has no capacity limits or index lag, and the numbers have no real network.
