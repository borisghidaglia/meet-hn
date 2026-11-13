import type { MetadataRoute } from "next";

import { getCities } from "@/app/_actions/getCities";
import { cityPath } from "@/app/_lib/cityPath";
import { SITE_URL } from "@/app/_lib/site";

// meet.hn/sitemap.xml: the home page and every city page at its one URL
// (app/_lib/cityPath.ts). Search engines don't follow the map's markers, so
// this is how they find the cities. It comes from the cached city list (no
// database read of its own) and, like the pages, is rebuilt in the background
// once a sign-up changes that list (citiesChanged in app/_db/City.ts).
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const cities = await getCities();
  return [
    { url: SITE_URL },
    ...cities.map((city) => ({ url: SITE_URL + cityPath(city) })),
  ];
}
