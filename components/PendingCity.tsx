"use client";

import { useRouter } from "next/navigation";
import {
  createContext,
  startTransition,
  use,
  useCallback,
  useEffect,
  useOptimistic,
  useRef,
  useState,
} from "react";

import { cityPath } from "@/app/_lib/cityPath";
import { MapCity } from "@/app/_lib/mapCity";

// A map click answers at once: the map moves, and if the city's page takes a
// moment, the column shows the city's name and count (from the marker) with a
// skeleton for its user list until the page arrives. A page this CDN region
// hasn't served yet takes ~300-600 ms (it is fetched from iad1); a cached or
// prefetched one ~30-80 ms.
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

// Two contexts so the map, which only navigates, doesn't re-render with the
// placeholder.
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

// Wraps the page column.
export function PendingCity({
  header,
  children,
}: {
  header: React.ReactNode;
  children: React.ReactNode;
}) {
  const pending = use(PendingContext);
  // The placeholder on screen: since when, for which city, and the height of
  // the page it stands in for.
  const [shown, setShown] = useState<{
    at: number;
    city: MapCity;
    height: number;
  } | null>(null);
  const pageRef = useRef<HTMLDivElement>(null);

  // A newer click while it is shown: show that city.
  if (pending && shown && shown.city !== pending)
    setShown({ ...shown, city: pending });

  useEffect(() => {
    if (pending) {
      if (shown) return;
      const timer = setTimeout(() => {
        // On phones the map sits below the column: keep the column's height,
        // so the map doesn't jump under the finger, then once more when the
        // page arrives.
        const column = pageRef.current?.parentElement;
        const style = column && getComputedStyle(column);
        const height = style
          ? column.scrollHeight -
            parseFloat(style.paddingTop) -
            parseFloat(style.paddingBottom)
          : 0;
        setShown({ at: performance.now(), city: pending, height });
      }, SHOW_DELAY_MS);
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
  return (
    <>
      {city ? (
        <div
          className="flex flex-col gap-8 max-md:min-h-[var(--page-height)]"
          style={
            { "--page-height": `${shown.height}px` } as React.CSSProperties
          }
        >
          {header}
          <div aria-busy="true">
            {/* The flag's line on the city page. */}
            <p className="text-3xl" aria-hidden>
              &nbsp;
            </p>
            <p>
              <span className="mr-2 text-xl font-semibold">{city.hackers}</span>
              {city.hackers > 1 ? "hackers" : "hacker"} in {city.name}
            </p>
            <div className="mt-4 grid gap-3" aria-hidden>
              {Array.from({ length: Math.min(city.hackers, 6) }, (_, i) => (
                <div
                  key={i}
                  className="h-4 w-40 animate-pulse rounded bg-gray-300/60"
                />
              ))}
            </div>
          </div>
        </div>
      ) : null}
      {/* Kept mounted while hidden; `contents` keeps the column's flex gap. */}
      <div ref={pageRef} style={{ display: city ? "none" : "contents" }}>
        {children}
      </div>
    </>
  );
}
