#!/bin/bash
# The meet.hn zone's rules (hosting/README.md). Each phase's entrypoint is replaced whole,
# so a re-run converges; rules only act on proxied hostnames, so on a zone
# whose records are DNS-only (or a pending zone) nothing changes for visitors.
#   - request transforms: a page's URL → its file on R2 (HTML, RSC navigation,
#     RSC segment); a city page's by its id alone, /city/<id>[/<any name>]
#     → city/<id>.* (app/_hybrid/pages.ts pageKeys). Free plan: 10
#     transform rules in all, all used (6 here, 1 late, 3 response headers);
#   - single redirect: the old app's /?city=<id> → /city/<id>;
#   - late transform: api.meet.hn gets the edge header Vercel's firewall wants;
#   - response headers: vary on the RSC headers, Next's segment/stale headers;
#     CORS on every api.meet.hn answer, so the forms can read a rate-limit 429;
#   - cache: everything on meet.hn cached a year at the edge (purged on
#     change), RSC answers a minute, 404s a minute, query string ignored;
#   - firewall: members/<id>.json and _hybrid/* blocked on the site (only the
#     API reads them, through the writer); a member's data never sits in the
#     edge cache after a delete;
#   - rate limit: per IP and colo, 8 requests / 10 s on sign-up, delete,
#     feedback and lookup together (the Free plan has one rule; the form
#     makes a few lookups while it is filled in, so 3 would refuse a sign-up);
#   - SSL Full (strict), Always Use HTTPS.
# Secrets from the environment, never printed:
#   CF_TOKEN (zone rulesets and settings: edit), EDGE_HEADER_SECRET (as the
#   Vercel firewall rule on meet-hn-api).
#   [PHASES="<phase> …"] hosting/cf-rules.sh [--dry-run | --print (the rules, secret masked)]
#   The single redirect needs the token's "Single Redirect: Edit" on the zone.
set -euo pipefail
ZONE=${ZONE:-8562b588b351a213cfc802fd272f4d45} # meet.hn
SITE=${SITE:-meet.hn}
API=${API:-api.meet.hn}
DRY=${1:-}
[[ -n "${CF_TOKEN:-}" && ${#EDGE_HEADER_SECRET} -ge 32 ]] || { echo "set CF_TOKEN and EDGE_HEADER_SECRET (32+ characters)" >&2; exit 1; }

# The pages the transforms and headers apply to.
PAGES="(starts_with(http.request.uri.path, \"/city/\") or http.request.uri.path in {\"/feedback\" \"/delete\"})"
ANSWERS="(starts_with(http.request.uri.path, \"/city/\") or http.request.uri.path in {\"/\" \"/feedback\" \"/delete\" \"/index.html\" \"/index.rsc\" \"/feedback.html\" \"/feedback.rsc\" \"/delete.html\" \"/delete.rsc\"} or starts_with(http.request.uri.path, \"/index.segments\") or starts_with(http.request.uri.path, \"/feedback.segments\") or starts_with(http.request.uri.path, \"/delete.segments\"))"
RSC='any(http.request.headers["rsc"][*] eq "1")'
SEG='any(http.request.headers["next-router-segment-prefetch"][*] ne "")'
TREE='(starts_with(http.request.uri.path, "/city/") and any(http.request.headers["next-router-segment-prefetch"][*] eq "/_tree"))'
# The page's path with a city page's name dropped: /city/<id>/<anything> →
# /city/<id> (the first * is the id); any other path as it is.
PAGE='wildcard_replace(http.request.uri.path, r"/city/*/*", r"/city/${1}")'
H="http.host eq \"$SITE\""

rules_for() {
  case $1 in
  http_request_transform) jq -n --arg h "$H" --arg p "$PAGES" --arg rsc "$RSC" --arg seg "$SEG" --arg page "$PAGE" '[
    {description: "meet.hn: page HTML", expression: "\($h) and \($p) and not \($rsc)", action: "rewrite",
     action_parameters: {uri: {path: {expression: "concat(\($page), \".html\")"}}}},
    {description: "meet.hn: page navigation", expression: "\($h) and \($p) and \($rsc) and not \($seg)", action: "rewrite",
     action_parameters: {uri: {path: {expression: "concat(\($page), \".rsc\")"}}}},
    {description: "meet.hn: page segment", expression: "\($h) and \($p) and \($rsc) and \($seg)", action: "rewrite",
     action_parameters: {uri: {path: {expression: "concat(\($page), \".segments\", http.request.headers[\"next-router-segment-prefetch\"][0], \".segment.rsc\")"}}}},
    {description: "meet.hn: home HTML", expression: "\($h) and http.request.uri.path eq \"/\" and not \($rsc)", action: "rewrite",
     action_parameters: {uri: {path: {value: "/index.html"}}}},
    {description: "meet.hn: home navigation", expression: "\($h) and http.request.uri.path eq \"/\" and \($rsc) and not \($seg)", action: "rewrite",
     action_parameters: {uri: {path: {value: "/index.rsc"}}}},
    {description: "meet.hn: home segment", expression: "\($h) and http.request.uri.path eq \"/\" and \($rsc) and \($seg)", action: "rewrite",
     action_parameters: {uri: {path: {expression: "concat(\"/index.segments\", http.request.headers[\"next-router-segment-prefetch\"][0], \".segment.rsc\")"}}}}
  ]' ;;
  http_request_late_transform) jq -n --arg api "$API" --arg s "$EDGE_HEADER_SECRET" '[
    {description: "api.meet.hn: the edge header Vercel requires on the browser APIs", expression: "http.host eq \"\($api)\"", action: "rewrite",
     action_parameters: {headers: {"x-meethn-edge": {operation: "set", value: $s}}}}
  ]' ;;
  # The first rule also gives every API answer CORS, Cloudflare's own rate-limit
  # 429 included, so the forms can read it and say "too many tries" (the Free
  # plan's 10 transform rules are all used: one rule does both).
  http_response_headers_transform) jq -n --arg h "$H" --arg a "$ANSWERS" --arg rsc "$RSC" --arg seg "$SEG" --arg tree "$TREE" --arg api "$API" --arg site "$SITE" '[
    {description: "meet.hn: pages vary on the RSC headers; api.meet.hn: CORS on every answer, 429s included", expression: "(\($h) and \($a)) or http.host eq \"\($api)\"", action: "rewrite",
     action_parameters: {headers: {vary: {operation: "set", value: "rsc, next-router-state-tree, next-router-prefetch, next-router-segment-prefetch"},
       "access-control-allow-origin": {operation: "set", value: "https://\($site)"}}}},
    {description: "meet.hn: segment answers", expression: "\($h) and \($a) and \($rsc) and \($seg) and not \($tree)", action: "rewrite",
     action_parameters: {headers: {"x-nextjs-postponed": {operation: "set", value: "2"}}}},
    {description: "meet.hn: navigation answers", expression: "\($h) and \($a) and \($rsc) and (not \($seg) or \($tree))", action: "rewrite",
     action_parameters: {headers: {"x-nextjs-stale-time": {operation: "set", value: "300"}}}}
  ]' ;;
  http_request_cache_settings) jq -n --arg h "$H" --arg rsc "$RSC" '[
    {description: "meet.hn: cache everything, purged on change; query string ignored", expression: $h, action: "set_cache_settings",
     action_parameters: {cache: true, browser_ttl: {mode: "respect_origin"}, cache_key: {custom_key: {query_string: {exclude: {all: true}}}},
       edge_ttl: {mode: "override_origin", default: 31536000, status_code_ttl: [{status_code: 404, value: 60}]}}},
    {description: "meet.hn: navigation and segment answers, not purged: one minute", expression: "\($h) and \($rsc)", action: "set_cache_settings",
     action_parameters: {cache: true, edge_ttl: {mode: "override_origin", default: 60}}}
  ]' ;;
  http_request_dynamic_redirect) jq -n --arg h "$H" --arg site "$SITE" '[
    {description: "meet.hn: the old app'"'"'s /?city=<id>, to /city/<id> (an old id: its redirect file there)", expression: "\($h) and http.request.uri.path eq \"/\" and any(http.request.uri.args[\"city\"][*] ne \"\")", action: "redirect",
     action_parameters: {from_value: {status_code: 301, preserve_query_string: false, target_url: {expression: "concat(\"https://\($site)/city/\", http.request.uri.args[\"city\"][0])"}}}}
  ]' ;;
  http_request_firewall_custom) jq -n --arg h "$H" '[
    {description: "meet.hn: the data files and templates only the API reads (members/<id>.json, _hybrid/*) are not served", expression: "\($h) and (starts_with(lower(url_decode(http.request.uri.path)), \"/members/\") or starts_with(lower(url_decode(http.request.uri.path)), \"/_hybrid/\"))", action: "block"}
  ]' ;;
  http_ratelimit) jq -n --arg api "$API" '[
    {description: "api.meet.hn: per-IP limit on sign-up, delete, feedback and lookup", action: "block",
     expression: "(http.host eq \"\($api)\" and http.request.uri.path in {\"/api/sign-up\" \"/api/delete\" \"/api/feedback\" \"/api/lookup\"})",
     ratelimit: {characteristics: ["ip.src", "cf.colo.id"], period: 10, requests_per_period: 8, mitigation_timeout: 10}}
  ]' ;;
  esac
}

cf() { # method path [body file]; the token on stdin, never on the command line
  printf 'header = "Authorization: Bearer %s"\n' "$CF_TOKEN" | curl -sS -K - -X "$1" -H 'content-type: application/json' "https://api.cloudflare.com/client/v4$2" ${3:+--data-binary "@$3"}
}

fail=0
# PHASES: only these (space separated), e.g. while the token lacks one.
for phase in ${PHASES:-http_request_transform http_request_late_transform http_response_headers_transform http_request_cache_settings http_request_dynamic_redirect http_request_firewall_custom http_ratelimit}; do
  body=$(mktemp); trap 'rm -f "$body"' EXIT
  rules_for $phase | jq '{rules: .}' > "$body"
  if [[ "$DRY" == --dry-run ]]; then echo "$phase: $(jq '.rules|length' "$body") rules (dry run)"; continue; fi
  if [[ "$DRY" == --print ]]; then jq -c --arg p $phase '{phase: $p, rules: .rules}' "$body" | sed 's/"value":"'"$EDGE_HEADER_SECRET"'"/"value":"<edge secret>"/'; continue; fi
  out=$(cf PUT "/zones/$ZONE/rulesets/phases/$phase/entrypoint" "$body")
  if [[ "$(jq -r .success <<<"$out")" == true ]]; then echo "$phase: $(jq '.result.rules|length' <<<"$out") rules"
  else echo "$phase: FAILED $(jq -c '[.errors[]?|{code,message}]' <<<"$out")" >&2; fail=1; fi
  rm -f "$body"
done
for s in "ssl:strict" "always_use_https:on"; do
  [[ "$DRY" == --dry-run || "$DRY" == --print ]] && { echo "setting ${s%%:*}=${s#*:} (dry run)"; continue; }
  b=$(mktemp); jq -n --arg v "${s#*:}" '{value: $v}' > "$b"
  out=$(cf PATCH "/zones/$ZONE/settings/${s%%:*}" "$b"); rm -f "$b"
  if [[ "$(jq -r .success <<<"$out")" == true ]]; then echo "setting ${s%%:*}=$(jq -r .result.value <<<"$out")"
  else echo "setting ${s%%:*}: FAILED $(jq -c '[.errors[]?|{code,message}]' <<<"$out")" >&2; fail=1; fi
done
exit $fail
