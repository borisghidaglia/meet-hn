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
# TARGET=test: the preview (meethn-test.0m.studio), built for Vercel with
# `vercel build` on the test table copy only (hybrid/TEST.md); its AWS key,
# the test user's, can reach no other table.
TEST_TABLE=CityUserTable-hybrid-test
if [[ "${TARGET:-local}" == test ]]; then
  [[ "${DYNAMODB_TABLE:-}" == "$TEST_TABLE" && -z "${DYNAMODB_ENDPOINT:-}" && -n "${AWS_ACCESS_KEY_ID:-}" ]] \
    || { echo "TARGET=test: set DYNAMODB_TABLE=$TEST_TABLE, no DYNAMODB_ENDPOINT, and the test user's AWS key" >&2; exit 1; }
  [[ -n "${VERCEL_LINK:-}" && -f "$VERCEL_LINK/.vercel/project.json" ]] || { echo "TARGET=test: set VERCEL_LINK to a folder linked to the test project" >&2; exit 1; }
  export HYBRID_TEST=1 TELEGRAM_OFF=1 AWS_REGION=us-east-1
else
  [[ "${DYNAMODB_ENDPOINT:-}" =~ ^http://(localhost|127\.0\.0\.1):[0-9]+$ && "${DYNAMODB_TABLE:-}" == *-local && ! "${DYNAMODB_TABLE}" =~ [Pp]rod|[Aa]nalysis ]] \
    || { echo "set DYNAMODB_ENDPOINT to a local DynamoDB and DYNAMODB_TABLE to a local copy" >&2; exit 1; }
  export LOCAL_ONLY=1 AWS_ACCESS_KEY_ID=local AWS_SECRET_ACCESS_KEY=local AWS_REGION=us-east-1
fi
[[ -n "${NEXT_PUBLIC_SIGNUP_API:-}" ]] || { echo "set NEXT_PUBLIC_SIGNUP_API (where the static pages send the form)" >&2; exit 1; }
export NEXT_TELEMETRY_DISABLED=1
unset AWS_SESSION_TOKEN AWS_PROFILE NEXT_DIST_DIR
export TELEGRAM_BOT_TOKEN=off TELEGRAM_CHAT_ID=off TELEGRAM_FEEDBACK_CHAT_ID=off REVALIDATE_API_KEY=local-only VERCEL_OIDC_TOKEN=
APP=.hybrid-app
rm -rf $APP && mkdir $APP
git -C ../.. archive "$COMMIT" | tar -x -C $APP
rm -f $APP/.env*
cp next/MapComponent.tsx next/MapFromFiles.tsx hybrid/components/SlowNote.tsx $APP/components/
cp -R hybrid/app/. $APP/app/
cp hybrid/proxy.ts hybrid/vercel.json $APP/
# This build's id: its pages' template on R2 is _hybrid/template-<id>.json
# (app/_hybrid/render.ts), so a function only ever renders with its own.
BUILD_ID="$(git -C ../.. rev-parse --short HEAD)-$(date -u +%Y%m%d%H%M%S)"
printf '// Written by hybrid/build.sh: this build'"'"'s id (its template on R2).\nexport const BUILD = "%s";\n' "$BUILD_ID" > $APP/app/_hybrid/build.generated.ts
echo "$BUILD_ID" > $APP/HYBRID_BUILD_ID

# The forms' server actions → app/_hybrid/client.ts.
for f in components/SignUpForm.tsx components/MoveHere.tsx components/PlaceSignUp.tsx components/DeleteForm.tsx; do
  sed -i '' -E 's#"@/app/_actions/(addUser|deleteUser|getCity|getUser|resolvePick)"#"@/app/_hybrid/client"#' $APP/$f
  ! grep -q '@/app/_actions/' $APP/$f || { echo "$f still imports a server action" >&2; exit 1; }
done
# "Almost there…" once a sign-up has been pending a second (components/SlowNote.tsx).
sed -i '' 's#^      {formState \&\& Object.keys(formState).length > 0 \&\& (#      <SlowNote />\
&#' $APP/components/SignUpForm.tsx
sed -i '' 's#^        {state \&\& Object.keys(state).length > 0 \&\& (#        <SlowNote />\
&#' $APP/components/MoveHere.tsx
for f in SignUpForm MoveHere; do
  sed -i '' 's#^import { SubmitButton } from "@/components/SubmitButton";#&\
import { SlowNote } from "@/components/SlowNote";#' $APP/components/$f.tsx
  [ "$(grep -c 'SlowNote' $APP/components/$f.tsx)" = 2 ] || { echo "$f: the slow note wasn't patched in" >&2; exit 1; }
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

# The test's guards, in the app itself: the DynamoDB client refuses any table
# but the test copy (or a local one), and Telegram sends nothing.
cat >> $APP/app/_db/Client.ts <<'GUARD'

// The hybrid test (hybrid/build.sh): only the test copy, or a local table.
{
  const table = process.env.DYNAMODB_TABLE ?? "";
  const local = /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(process.env.DYNAMODB_ENDPOINT ?? "") && table.endsWith("-local");
  if (table !== "CityUserTable-hybrid-test" && !local) throw new Error(`hybrid: refusing DYNAMODB_TABLE=${table || "unset"}`);
}
GUARD
sed -i '' 's#^export async function sendMessage(chatId: string, message: string) {#&\
  if (process.env.TELEGRAM_OFF === "1") return { ok: true, off: true };#' $APP/app/_lib/telegram.ts
grep -q 'refusing DYNAMODB_TABLE' $APP/app/_db/Client.ts && grep -q 'TELEGRAM_OFF' $APP/app/_lib/telegram.ts \
  || { echo "the table guard or the Telegram switch wasn't patched in" >&2; exit 1; }

cp -cR ../../node_modules $APP/node_modules # APFS clone: no copy
# The city-page renderer, bundled with this build's components (hybrid/bundle-renderer.mjs).
node hybrid/bundle-renderer.mjs $APP $APP/app/_hybrid/render.generated.js
if [[ "${TARGET:-local}" == test ]]; then
  # Vercel's build output (.vercel/output), deployed with `vercel deploy --prebuilt`.
  # The link, its settings and its plain env; the hidden values (pulled as
  # placeholders) and the pull's OIDC token are dropped: the build reads the
  # table with the test key from this shell, the functions get theirs on Vercel.
  cp -R "$VERCEL_LINK/.vercel" $APP/
  sed -i '' -E '/^(AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY|R2_SHIM_TOKEN|PURGE_TOKEN|ALERTS_SECRET|ADMIN_SECRET|VERCEL_OIDC_TOKEN)=/d' $APP/.vercel/.env.production.local
  (cd $APP && "${VERCEL:-vercel}" build --prod --yes)
else
  (cd $APP && npx next build)
fi
# The template its city pages are rendered with (scripts/ui-assets.ts, from
# one of this build's prerendered city pages): hybrid/deploy.ts puts it on R2.
UI_APP=$APP TEMPLATE_OUT=$APP/hybrid-template.json node --experimental-strip-types --no-warnings scripts/ui-assets.ts
echo "build $BUILD_ID"
