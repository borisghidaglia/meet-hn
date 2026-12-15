# Go-live: meet.hn on the hybrid

Each step: **do**, **check**, **rollback**. Nothing is visible to visitors
until step 8; before it, every rollback is "leave it": the live app on Vercel
(project meet.hn, untouched) keeps serving meet.hn through the DNS-only A record.

Shell setup for every step (from `prototypes/cf-signup`; secrets from the
worktree's `.env`, never printed):

```sh
set -a; . ../../.env; set +a; unset CLOUDFLARE_API_TOKEN
Z=8562b588b351a213cfc802fd272f4d45   # the meet.hn zone
cf() { printf 'header = "Authorization: Bearer %s"\n' "$CF_TOKEN_MEETHN" | curl -sS -K - "https://api.cloudflare.com/client/v4$@"; }
V=vercel   # the Vercel CLI
LIVE=CityUserTable-prod-2024-09-21-1-restored-2024-10-8
```

Ready before go-live (2026-12-15): the zone's rules and SSL settings
(`hybrid/cf-rules.sh`), the R2 bucket `meethn-site` (rehearsal copy of the
site), the writer `meethn-writer` (workers.dev only, its 3 secrets), the
Vercel project `meet-hn-api` (env, firewall rule, a production deployment, no
domain), the live table's notes index, the Turnstile widget "meet.hn feedback"
(hostnames meet.hn and the test's; site key in `.env` as TURNSTILE_SITE_KEY and
in both Vercel projects as NEXT_PUBLIC_TURNSTILE_SITE_KEY, secret as
TURNSTILE_SECRET_KEY), Email Routing's catch-all destination (pre-added).

## 1. Nameservers to Cloudflare (Boris, at Njalla)

- **Do:** only once the DS watcher says SAFE (or no DS at any .hn server and
  meet.hn resolves without SERVFAIL): set the nameservers to
  `gracie.ns.cloudflare.com` and `rustam.ns.cloudflare.com`.
- **Check:** `dig +norec NS meet.hn @ns1.anycastdns.cz` (a .hn registry server) shows Cloudflare's; `dig A meet.hn`
  and `dig MX meet.hn` (and `+cd` off: no SERVFAIL) answer as before:
  76.76.21.21 and `10 mail.meet.hn`. `curl -sI https://meet.hn` still `server: Vercel`.
- **Rollback:** set Njalla's nameservers back. Both sides answer the same
  records, so visitors see no difference either way.

## 2. Zone active

- **Do:** wait (minutes to hours); "Check nameservers now" in the dashboard speeds it up.
- **Check:** `cf /zones/$Z | jq -r .result.status` is `active`. The site is
  still Vercel's (A record DNS-only: no rule applies to it).
- **Rollback:** as step 1.

## 3. Email (right after activation: Njalla's forwarding may stop with its nameservers)

- **Do (dashboard):** meet.hn → Email → Email Routing → enable. It replaces the
  MX `mail.meet.hn` with Cloudflare's and adds its SPF record. Then mirror
  Njalla's wildcard: **Catch-all address** → action "Send to an email" → the
  address Njalla forwards to today (pre-added on 2026-12-15 as a destination;
  Boris clicks its verification email beforehand: it must show "Verified").
  No per-address rules: the alerts only send (from alerts@meet.hn, to the
  writer's ALERT_TO, itself a verified destination).
- **Check:** from another account, a mail to `hi@meet.hn` and one to a made-up
  address (`zz-test-<anything>@meet.hn`) both arrive. The alert path (the writer sends from alerts@meet.hn to ALERT_TO):
  `printf 'header = "authorization: Bearer %s"\n' "$PROD_R2_SHIM_TOKEN" | curl -sS -K - -X POST https://meethn-writer.<subdomain>.workers.dev/__email -d '{"subject":"meet.hn alert test","text":"test"}'` arrives.
  Done 2026-12-15 by API: Cloudflare refuses to enable while a non-Cloudflare MX
  exists, so the MX was deleted first, then `POST /zones/$Z/email/routing/dns`
  with `{}` (a name is only for subdomains), then `PUT …/email/routing/rules/catch_all`.
  `A mail.meet.hn` kept for the rollback. Resolvers that still hold Njalla's
  nameservers (the .hn delegation's TTL is 24 h; Google's resolver held them
  ~6 h after the switch) still send mail to Njalla's server: test inbound mail
  only the next day.
- **Rollback:** disable Email Routing; restore `MX 10 mail.meet.hn` (DNS only).
  Njalla's forwarding may no longer answer once its nameservers are gone: do
  this step right after step 2.

## 4. Purge token

- **Do:** `printf 'header = "Authorization: Bearer %s"\n' "$PROD_PURGE_TOKEN" | curl -sS -K - -X POST -H 'content-type: application/json' https://api.cloudflare.com/client/v4/zones/$Z/purge_cache -d '{"files":["https://meet.hn/__purge-test"]}' | jq .success`
- **Check:** `true` (it was 403 while the zone was pending).
- **Rollback:** none needed; if false, make a new purge-only token and update
  `PURGE_TOKEN` on meet-hn-api (`$V env add PURGE_TOKEN production --sensitive`, from a file) and in `.env`.

## 5. Rules (already in place)

- **Do:** `CF_TOKEN=$CF_TOKEN_MEETHN EDGE_HEADER_SECRET=$PROD_EDGE_HEADER_SECRET hybrid/cf-rules.sh` (re-run: replaces them whole, harmless).
- **Check:** it prints 6 / 1 / 3 / 2 / 1 rules, ssl=strict, always_use_https=on.
  The 10 transform rules are the Free plan's maximum for the whole zone: a new
  header has to go into an existing rule (as the API's CORS did).
- **Rollback:** none needed: they only match `meet.hn` and `api.meet.hn` when proxied.

## 6. api.meet.hn

- **Do:**
  `$V api -X POST /v10/projects/meet-hn-api/domains -f name=api.meet.hn` (from a folder linked to meet-hn-api), then
  `cf /zones/$Z/dns_records -X POST -H 'content-type: application/json' -d '{"type":"CNAME","name":"api","content":"cname.vercel-dns.com","proxied":true}'`.
- **Check:**
  - Vercel shows the domain valid with a certificate (as on the test: ACME isn't redirected).
  - Through Cloudflare: `curl -s -X POST https://api.meet.hn/api/lookup -H 'content-type: text/plain' -d '{"kind":"city","cityId":"none"}'` → JSON (`null`).
  - Around Cloudflare: the same with `--resolve api.meet.hn:443:76.76.21.21` → 403 (Vercel firewall: no edge header).
  - Rate limit: 10 quick POSTs to `/api/sign-up` with `{}` and `-H 'origin: https://meet.hn' -D -` →
    429s from about the 4th (Cloudflare's count lags a request or few), each with
    `access-control-allow-origin: https://meet.hn` (so the forms can say "Too many tries").
  - Feedback without a Turnstile token: `curl -s -X POST https://api.meet.hn/api/feedback -H 'content-type: text/plain' -d '{"feedback":"test","website":""}'` → 403 "Couldn't check that you're not a bot…".
- **Rollback:** delete the CNAME, remove the domain from meet-hn-api. Nothing uses it yet.

## 7. Fresh build and data (just before the flip)

- **Do:**
  1. `TARGET=prod DYNAMODB_TABLE=$LIVE NEXT_PUBLIC_SIGNUP_API=https://api.meet.hn NEXT_PUBLIC_TURNSTILE_SITE_KEY=$TURNSTILE_SITE_KEY VERCEL_LINK=<folder linked to meet-hn-api, after vercel pull> hybrid/build.sh`
     (new cities since the last build get into sitemap.xml and places.json).
  2. `TARGET=prod DYNAMODB_TABLE=$LIVE EDGE=https://meethn-writer.<subdomain>.workers.dev SHIM_TOKEN=$PROD_R2_SHIM_TOKEN node --experimental-strip-types --no-warnings hybrid/deploy.ts assets`
  3. `cd .hybrid-app && $V deploy --prebuilt --prod --archive=tgz` (to meet-hn-api: the function reads the template step 2 put).
  4. `REFRESH=1 TARGET=prod … hybrid/deploy.ts map,data,pages` (same env as 2).
- **Check:** each step logs without error; `data` shows `refreshed` + `made`
  ≈ the cities with members; CloudWatch: no ReadThrottleEvents on the live table.
- **Rollback:** nothing is visible yet. From here, sign-ups on the old app
  land in the table but not on R2 until step 9: go straight on.

## 8. The flip: meet.hn served from R2

- **Do:**
  1. Delete `A meet.hn 76.76.21.21`: `cf "/zones/$Z/dns_records?name=meet.hn&type=A" | jq -r '.result[0].id'`, then `cf /zones/$Z/dns_records/<id> -X DELETE`.
  2. `npx wrangler r2 bucket domain add meethn-site --domain meet.hn --zone-id $Z --min-tls 1.2`
- **Check:**
  - `curl -sI https://meet.hn/` → `server: cloudflare`, 200.
  - A city page and its RSC navigation load in a browser.
  - The map and the "nearby" list render.
  - The form's requests go to api.meet.hn.
- **Rollback (1 minute):** `npx wrangler r2 bucket domain remove meethn-site --domain meet.hn`,
  then re-create `A meet.hn 76.76.21.21`, DNS only. The old app serves again, on the
  same table, so no sign-up is lost.

Stale resolvers: for up to a day after step 1 (the .hn delegation's 24 h TTL,
then Njalla's 3 h record TTL), resolvers that still hold Njalla's nameservers
send visitors to the old app. Safe (same table), but its sign-ups reach R2 only
through step 9: run step 9 again a few times until a day and a half after step 1.
A resolver asking for `meet.hn` in the seconds between 8.1 and 8.2 caches "no
address" for the SOA minimum (1800 s): lower it first if that matters.

## 9. Catch-up and purge

- **Do:** `REFRESH=1 TARGET=prod … hybrid/deploy.ts data,pages,purge` with
  `PURGE_API=https://api.cloudflare.com/client/v4/zones/$Z/purge_cache PURGE_TOKEN=$PROD_PURGE_TOKEN SITE_HOST=meet.hn`.
  This picks up sign-ups made on the old app between step 7 and the flip, then purges the host.
- **Check:** `data` logs how many files changed (expect 0 to a few); purge `success`.
- **Rollback:** as step 8.

## 10. Verification

- **Do:**
  - A real sign-up: Boris, or a test HN account with meet.hn in its about.
  - Then a delete and a feedback message (Turnstile: usually nothing to click;
    the message lands in the feedback chat).
  - Five quick sends of the delete form: "Too many tries, please wait a few
    seconds and try again." (not "couldn't be reached").
- **Check:**
  - The sign-up lands on its city page, and the counts and map update.
  - Telegram receives the sign-up and delete messages (personal chat) and the feedback (feedback chat).
  - `https://meet.hn/robots.txt` and `/sitemap.xml` are the build's, with no "Disallow: /".
  - No `x-robots-tag: noindex` on pages.
  - Vercel logs for meet-hn-api show no errors.
  - CloudWatch shows no throttles.
- **Rollback:** as step 8.

After: keep the old Vercel project as it is (the rollback) for a few weeks;
tear down the test resources (meethn-test*, 0m.studio rules, test table, test
Vercel project, and the `meethn-test.0m.studio` hostname on the Turnstile
widget) only on Boris's word.
