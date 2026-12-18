#!/bin/bash
# The site's build, in hosting/.hybrid-app: the app at a commit (git archive:
# only committed code ships), built once by Next. Both hosts use it:
#   - Vercel (project meet-hn-api, api.meet.hn) runs its /api/* functions:
#     sign-up, delete, feedback, lookup, alerts, admin. proxy.ts answers every
#     other path with a 404, so no page is ever rendered there;
#   - Cloudflare serves meet.hn from R2: hosting/deploy.ts copies the build's
#     static files and prerendered pages there, and renders every city page.
# Besides Next's own output, the build writes:
#   - app/_hybrid/build.generated.ts   this build's id (its template on R2);
#   - app/_hybrid/target.generated.ts  the one table its functions may use;
#   - app/_hybrid/render.generated.js  the city-page renderer (hosting/renderer/)
#                                      bundled with this build's components;
#   - hybrid-template.json             the template city pages are rendered with.
# TARGET=local (the default): a local DynamoDB copy only.
#   DYNAMODB_ENDPOINT=http://localhost:<port> DYNAMODB_TABLE=<name>-local NEXT_PUBLIC_SIGNUP_API=http://localhost:<port> hosting/build.sh [commit]
# TARGET=test and TARGET=prod: see hosting/README.md.
set -euo pipefail
cd "$(dirname "$0")/.."
COMMIT=${1:-HEAD}
# TARGET=test: the preview (meethn-test.0m.studio), built for Vercel with
# `vercel build` on the test table copy only; its AWS key, the test user's,
# can reach no other table.
TEST_TABLE=CityUserTable-hybrid-test
# TARGET=prod: the API for meet.hn (Vercel project meet-hn-api, api.meet.hn),
# on the live table. The build reads the table (Next prerenders the pages;
# only the fixed pages, the metadata files and the template are kept), at the
# table's read cap like any reader. Telegram is on.
LIVE_TABLE=CityUserTable-prod-2024-09-21-1-restored-2024-10-8
TARGET=${TARGET:-local}
if [[ "$TARGET" == test || "$TARGET" == prod ]]; then
  if [[ "$TARGET" == test ]]; then WANT_TABLE=$TEST_TABLE WANT_PROJECT=meet-hn-hybrid-test WANT_API=https://meethn-test-api.0m.studio
  else WANT_TABLE=$LIVE_TABLE WANT_PROJECT=meet-hn-api WANT_API=https://api.meet.hn; fi
  [[ "${DYNAMODB_TABLE:-}" == "$WANT_TABLE" && -z "${DYNAMODB_ENDPOINT:-}" && -n "${AWS_ACCESS_KEY_ID:-}" ]] \
    || { echo "TARGET=$TARGET: set DYNAMODB_TABLE=$WANT_TABLE, no DYNAMODB_ENDPOINT, and its AWS key" >&2; exit 1; }
  [[ -n "${VERCEL_LINK:-}" && -f "$VERCEL_LINK/.vercel/project.json" ]] || { echo "TARGET=$TARGET: set VERCEL_LINK to a folder linked to $WANT_PROJECT" >&2; exit 1; }
  [[ "$(jq -r .projectName "$VERCEL_LINK/.vercel/project.json")" == "$WANT_PROJECT" ]] || { echo "TARGET=$TARGET: VERCEL_LINK must be linked to $WANT_PROJECT" >&2; exit 1; }
  [[ "$NEXT_PUBLIC_SIGNUP_API" == "$WANT_API" ]] || { echo "TARGET=$TARGET: NEXT_PUBLIC_SIGNUP_API must be $WANT_API" >&2; exit 1; }
  # The feedback form's Turnstile widget (public; the API holds its secret).
  [[ "${NEXT_PUBLIC_TURNSTILE_SITE_KEY:-}" == 0x* ]] || { echo "TARGET=$TARGET: set NEXT_PUBLIC_TURNSTILE_SITE_KEY (the Turnstile widget's site key)" >&2; exit 1; }
  export NEXT_PUBLIC_TURNSTILE_SITE_KEY
  export AWS_REGION=us-east-1
  if [[ "$TARGET" == test ]]; then export HYBRID_TEST=1 TELEGRAM_OFF=1; fi
else
  WANT_TABLE=local
  [[ "${DYNAMODB_ENDPOINT:-}" =~ ^http://(localhost|127\.0\.0\.1):[0-9]+$ && "${DYNAMODB_TABLE:-}" == *-local && ! "${DYNAMODB_TABLE}" =~ [Pp]rod|[Aa]nalysis ]] \
    || { echo "set DYNAMODB_ENDPOINT to a local DynamoDB and DYNAMODB_TABLE to a local copy" >&2; exit 1; }
  export LOCAL_ONLY=1 AWS_ACCESS_KEY_ID=local AWS_SECRET_ACCESS_KEY=local AWS_REGION=us-east-1
fi
[[ -n "${NEXT_PUBLIC_SIGNUP_API:-}" ]] || { echo "set NEXT_PUBLIC_SIGNUP_API (where the static pages send the form)" >&2; exit 1; }
export NEXT_TELEMETRY_DISABLED=1
unset AWS_SESSION_TOKEN AWS_PROFILE
export TELEGRAM_BOT_TOKEN=off TELEGRAM_CHAT_ID=off TELEGRAM_FEEDBACK_CHAT_ID=off VERCEL_OIDC_TOKEN=
APP=hosting/.hybrid-app
rm -rf $APP && mkdir $APP
git archive "$COMMIT" | tar -x -C $APP
rm -f $APP/.env*
BUILD_ID="$(git rev-parse --short "$COMMIT")-$(date -u +%Y%m%d%H%M%S)"
printf '// Written by hosting/build.sh: this build'"'"'s id (its template on R2).\nexport const BUILD = "%s";\n' "$BUILD_ID" > $APP/app/_hybrid/build.generated.ts
printf '// Written by hosting/build.sh: the one table this build may use, or "local"\n// (a local copy only).\nexport const TABLE: string | null = "%s";\n' "$WANT_TABLE" > $APP/app/_hybrid/target.generated.ts
echo "$BUILD_ID" > $APP/HYBRID_BUILD_ID
echo "$TARGET $NEXT_PUBLIC_SIGNUP_API" > $APP/HYBRID_TARGET # hosting/deploy.ts deploys a build only to its own target
cp -cR node_modules $APP/node_modules # APFS clone: no copy
node $APP/hosting/renderer/bundle-renderer.mjs $APP $APP/app/_hybrid/render.generated.js
if [[ "$TARGET" == test || "$TARGET" == prod ]]; then
  # Vercel's build output (.vercel/output), deployed with `vercel deploy --prebuilt`.
  # The link, its settings and its plain env; the hidden values (pulled as
  # placeholders) and the pull's OIDC token are dropped: the build reads the
  # table with the key from this shell, the functions get theirs on Vercel.
  cp -R "$VERCEL_LINK/.vercel" $APP/
  sed -i '' -E '/^(AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY|R2_SHIM_TOKEN|PURGE_TOKEN|ALERTS_SECRET|ADMIN_SECRET|TELEGRAM_BOT_TOKEN|TELEGRAM_CHAT_ID|TELEGRAM_FEEDBACK_CHAT_ID|TURNSTILE_SECRET_KEY|VERCEL_OIDC_TOKEN)=/d' $APP/.vercel/.env.production.local
  (cd $APP && "${VERCEL:-vercel}" build --prod --yes)
else
  (cd $APP && npx next build)
fi
UI_APP=$APP TEMPLATE_OUT=$APP/hybrid-template.json node --experimental-strip-types --no-warnings $APP/hosting/renderer/ui-assets.ts
echo "build $BUILD_ID"
