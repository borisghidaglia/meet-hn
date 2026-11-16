import { VercelToolbar } from "@vercel/toolbar/next";
import type { Metadata } from "next";
import { Inter } from "next/font/google";
import { preconnect } from "react-dom";

import { GoogleAnalytics } from "@/components/GoogleAnalytics";
import Header from "@/components/Header";
import { InterestsProvider } from "@/components/Interests";
import MapComponent from "@/components/MapComponent";
import { PendingCity, PendingCityProvider } from "@/components/PendingCity";
import { PickedPlaceProvider } from "@/components/PickedPlace";
import { SITE_URL, siteOpenGraph } from "@/app/_lib/site";

import "./globals.css";

const inter = Inter({ subsets: ["latin"] });

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: "meet.hn",
  description: "Meet the Hacker News community in your city",
  // No url: the home page and the city pages each give their own.
  openGraph: siteOpenGraph,
};

export const dynamic = "error";

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const shouldInjectToolbar = process.env.NODE_ENV === "development";
  // The mobile LCP element is a map tile: open its connection while the
  // page's JS is still downloading rather than once Leaflet asks for tiles.
  preconnect("https://tile.openstreetmap.org");

  return (
    <html lang="en">
      <body className={`bg-[#f6f6ef] ${inter.className}`}>
        {/* Phones: the map stays at the top of the screen and the page scrolls
            under it (MapComponent), so navigating never moves the map. Back
            and forward restore the page's scroll, except for a page left
            through a marker's placeholder (components/PendingCity.tsx): it
            scrolls to the top before the URL changes, so going back opens
            that page at its top. Desktop:
            the page scrolls in its own column, next to the map. The column
            has no overflow clip on phones: in it, iOS Safari moves the city's
            sticky count from the main thread, so it jitters while scrolling
            (main clips instead). */}
        <main className="grid overflow-x-clip md:h-dvh md:grid-cols-[max-content,1fr] md:overflow-hidden">
          <PendingCityProvider>
            <PickedPlaceProvider>
              <div className="flex flex-col gap-8 p-5 md:w-[512px] md:overflow-x-hidden md:overflow-y-scroll">
                <InterestsProvider>
                  <PendingCity header={<Header />}>{children}</PendingCity>
                </InterestsProvider>
              </div>
              <MapComponent />
            </PickedPlaceProvider>
          </PendingCityProvider>
        </main>
        {shouldInjectToolbar && <VercelToolbar />}
      </body>
      <GoogleAnalytics gaId="G-DWDYDS8TCD" />
    </html>
  );
}
