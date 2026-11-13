import { City } from "@/app/_db/schema";

// Only what the map reads. Every page embeds this list (the map is in the root
// layout), so full records (bbox, fullName, …) would weigh on every page.
// `links`: how many community links the city's page lists, when any, so its
// placeholder (components/PendingCity.tsx) keeps their room.
export type MapCity = Pick<City, "id" | "name" | "hackers" | "lat" | "lon"> & {
  links?: number;
};

export const toMapCity = ({
  id,
  name,
  hackers,
  lat,
  lon,
  communityLinks,
}: City): MapCity => ({
  id,
  name,
  hackers,
  ...(lat === undefined || lon === undefined ? {} : { lat, lon }),
  ...(communityLinks?.length ? { links: communityLinks.length } : {}),
});
