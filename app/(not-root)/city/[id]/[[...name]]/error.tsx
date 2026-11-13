"use client";

import { ExternalLink } from "@/components/ui/ExternalLink";

// A city page whose own reads (the city, its users) failed: said in the
// column, under the site's header, while the map stays pinned as it is. The
// failure isn't cached: the page is served or rendered afresh on the next
// visit, and "Try again" fetches it again now. Worded as the map's own note
// (components/MapError.tsx).
export default function CityError({ retry }: { retry: () => void }) {
  return (
    <div className="flex flex-col items-start gap-2">
      <p>This city cannot be loaded right now.</p>
      <button
        type="button"
        onClick={() => retry()}
        className="font-medium underline underline-offset-2"
      >
        Try again
      </button>
      <p>
        If it keeps failing, please make{" "}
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
  );
}
