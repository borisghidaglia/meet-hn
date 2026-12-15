#!/bin/bash
# Says when it's safe to move meet.hn's nameservers off Njalla after DNSSEC is turned off.
# Read-only: only DNS queries. Safe = the DS has been gone from every .hn registry server
# for its full TTL (24 h) plus a margin, and no public resolver still returns it.
# It also raises an alarm if the zone is "bogus" (DS still cached but Njalla stopped signing).
# Usage: ds-watch.sh            (one check, prints status)
# State: ~/.meethn-ds-watch/ (removed_at, last status, log)
set -u
DOMAIN=meet.hn
DS_TTL=86400          # the .hn registry's DS TTL (checked 2026-12-15)
MARGIN=3600           # extra hour on top
RESOLVERS="1.1.1.1 8.8.8.8 9.9.9.9"
NJALLA_NS=1-you.njalla.no
DIR="$HOME/.meethn-ds-watch"; mkdir -p "$DIR"
LOG="$DIR/log.txt"
DIG=/usr/bin/dig
now=$(date +%s)
fmt() { date -r "$1" "+%a %d %b %Y %H:%M %Z"; }
notify() { osascript -e "display notification \"$2\" with title \"meet.hn DNS: $1\"" >/dev/null 2>&1; }

# 1. Registry: DS present at any .hn server? (unknown if a server doesn't answer)
reg_ds=0; reg_unknown=0
for ns in $($DIG +short NS hn. | sed 's/\.$//'); do
  out=$($DIG @"$ns" DS $DOMAIN +norecurse +noall +answer +comments +time=4 +tries=2 2>&1)
  if ! grep -q "status: NOERROR" <<<"$out"; then reg_unknown=$((reg_unknown+1)); continue; fi
  grep -qE "IN[[:space:]]+DS[[:space:]]" <<<"$out" && reg_ds=$((reg_ds+1))
done

# 2. Public resolvers: still caching a DS? how long left? bogus?
res_ds=0; res_max_left=0; bogus=""
for r in $RESOLVERS; do
  ttl=$($DIG @"$r" DS $DOMAIN +noall +answer +time=4 +tries=2 | awk '$4=="DS"{print $2; exit}')
  if [ -n "$ttl" ]; then res_ds=$((res_ds+1)); [ "$ttl" -gt "$res_max_left" ] && res_max_left=$ttl; fi
  for t in A MX; do # A alone can hide it: a validated A stays cached for its TTL (3 h)
    st=$($DIG @"$r" $t $DOMAIN +time=4 +tries=2 | sed -n 's/.*status: \([A-Z]*\).*/\1/p')
    stcd=$($DIG @"$r" $t $DOMAIN +cd +time=4 +tries=2 | sed -n 's/.*status: \([A-Z]*\).*/\1/p')
    [ "$st" = SERVFAIL ] && [ "$stcd" = NOERROR ] && { bogus="$bogus $r/$t"; break; }
  done
done

# 3. Is Njalla still signing?
signing=no
$DIG @$NJALLA_NS A $DOMAIN +dnssec +norecurse +noall +answer +time=4 | grep -q RRSIG && signing=yes

# 4. When did the DS disappear from the registry? (first check that saw it gone everywhere)
if [ "$reg_ds" -gt 0 ]; then rm -f "$DIR/removed_at"
elif [ "$reg_unknown" -eq 0 ] && [ ! -f "$DIR/removed_at" ]; then echo "$now" > "$DIR/removed_at"; fi

if [ -n "$bogus" ]; then
  status=BOGUS; msg="OUTAGE: validating resolvers fail ($bogus). DS still cached but zone not signed. Re-enable signing at Njalla / contact support now."
elif [ "$reg_ds" -gt 0 ]; then
  status=REGISTRY; msg="DS still at the .hn registry ($reg_ds server(s)). Clock not started. Njalla signing: $signing."
  # DNSSEC was disabled at Njalla on 2026-12-15 ~19:43 CET; still published 6 h later = time to ask Njalla.
  [ "$now" -gt "$(date -j -f "%Y-%m-%d %H:%M" "2026-12-16 01:45" +%s)" ] && { status=LATE; msg="DS STILL at the .hn registry more than 6 h after disabling DNSSEC (19:43). Time to ask Njalla support. Njalla signing: $signing."; }
elif [ ! -f "$DIR/removed_at" ]; then
  status=WAITING; msg="Registry gave no clear answer ($reg_unknown server(s) silent). Retrying."
else
  removed=$(cat "$DIR/removed_at")
  safe=$((removed + DS_TTL + MARGIN))
  r_safe=$((now + res_max_left + 600)); [ "$res_ds" -gt 0 ] && [ "$r_safe" -gt "$safe" ] && safe=$r_safe
  if [ "$now" -ge "$safe" ] && [ "$res_ds" -eq 0 ]; then
    status=SAFE; msg="SAFE TO SWITCH since $(fmt "$safe"). DS gone from registry since $(fmt "$removed")."
  else
    status=COUNTDOWN; msg="DS gone from registry since $(fmt "$removed"). Safe to switch at $(fmt "$safe"). Resolvers still caching DS: $res_ds (max ${res_max_left}s left). Njalla signing: $signing."
  fi
fi

line="$(date "+%F %T") $status | $msg"
echo "$line" | tee -a "$LOG"
last=$(cat "$DIR/last_status" 2>/dev/null || true)
if [ "$status" != "$last" ] || [ "$status" = BOGUS ]; then notify "$status" "$msg"; fi
echo "$status" > "$DIR/last_status"
[ "$status" = SAFE ] && exit 0 || exit 1
