import { getCities } from "@/app/_actions/getCities";
import { MapCity, toMapCity } from "@/app/_lib/mapCity";
import MapContainerClient from "./MapContainerClient";
import MapError from "./MapError";
import { MapPreview } from "./MapPreview";

export default async function MapComponent() {
  // Without the city list, the same map shows, empty, with a note over it.
  let cities: MapCity[] | undefined;
  try {
    cities = (await getCities()).map(toMapCity);
  } catch {
    cities = undefined;
  }
  return (
    // Phones: pinned to the top, above the page (see app/globals.css for the
    // scroll offset and for typing in a form).
    <div className="map-pane relative w-full max-md:sticky max-md:top-0 max-md:z-10 max-md:order-first max-md:h-[var(--map-height)] md:h-full">
      <MapPreview />
      <MapContainerClient cities={cities ?? []} className="h-full w-full" />
      {cities ? null : <MapError />}
    </div>
  );
}
