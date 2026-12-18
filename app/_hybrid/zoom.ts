import "server-only";

// The pages whose map-preview zoom (placeZoom, among the places on the map)
// changes when `appears` gains its first member or `leaves` loses its last,
// from the map's own files. Only places near them can change (placeZoom is
// capped at CITY_ZOOM beyond ~1.1°), so only those are compared. A
// transaction holds 100 items: at most NEIGHBOURS are noted.
import type { City } from "@/app/_db/schema";
import { cityGeo } from "@/app/_lib/geo";
import { mapPlaces } from "@/app/_lib/mapCity";
import { placeZoom } from "@/app/_lib/mapView";

import type { mapListNow } from "./publish";

const WINDOW = 1.2;
const NEIGHBOURS = 60;
export function zoomNeighbours(map: Awaited<ReturnType<typeof mapListNow>>, appears: City | undefined, leaves: City | undefined, skip: (string | undefined)[]) {
  if (!appears && !leaves) return [];
  const spots = [appears, leaves].flatMap((c) => (c ? [cityGeo(c)] : [])).filter((g) => g && Number.isFinite(g.lat) && Number.isFinite(g.lon)) as { lat: number; lon: number }[];
  const others = map.filter((c) => c.id !== appears?.id && c.id !== leaves?.id);
  const before = mapPlaces([...others, ...(leaves ? [leaves] : [])]);
  const after = mapPlaces([...others, ...(appears ? [appears] : [])]);
  const changed: string[] = [];
  for (const c of others) {
    if (skip.includes(c.id)) continue;
    const g = cityGeo(c);
    if (!g || !spots.some((s) => Math.abs(s.lat - g.lat) < WINDOW && Math.abs(s.lon - g.lon) < WINDOW)) continue;
    if (placeZoom(g, before) !== placeZoom(g, after)) changed.push(c.id);
  }
  if (changed.length > NEIGHBOURS) console.error(`zoom: ${changed.length} pages change, ${NEIGHBOURS} noted`);
  return changed.slice(0, NEIGHBOURS);
}
