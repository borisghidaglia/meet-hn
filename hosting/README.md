# How meet.hn is hosted

meet.hn is a static site on Cloudflare R2 with a small API on Vercel. Visitors
only ever load files from R2. A sign-up, a move or a leave goes to the API,
which writes the table and then rewrites the few files that changed.

| Part | Where | What it does |
|---|---|---|
| Site | R2 bucket `meethn-site` on the custom domain meet.hn, behind the zone's rules (`cf-rules.sh`) | Every page (a city page is 3 files: `.html`, `.rsc`, `.segments/_tree.segment.rsc`), each city's data file `members/<id>.json`, the map's `map/base.json` and `map/counts.json`, the build's JS and CSS. No Worker in the read path. |
| API | Vercel project meet-hn-api, at api.meet.hn | `app/api/*`: `sign-up`, `delete`, `lookup` (the form's checks), `feedback`, `alerts` (end of an alert window), `admin` (rebuild a city on demand). `proxy.ts` answers 404 to every other path, so Vercel never renders a page. |
| Writer | Cloudflare Worker meethn-writer (`writer/edge.ts`, `writer/wrangler.writer.prod.toml`) | R2 with conditional writes for the API (`/__s3`), the alert window's alarm (a Durable Object), the alert email (`send_email`). For the deploy: bucket listings (`/__list`) and several files per request (`/__batch`). workers.dev only, behind a token. |
| Table | DynamoDB `CityUserTable-prod-2024-09-21-1-restored-2024-10-8`, us-east-1, on-demand | Item kinds by `entityType`: `USER`, `CITY`, `REDIRECT`, `SUSPECTED_DUPLICATE`, and for the API `MARK` (a note: work a change still owes), `LIMIT` (per profile), `ALERT`. Indexes: `cityId-updatedAt-index` (a city's members), `entityType-markedAt-index` (notes only). |

The forms post `text/plain` bodies, a "simple" CORS request: no preflight, one
function call per submit. On success the browser goes to the landing page,
already on R2.

## Where the code is

- `app/`, `components/`: the Next app. `next build` prerenders the fixed pages
  (map, feedback, delete, not found) and a handful of city pages that serve as
  the template (`app/(not-root)/city/[id]/[[...name]]/page.tsx`).
- `app/api/`: the API routes. `app/_hybrid/`: their server code (publish,
  notes, sweep, limits, alerts, the Nominatim turn in `osm.ts`) and the
  browser's client for them (`client.ts`).
- `app/_db/`: the table. `app/_db/Client.ts` refuses any table but the one the
  build was made for (`app/_hybrid/target.generated.ts`, written by `build.sh`).
- `hosting/renderer/`: renders a city page the way Next prerenders it, from
  the page's data and the build's template. `build.sh` bundles it into
  `app/_hybrid/render.generated.js`, used by the API and by `deploy.ts`.
- `hosting/build.sh`, `deploy.ts`, `deploySteps.ts`: build and deploy.
- `hosting/cf-rules.sh`: every Cloudflare rule of the zone.
- `hosting/writer/`: the writer Worker, plus `wrangler.edge.toml`, a local
  stand-in for R2 and the zone's rules used by the end-to-end tests
  (`edge.ts` `keyFor` mirrors the rules).

## How a change reaches its page

Each city has a data file on R2, `members/<cityId>.json`: its members, ready
for the page. A change patches that file and re-renders the city's page from
it, so no table read grows with the city (`app/_hybrid/pages.ts`,
`publish.ts`).

A sign-up, move, edit or leave (`app/api/sign-up/route.ts`, `app/api/delete/route.ts`):

1. The HN check and the form's checks. A resubmit that changes nothing writes nothing.
2. The profile's limit (`limits.ts`): 10 s between changes, 10 a day; leaves count too.
3. One all-or-nothing write: the user row, both cities' counts (never below
   0), the limit, and a **note** for each thing the change owes: each changed
   city, the neighbours whose map zoom changes, each redirect, the Telegram
   message, the suspects alert.
4. Its own cities published before the reply; the neighbours and the other
   notes after it. If the landing city can't be published, the reply says so
   and its note waits for the sweep. After a second, the form shows "Almost
   there, updating your city page…" (`components/SlowNote.tsx`).

A **publish** (`publishCity`) reads the city row, its page files' ETags, the
data file and the city's notes, then each noted person's row (all strongly).
It checks that the members listed equal the city's count, rebuilding from the
city index when they don't (and when the file is missing or older than 30
days). It then writes the data file, the 3 page files and the counts file,
each on condition it is still the version read. It purges the page's URL and
deletes the notes it applied. Any refused write starts the publish again from
fresh reads, so the last write is always from the newest data. A city left
empty becomes a redirect to the map.

The **sweep** (`sweep.ts`): after any change replies (at most every 30 s per
instance), one query for notes older than 120 s. Each is claimed by a
conditional write and published; a note claimed more than 5 times is set
aside with a `stuck` alert. On a quiet site a note waits for the next change.

**Alerts** (`alerts.ts`, `alertText.ts`): every problem is saved as an `ALERT`
item and emailed to the admin, batched: the first at once, the rest in one
summary at the end of a 15-minute window (the writer's Durable Object alarm
calls `/api/alerts`). Kinds: `failed`, `recovered`, `mismatch`, `countFixed`,
`floor`, `stuck`.

## Protections

- Cloudflare's free rate-limit rule (the plan's only one): per IP, 8 requests
  / 10 s on sign-up, delete, feedback and lookup together. The form makes a
  few lookups while it is filled in, so a lower limit would refuse sign-ups.
- An unchanged resubmit costs one read: it publishes only if the person's page
  is still owed.
- api.meet.hn is only reachable through Cloudflare: the Vercel firewall denies
  requests without the edge header the zone adds (`EDGE_HEADER_SECRET`).
- The HN check before any write, the per-profile limit, a 4 KB body cap (`http.ts`).
- Nominatim at most once a second for the whole site (`osm.ts`: a turn taken
  by a conditional write on one item).
- The feedback form needs a Turnstile token (`components/Turnstile.tsx`), checked by the route.
- Cloudflare caches everything; the cache key ignores the query string, so a
  query can't force an R2 read. `members/*` and `_hybrid/*` are blocked.
- The table stays on-demand (decided 2026-11-24: a worst case under $200 a
  month is accepted). The costs without a hard cap: DynamoDB on-demand, and
  R2 reads that miss the cache ($0.36 per million after 10 million free).
- Off-switches: detach the R2 custom domain (site), or pause the Vercel
  project meet-hn-api (sign-ups).

## Runbook

Every command runs from the repo root. Secrets come from a local `.env`, never
printed (`set -a; . <path>/.env; set +a`): `AWS_ACCESS_KEY_ID`,
`AWS_SECRET_ACCESS_KEY`, `CF_TOKEN_MEETHN`, `PROD_R2_SHIM_TOKEN`,
`PROD_WRITER_URL`, `PROD_EDGE_HEADER_SECRET`, `PROD_PURGE_TOKEN`,
`TURNSTILE_SITE_KEY`. Before anything that writes the live table, take a
backup (DynamoDB on-demand backup, and a local export).

```sh
LIVE=CityUserTable-prod-2024-09-21-1-restored-2024-10-8
Z=8562b588b351a213cfc802fd272f4d45   # the meet.hn zone
```

### Deploy a new version

`build.sh` builds the committed code (`git archive`), never the working tree.

1. Build, from a folder linked to meet-hn-api (`vercel link`, then `vercel pull`):

   ```sh
   TARGET=prod DYNAMODB_TABLE=$LIVE NEXT_PUBLIC_SIGNUP_API=https://api.meet.hn \
     NEXT_PUBLIC_TURNSTILE_SITE_KEY=$TURNSTILE_SITE_KEY VERCEL_LINK=<linked folder> \
     hosting/build.sh [commit]
   ```

   The build lands in `hosting/.hybrid-app`. It reads the table (Next
   prerenders from it), at the table's read cap like any reader.
2. The build's files and template on R2:

   ```sh
   D="TARGET=prod DYNAMODB_TABLE=$LIVE EDGE=$PROD_WRITER_URL SHIM_TOKEN=$PROD_R2_SHIM_TOKEN"
   env $D node --experimental-strip-types --no-warnings hosting/deploy.ts assets
   ```

   Old JS and CSS stay, for pages still open or cached.
3. The API: `(cd hosting/.hybrid-app && vercel deploy --prebuilt --prod --archive=tgz)`.
   It must come after step 2 (it reads this build's template) and before
   step 4 (so no older function renders after it).
4. The rest, then a purge of the whole host:

   ```sh
   env $D PURGE_API=https://api.cloudflare.com/client/v4/zones/$Z/purge_cache \
     PURGE_TOKEN=$PROD_PURGE_TOKEN SITE_HOST=meet.hn \
     node --experimental-strip-types --no-warnings hosting/deploy.ts map,data,pages,redirects,purge
   ```

   `REFRESH=1` rebuilds every data file from the table, not only missing ones.
   `DATA_CONCURRENCY` (prod default 2) keeps most of the table's read cap for
   the live site.

`deploy.ts` deploys a build only to the target it was built for. A sign-up
during a deploy is never overwritten: both write on condition. The deploy's
last log line counts its requests to the writer (the free plan allows 100,000
Worker requests a day, shared by the account).

**Check:** a city page and its in-app navigation load; the map and the
"nearby" list render; a sign-up lands on its page; Vercel's logs for
meet-hn-api show no errors; CloudWatch shows no throttles on the table.

**Rollback:** the API: promote the previous deployment in Vercel
(`vercel promote <url>` or `vercel rollback`). The site: deploy the previous
build again (keep its `hosting/.hybrid-app` folder, or rebuild its commit).

### The writer

```sh
cd hosting && npm ci && cd writer
../node_modules/.bin/wrangler deploy -c wrangler.writer.prod.toml
```

Its secrets (`wrangler secret put -c wrangler.writer.prod.toml`): `SHIM_TOKEN`
(the API's `R2_SHIM_TOKEN`), `ALERTS_SECRET` (as the API's), `ALERT_TO` (the
admin's address, verified in Email Routing). Deploy a writer that adds
endpoints before a deploy that uses them.

### The zone's rules

```sh
CF_TOKEN=$CF_TOKEN_MEETHN EDGE_HEADER_SECRET=$PROD_EDGE_HEADER_SECRET hosting/cf-rules.sh [--print | --dry-run]
```

Each phase is replaced whole, so a re-run converges. `--print` shows the rules
with the secret masked, to compare with the live zone. The Free plan's 10
transform rules are all used. `CF_TOKEN_MEETHN` can't edit the single-redirect
phase (`/?city=<id>` → `/city/<id>`): run with `PHASES=` set to the other
phases, or with a token that has "Single Redirect: Edit".

## Settings that live outside this repo

- **Vercel, meet-hn-api:** domain api.meet.hn; a firewall rule denying requests
  without the edge header; env: `DYNAMODB_TABLE`, `AWS_ACCESS_KEY_ID` /
  `AWS_SECRET_ACCESS_KEY` (the API's AWS user), `SITE_ORIGIN`, `SITE_HOST`,
  `R2_SHIM_URL` and `WRITER_URL` (both the writer's URL: R2 writes, and the
  alerts), `R2_SHIM_TOKEN`, `PURGE_API`, `PURGE_TOKEN`, `ALERTS_SECRET`,
  `ADMIN_SECRET`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`,
  `TELEGRAM_FEEDBACK_CHAT_ID`, `TURNSTILE_SECRET_KEY`,
  `NEXT_PUBLIC_TURNSTILE_SITE_KEY`.
- **Vercel, meet.hn (the old app):** retired 2026-12-18. Every build is
  skipped (ignore command `exit 0`), so pushes to main deploy nothing there.
- **Cloudflare, meet.hn zone:** nameservers moved from Njalla; `api` CNAME to
  `cname.vercel-dns.com` (proxied); the R2 custom domain meet.hn on
  `meethn-site`; SSL Full (strict); Email Routing (catch-all forward; the
  alerts send from alerts@meet.hn); the Turnstile widget "meet.hn feedback";
  a purge-only API token (`PURGE_TOKEN`).
- **AWS:** the table, its two indexes, and its read cap of 15 units a second:
  scripts that read it need adaptive retries.

## Test target

`TARGET=test` builds and deploys to a copy of the stack on
meethn-test.0m.studio: table `CityUserTable-hybrid-test` (reachable only with
the test AWS user's key), its own bucket, writer (`wrangler.writer.toml`),
Vercel project meet-hn-hybrid-test and API meethn-test-api.0m.studio.
Telegram is off and robots.txt disallows everything. The build and deploy
refuse to mix targets.

## Tests

- `npx vitest run`: unit tests, including `hosting/test/*.test.ts` (the data
  file's rules, the alert text, the deploy steps against a fake R2 with
  conditional writes, the page renderer's escaping).
- `hosting/test/scenarios-e2e.mjs`, `ui-e2e.mjs`, `signup-e2e.mjs`: end to end
  on a local stack (DynamoDB Local, `next start` as the API, `wrangler dev`
  of `writer/wrangler.edge.toml` as the site). Each file's header says how to
  run it.
- `npx playwright test` (`PLAYWRIGHT_BASE_URL`, default localhost:3000): the
  UI in a browser (the form, map taps, map zoom, unknown addresses). Page
  loads only, so it can run against the live site.

## Known issues and later

- Unknown addresses show R2's own "Object not found" page, not the map: the
  zone has no Custom Error Rule serving `_not-found.html` (the local stand-in
  does it). `app/_tests/playwright/notFound.test.ts` fails until it exists.

- Serve the API at meet.hn/api (same origin) instead of api.meet.hn: no CORS
  preflight concerns, one hostname. Likely a Worker route that forwards to
  Vercel with the edge header (an origin rule can't change the Host header on
  the free plan); every API call then counts as a Worker request.
- `map/counts.json` is one hot key: R2 takes one write a second per key. Fine
  at today's rate; a burst of hundreds of sign-ups a second would need it split.

## History

The design's earlier versions, measurements and reviews are in git history:
`git show ec5bd2c:prototypes/cf-signup/hybrid/DESIGN.md` (with
`GO-LIVE.md` and `TODO.md` beside it), and the all-Cloudflare prototype that
was measured and not deployed under `ec5bd2c:prototypes/cf-signup/src/`.
