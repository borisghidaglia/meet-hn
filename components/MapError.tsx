import { ExternalLink } from "@/components/ui/ExternalLink";

// Over the map (components/MapComponent.tsx) when the city list can't be read.
// Above Leaflet's tiles and markers, below its zoom buttons.
export default function MapError() {
  return (
    <div className="pointer-events-none absolute inset-0 z-[999] grid place-items-center">
      <div className="pointer-events-auto mx-5 flex max-w-sm flex-col gap-2 rounded-md bg-black/70 px-4 py-2 text-white shadow-2xl lg:mx-0">
        <p>Cities cannot be fetched right now.</p>
        <p>
          Please make{" "}
          <ExternalLink
            href="https://x.com/borisfyi"
            target="_blank"
            className="font-medium"
          >
            @borisfyi
          </ExternalLink>{" "}
          know on twitter, or by email at{" "}
          <span className="font-medium">hi@meet.hn</span>
        </p>
      </div>
    </div>
  );
}
