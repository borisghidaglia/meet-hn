import type { MapCity } from "@/app/_lib/mapCity";

// The map's city list (app/_lib/mapCity.ts toMapCity: places with members
// only), from map/base.json and map/counts.json (hybrid/app/_hybrid/mapFiles.ts).
export type MapBase = { id: string; name: string; lat: number; lon: number; country?: string; countryCode?: string; links?: number };
export type Counts = { counts: Record<string, number>; added: MapBase[] };

export function toCities(base: { places: MapBase[] }, counts: Counts): MapCity[] {
  return [...base.places, ...counts.added].flatMap(({ id, name, lat, lon, country, countryCode, links }) => {
    const hackers = counts.counts[id] ?? 0;
    return hackers > 0
      ? [{ id, name, hackers, lat, lon, ...(country === undefined ? {} : { country }), ...(countryCode === undefined ? {} : { countryCode }), ...(links ? { links } : {}) }]
      : [];
  });
}

// A list read again, in place of the one shown: the places that didn't change
// keep their objects, and if none changed the shown list itself is kept. The
// map redraws its markers only for a new list, and moves to the page's place
// only when that place's object changes (components/MapContainer.tsx), so an
// unchanged file changes nothing on screen.
export function keepUnchanged(shown: MapCity[], next: MapCity[]): MapCity[] {
  const before = new Map(shown.map((c) => [c.id, c]));
  let same = shown.length === next.length;
  const out = next.map((c, i) => {
    const old = before.get(c.id);
    const kept = old !== undefined && JSON.stringify(old) === JSON.stringify(c) ? old : c;
    if (kept !== shown[i]) same = false;
    return kept;
  });
  return same ? shown : out;
}
