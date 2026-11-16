"use client";

import { useRouter } from "next/navigation";
import {
  createContext,
  Fragment,
  startTransition,
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useOptimistic,
  useRef,
  useState,
} from "react";

import { cityPath } from "@/app/_lib/cityPath";
import { getFlagEmoji } from "@/app/_lib/flag";
import { MapCity } from "@/app/_lib/mapCity";
import {
  CountBar,
  InterestsBar,
  Separator,
  UserGrid,
} from "@/components/CityList";
import { PlaceSignUpRow } from "@/components/PlaceSignUp";

// A map click answers at once: the map moves, and if the city's page takes a
// moment, the column shows the page's frame from what the marker knows (name,
// country, count, community links): the flag, the count bar, the links, the
// Interests bar and a skeleton row per user, up to a screenful, laid out as
// the page's, until the page arrives. A page this CDN region hasn't served yet
// takes ~300-600 ms (it is fetched from iad1); a cached or prefetched one
// ~30-80 ms.
//
// The pending city is an optimistic value set in the same transition as
// router.push (the pattern in Next's interactive-apps guide), so React drops
// it in the render that shows the new page, or when the navigation is
// superseded. Direct visits are unaffected: the server renders no
// placeholder, so the full page is in the HTML.

// Show the placeholder only if the page hasn't arrived by then: cached and
// prefetched pages swap straight in, with no one-frame skeleton.
const SHOW_DELAY_MS = 120;
// Once shown, keep it this long, so a page that lands just after doesn't
// make it flicker.
const MIN_SHOWN_MS = 300;

// The pending city (read by the column, and by the map to tell where it is
// headed) and the function that sets it as it navigates.
const PendingContext = createContext<MapCity | null>(null);
const GoToCityContext = createContext<(city: MapCity) => void>(() => {});

export function PendingCityProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const router = useRouter();
  const [pending, setPending] = useOptimistic<MapCity | null>(null);
  const goToCity = useCallback(
    (city: MapCity) =>
      startTransition(() => {
        setPending(city);
        router.push(cityPath(city));
      }),
    [router, setPending],
  );
  return (
    <GoToCityContext value={goToCity}>
      <PendingContext value={pending}>{children}</PendingContext>
    </GoToCityContext>
  );
}

export const useGoToCity = () => use(GoToCityContext);
// The city a navigation is heading to, until its page shows.
export const usePendingCity = () => use(PendingContext);

// Wraps the page column.
export function PendingCity({
  header,
  children,
}: {
  header: React.ReactNode;
  children: React.ReactNode;
}) {
  const pending = use(PendingContext);
  // The placeholder on screen: since when, and for which city.
  const [shown, setShown] = useState<{ at: number; city: MapCity } | null>(
    null,
  );

  // A newer click while it is shown: show that city.
  if (pending && shown && shown.city !== pending)
    setShown({ ...shown, city: pending });

  useEffect(() => {
    if (pending) {
      if (shown) return;
      const timer = setTimeout(
        () => setShown({ at: performance.now(), city: pending }),
        SHOW_DELAY_MS,
      );
      return () => clearTimeout(timer);
    }
    if (!shown) return;
    const timer = setTimeout(
      () => setShown(null),
      Math.max(0, shown.at + MIN_SHOWN_MS - performance.now()),
    );
    return () => clearTimeout(timer);
  }, [pending, shown]);

  const city = shown?.city;
  // The new city opens at its top, however long its page takes. Next.js
  // scrolls to a page as it lands, but not to one that lands hidden behind
  // the placeholder: so start the placeholder at the top, where the page will
  // land. The page scrolls on phones, the column on desktop.
  const placeholderRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const placeholder = placeholderRef.current;
    if (!placeholder) return;
    for (let el = placeholder.parentElement; el; el = el.parentElement) {
      if (/auto|scroll/.test(getComputedStyle(el).overflowY)) el.scrollTop = 0;
    }
    window.scrollTo(0, 0);
  }, [city]);

  return (
    <>
      {city ? (
        <div ref={placeholderRef} className="flex flex-col gap-8">
          {header}
          <div aria-busy="true">
            {/* The page's heading, from the same stored names. */}
            <p className="text-3xl" aria-hidden>
              {getFlagEmoji(city.countryCode)}
            </p>
            {/* The page's own parts, so that it lands without moving them. */}
            <section>
              <CountBar
                hackers={city.hackers}
                place={
                  city.country ? `${city.name}, ${city.country}` : city.name
                }
              />
              <PlaceSignUpRow />
              {city.links ? (
                <CommunityLinksSkeleton links={city.links} />
              ) : null}
              <InterestsBar users={city.hackers} />
              <UserGrid>
                {Array.from(
                  { length: Math.min(city.hackers, MAX_ROWS) },
                  (_, i) => (
                    <SkeletonRow key={i} i={i} />
                  ),
                )}
              </UserGrid>
            </section>
          </div>
        </div>
      ) : null}
      {/* Kept mounted while hidden; `contents` keeps the column's flex gap. */}
      <div style={{ display: city ? "none" : "contents" }}>{children}</div>
    </>
  );
}

// The page's Community Links: its heading's row (28 px, as tall as the help
// button) and a line per link.
function CommunityLinksSkeleton({ links }: { links: number }) {
  return (
    <div className="mt-2" aria-hidden>
      <p className="flex h-7 items-center">
        <span className="h-4 w-36 rounded bg-gray-300/70 motion-safe:animate-pulse" />
      </p>
      {Array.from({ length: links }, (_, i) => (
        <p key={i} className="flex h-6 items-center">
          <span className="h-4 w-48 rounded bg-gray-300/70 motion-safe:animate-pulse" />
        </p>
      ))}
    </div>
  );
}

// Enough rows to fill the screen: rows below it can't move anything in view
// when the page lands, so a long list needn't be drawn in full.
const MAX_ROWS = 25;

// Usernames and socials vary in width and count: vary the skeleton's rows
// too (the same for every city), rather than draw a grid of equal bars.
const NAME_REM = [6.5, 8, 5, 9, 7, 5.5, 7.5, 6];
const ICONS = [2, 0, 1, 3, 1, 0, 2, 1, 0];

// One user row of the city page: username (24 px line) and social icons.
function SkeletonRow({ i }: { i: number }) {
  return (
    <Fragment>
      <p className="flex h-6 items-center" aria-hidden>
        <span
          className="h-4 rounded bg-gray-300/70 motion-safe:animate-pulse"
          style={{ width: `${NAME_REM[i % NAME_REM.length] ?? 6}rem` }}
        />
      </p>
      <div className="mt-0.5 flex gap-1.5" aria-hidden>
        {Array.from({ length: ICONS[i % ICONS.length] ?? 0 }, (_, j) => (
          <span
            key={j}
            className="h-5 w-5 rounded bg-gray-300/70 motion-safe:animate-pulse"
          />
        ))}
      </div>
      <Separator />
    </Fragment>
  );
}
