import { getCities } from "@/app/_actions/getCities";
import { getInterestCounts } from "@/app/_db/User";
import { MapCity, toMapCity } from "@/app/_lib/mapCity";
import MapContainerClient from "./MapContainerClient";
import MapError from "./MapError";
import { MapPreview } from "./MapPreview";

export default async function MapComponent() {
  let cities: MapCity[];
  try {
    const [all, interests] = await Promise.all([
      getCities(),
      // Only for the placeholder: the map works without it.
      getInterestCounts().catch(() => ({}) as Record<string, number>),
    ]);
    cities = all.map((city) => toMapCity(city, interests[city.id]));
  } catch (error) {
    return <MapError />;
  }
  return (
    // Phones: pinned to the top, above the page (see app/globals.css for the
    // scroll offset and for typing in a form).
    <div className="map-pane relative w-full max-md:sticky max-md:top-0 max-md:z-10 max-md:order-first max-md:h-[var(--map-height)] md:h-full">
      <MapPreview />
      <MapContainerClient cities={cities} className="h-full w-full" />
    </div>
  );
}
