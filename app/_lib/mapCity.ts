import { City } from "@/app/_db/schema";
import { cityGeo } from "@/app/_lib/geo";

// Only what the map reads. Every page embeds this list (the map is in the root
// layout), so full records (bbox, fullName, …) would weigh on every page.
// The country and the links' count are for the city's placeholder
// (components/PendingCity.tsx), so it shows the page's heading and keeps the
// links' room; `links` is how many community links the page lists, when any.
export type MapCity = Pick<
  City,
  "id" | "name" | "hackers" | "lat" | "lon" | "country" | "countryCode"
> & {
  links?: number;
};

export const toMapCity = ({
  id,
  name,
  hackers,
  lat,
  lon,
  country,
  countryCode,
  communityLinks,
}: City): MapCity => ({
  id,
  name,
  hackers,
  ...(lat === undefined || lon === undefined ? {} : { lat, lon }),
  ...(country === undefined ? {} : { country }),
  ...(countryCode === undefined ? {} : { countryCode }),
  ...(communityLinks?.length ? { links: communityLinks.length } : {}),
});

// The places' coordinates, as the map places their markers (placeZoom's
// list): a City or a MapCity, with its lat/lon or a legacy "lat,lon" id.
export function mapPlaces(cities: Parameters<typeof cityGeo>[0][]) {
  return cities.flatMap((c) => {
    const g = cityGeo(c);
    return g && Number.isFinite(g.lat) && Number.isFinite(g.lon)
      ? [{ lat: g.lat, lon: g.lon }]
      : [];
  });
}
