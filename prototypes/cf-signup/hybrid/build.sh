#!/bin/bash
# The hybrid, LOCAL ONLY: the live app (git archive of the live commit) plus
# the files in hybrid/app and hybrid/proxy.ts, built once. The build is both
# hosts:
#   - "Vercel": `next start` on it serves /api/* (the sign-up and the form's
#     lookups) and, to its own sign-up only (proxy.ts), the pages it renders;
#   - "Cloudflare": hybrid/deploy.ts copies its static files and prerendered
#     pages to R2, which serves the whole site (src/edge.ts locally).
# What changes in the live code, besides the new files (each a one-line edit
# the real change would make by hand):
#   - the form's four server actions are calls to /api (app/_hybrid/client.ts);
#   - the map pane reads the map files, so a sign-up leaves every page but its
#     own untouched (next/MapComponent.tsx, as the Cloudflare prototype);
#   - the HN, Telegram and Nominatim URLs can point at the local mock.
#   DYNAMODB_ENDPOINT=http://localhost:<port> DYNAMODB_TABLE=<name>-local NEXT_PUBLIC_SIGNUP_API=http://localhost:<port> hybrid/build.sh [commit]
set -euo pipefail
cd "$(dirname "$0")/.."
COMMIT=${1:-27e800f}
[[ "${DYNAMODB_ENDPOINT:-}" =~ ^http://(localhost|127\.0\.0\.1):[0-9]+$ && "${DYNAMODB_TABLE:-}" == *-local && ! "${DYNAMODB_TABLE}" =~ [Pp]rod|[Aa]nalysis ]] \
  || { echo "set DYNAMODB_ENDPOINT to a local DynamoDB and DYNAMODB_TABLE to a local copy" >&2; exit 1; }
[[ -n "${NEXT_PUBLIC_SIGNUP_API:-}" ]] || { echo "set NEXT_PUBLIC_SIGNUP_API (where the static pages send the form)" >&2; exit 1; }
export LOCAL_ONLY=1 AWS_ACCESS_KEY_ID=local AWS_SECRET_ACCESS_KEY=local AWS_REGION=us-east-1 NEXT_TELEMETRY_DISABLED=1
unset AWS_SESSION_TOKEN AWS_PROFILE NEXT_DIST_DIR
export TELEGRAM_BOT_TOKEN=off TELEGRAM_CHAT_ID=off TELEGRAM_FEEDBACK_CHAT_ID=off REVALIDATE_API_KEY=local-only VERCEL_OIDC_TOKEN=
APP=.hybrid-app
rm -rf $APP && mkdir $APP
git -C ../.. archive "$COMMIT" | tar -x -C $APP
rm -f $APP/.env*
cp next/MapComponent.tsx next/MapFromFiles.tsx $APP/components/
cp -R hybrid/app/. $APP/app/
cp hybrid/proxy.ts hybrid/vercel.json $APP/

# The form's server actions → app/_hybrid/client.ts.
for f in components/SignUpForm.tsx components/MoveHere.tsx components/PlaceSignUp.tsx; do
  sed -i '' -E 's#"@/app/_actions/(addUser|getCity|getUser|resolvePick)"#"@/app/_hybrid/client"#' $APP/$f
  ! grep -q '@/app/_actions/' $APP/$f || { echo "$f still imports a server action" >&2; exit 1; }
done
# Outside APIs, overridable (unset: the real ones).
sed -i '' 's#`https://hacker-news.firebaseio.com/v0/user/#`${process.env.HN_API ?? "https://hacker-news.firebaseio.com"}/v0/user/#' $APP/app/_actions/common/hn.ts
sed -i '' 's#`https://api.telegram.org/bot${botToken}/sendMessage`#`${process.env.TELEGRAM_API ?? `https://api.telegram.org/bot${botToken}`}/sendMessage`#' $APP/app/_lib/telegram.ts
sed -i '' 's#^export const NOMINATIM = "https://nominatim.openstreetmap.org";#export const NOMINATIM = process.env.NOMINATIM_API ?? "https://nominatim.openstreetmap.org";#' $APP/app/_lib/nominatim.ts
grep -q 'process.env.HN_API' $APP/app/_actions/common/hn.ts && grep -q 'process.env.TELEGRAM_API' $APP/app/_lib/telegram.ts && grep -q 'process.env.NOMINATIM_API' $APP/app/_lib/nominatim.ts \
  || { echo "an outside URL wasn't found to patch" >&2; exit 1; }
# Nominatim at 1 request a second for the whole site: each server-side call
# waits for its turn (app/_hybrid/osm.ts).
sed -i '' -E 's#^( *)const res = await fetch\((lookupUrl|reverseCityUrl)\(#\1await osmTurn();\
\1const res = await fetch(\2(#' $APP/app/_db/Place.ts
sed -i '' 's#^import { lookupUrl, OSM_KEY#import { osmTurn } from "@/app/_hybrid/osm";\
import { lookupUrl, OSM_KEY#' $APP/app/_db/Place.ts
[ "$(grep -c 'await osmTurn();' $APP/app/_db/Place.ts)" = 2 ] && [ "$(grep -c 'fetch(' $APP/app/_db/Place.ts)" = 2 ] && grep -q '_hybrid/osm' $APP/app/_db/Place.ts \
  || { echo "Place.ts: the two Nominatim calls weren't found to patch" >&2; exit 1; }

cp -cR ../../node_modules $APP/node_modules # APFS clone: no copy
(cd $APP && npx next build)
