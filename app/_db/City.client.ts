import { cache } from "react";

import { pickerSearchUrl, toPlace } from "../_lib/nominatim";
import type { KnownPlace } from "../_lib/placeSearch";
import { debounce } from "../_lib/utils";
import { FormCity } from "./schema";

export type PickerResult = FormCity & { addresstype: string; wikidata?: string };

// Results carry the OSM object id (R71525, N…): a page IS an OSM object. The
// server re-fetches the pick and resolves it to an existing page (resolvePick).
const fetchCities = cache(async (searchValue: string): Promise<PickerResult[] | undefined> => {
  const matches = await fetch(pickerSearchUrl(searchValue)).then((res) => res.json());
  return (matches as any[]).flatMap((raw) => {
    const p = toPlace(raw);
    if (!p) return [];
    return [{
      id: p.id, pickId: p.id, name: p.name, fullName: p.fullName, country: p.country ?? "",
      countryCode: p.countryCode ?? "", addresstype: p.placeType ?? "", hackers: 0,
      // For the map, which shows where the pick lands (components/PickedPlace.tsx).
      ...(Number.isFinite(p.lat) && Number.isFinite(p.lon) ? { lat: p.lat, lon: p.lon } : {}),
      ...(p.wikidata ? { wikidata: p.wikidata } : {}),
    }];
  });
});

export const debouncedFetchCities = debounce(fetchCities, 300);

// The places already on meet.hn (app/places.json), fetched once per visit.
let knownPlaces: Promise<KnownPlace[]> | undefined;
export const loadKnownPlaces = () =>
  (knownPlaces ??= fetch("/places.json")
    .then((res) => {
      if (!res.ok) throw new Error(`places.json: ${res.status}`);
      return res.json() as Promise<KnownPlace[]>;
    })
    .catch(() => {
      knownPlaces = undefined; // a network error or an error status: try again on the next focus
      return [];
    }));
