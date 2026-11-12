import { City } from "@/app/_db/schema";

// Only what the map reads. Every page embeds this list (the map is in the root
// layout), so full records (bbox, fullName, …) would weigh on every page.
// `interests`: how many of its users list interests, when any (the city
// page's placeholder, components/PendingCity.tsx).
export type MapCity = Pick<City, "id" | "name" | "hackers" | "lat" | "lon"> & {
  interests?: number;
};

export const toMapCity = (
  { id, name, hackers, lat, lon }: City,
  interests?: number,
): MapCity => ({
  id,
  name,
  hackers,
  ...(lat === undefined || lon === undefined ? {} : { lat, lon }),
  ...(interests ? { interests } : {}),
});
