import { getCities } from "@/app/_actions/getCities";
import type { KnownPlace } from "@/app/_lib/placeSearch";

// meet.hn/places.json: every place with hackers, for the sign-up search
// (components/CitySelector.tsx), which loads it when the search box is first
// focused, so no other page carries it. Static and, like the sitemap, rebuilt
// in the background once a sign-up changes the city list (citiesChanged in
// app/_db/City.ts): no database read per visitor.
export const dynamic = "force-static";

export async function GET() {
  const places: KnownPlace[] = (await getCities()).map((c) => ({
    id: c.id,
    name: c.name,
    // Pages from the old typed flow (es-Barcelona) have no OSM label.
    fullName: c.fullName || [c.name, c.country].filter(Boolean).join(", "),
    hackers: c.hackers,
    ...(c.country ? { country: c.country } : {}),
    ...(c.countryCode ? { countryCode: c.countryCode } : {}),
    ...(c.placeType ? { placeType: c.placeType } : {}),
    ...(c.wikidata ? { wikidata: c.wikidata } : {}),
  }));
  return Response.json(places);
}
