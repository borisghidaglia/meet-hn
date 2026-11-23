#!/bin/bash
# The live site's UI for the prototype, LOCAL ONLY: the app at the live commit
# (git archive), with next/MapComponent.tsx and next/MapFromFiles.tsx in place
# of the map pane (markers from the map files), built by Next against a LOCAL
# DynamoDB holding the seed (for the pages Next prerenders, used as the golden
# copies scripts/check-ui.ts compares the Worker's pages with). Writes .ui-app/
# (the build) and ui/ (the Worker's static assets: _next/static, public/, the
# pages that never change at a sign-up, and template.json for src/next.ts).
#   DYNAMODB_ENDPOINT=http://localhost:<port> DYNAMODB_TABLE=<name>-local scripts/build-ui.sh [commit]
set -euo pipefail
cd "$(dirname "$0")/.."
COMMIT=${1:-27e800f}
[[ "${DYNAMODB_ENDPOINT:-}" =~ ^http://(localhost|127\.0\.0\.1):[0-9]+$ && "${DYNAMODB_TABLE:-}" == *-local && ! "${DYNAMODB_TABLE}" =~ [Pp]rod|[Aa]nalysis ]] \
  || { echo "set DYNAMODB_ENDPOINT to a local DynamoDB and DYNAMODB_TABLE to a local copy" >&2; exit 1; }
export LOCAL_ONLY=1 AWS_ACCESS_KEY_ID=local AWS_SECRET_ACCESS_KEY=local AWS_REGION=us-east-1 NEXT_TELEMETRY_DISABLED=1
unset AWS_SESSION_TOKEN AWS_PROFILE NEXT_DIST_DIR
export TELEGRAM_BOT_TOKEN=off TELEGRAM_CHAT_ID=off TELEGRAM_FEEDBACK_CHAT_ID=off REVALIDATE_API_KEY=local-only VERCEL_OIDC_TOKEN=
APP=.ui-app
rm -rf $APP && mkdir $APP
git -C ../.. archive "$COMMIT" | tar -x -C $APP
rm -f $APP/.env*
cp next/MapComponent.tsx next/MapFromFiles.tsx $APP/components/
cp -cR ../../node_modules $APP/node_modules # APFS clone: no copy
(cd $APP && npx next build)
[[ -n "${SKIP_ASSETS:-}" ]] || node --experimental-strip-types --no-warnings scripts/ui-assets.ts
