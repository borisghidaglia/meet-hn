#!/bin/bash
# Release smoke checks (read-only GETs). Usage: scripts/smokeCheck.sh [base-url]
# Expected (counts can grow with new sign-ups):
#   home ~920 pages on the map; old New York pin, us-New York and the bare id
#   → 308 /city/R175905/New-York; New York ~27 hackers, Tokyo ~8, Paris ~38, all 200;
#   fr-Paris and /?city=fr-Paris → 308 /city/R71525/Paris (one hop);
#   Málaga city and province both 200 (separate pages); unknown id 404.
B=${1:-https://meet.hn}
code() { curl -s -o /dev/null -w "%{http_code} %{redirect_url}" "$B$1"; }
hackers() { curl -s "$B$1" | sed 's/<[^>]*>/ /g' | tr -s ' ' | grep -o '[0-9]* hackers\? in [^,]*' | head -1; }
echo "home            $(code /)  pages on map: $(curl -s "$B/" | grep -o '\\"hackers\\":' | wc -l | tr -d ' ')"
echo "NY old pin      $(code '/city/40.6526006,-73.9497211')"
echo "us-New York     $(code '/city/us-New%20York')"
echo "NY bare id      $(code /city/R175905)"
echo "New York        $(code /city/R175905/New-York)  $(hackers /city/R175905/New-York)"
echo "Tokyo           $(code /city/R1543125/Tokyo)  $(hackers /city/R1543125/Tokyo)"
echo "Paris           $(code /city/R71525/Paris)  $(hackers /city/R71525/Paris)"
echo "fr-Paris        $(code /city/fr-Paris)"
echo "?city=fr-Paris  $(code '/?city=fr-Paris')"
echo "Malaga          city $(code /city/R340746/M%C3%A1laga)  province $(code /city/R5275848/Malaga)"
echo "unknown id      $(code /city/R999999999999)"
