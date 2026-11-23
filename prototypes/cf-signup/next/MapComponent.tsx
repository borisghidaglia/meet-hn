import { preload } from "react-dom";

import MapFromFiles from "./MapFromFiles";
import { MapPreview } from "./MapPreview";

// Prototype only (scripts/build-ui.sh puts it in place of the live
// components/MapComponent.tsx): the same map pane, but the markers come from
// the map files (src/rows.ts) instead of every page's response, so a sign-up
// rewrites one small file rather than every page.
export default function MapComponent() {
  preload("/map/base.json", { as: "fetch", crossOrigin: "anonymous" });
  preload("/map/counts.json", { as: "fetch", crossOrigin: "anonymous" });
  return (
    // Phones: pinned to the top, above the page (see app/globals.css for the
    // scroll offset and for typing in a form).
    <div className="map-pane relative w-full max-md:sticky max-md:top-0 max-md:z-10 max-md:order-first max-md:h-[var(--map-height)] md:h-full">
      <MapPreview />
      <MapFromFiles className="h-full w-full" />
    </div>
  );
}
