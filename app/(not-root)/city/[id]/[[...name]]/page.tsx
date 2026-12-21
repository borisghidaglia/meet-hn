import type { Metadata } from "next";
import { notFound, permanentRedirect, redirect } from "next/navigation";
import { Fragment, Suspense } from "react";
import { QuestionMarkCircledIcon } from "@radix-ui/react-icons";

import { getCities, getCity } from "@/app/_db/City";
import { City, ClientUser } from "@/app/_db/schema";
import { getRedirect } from "@/app/_db/Place";
import { getUsers } from "@/app/_db/User";
import { getClientUser } from "@/app/_db/User.client";
import { cityGeo } from "@/app/_lib/geo";
import { cityPath, citySlug } from "@/app/_lib/cityPath";
import { mapPlaces } from "@/app/_lib/mapCity";
import { getFlagEmoji } from "@/app/_lib/flag";
import { siteOpenGraph } from "@/app/_lib/site";
import {
  CountBar,
  InterestsBar,
  Separator,
  UserGrid,
} from "@/components/CityList";
import {
  MAP_PREVIEW_CITY_ATTR,
  parseAtParam,
  placeZoom,
} from "@/app/_lib/mapView";
import { HighlightMe } from "@/components/HighlightMe";
import { PlaceSignUp } from "@/components/PlaceSignUp";
import { Socials } from "@/components/Socials";
import { Tag } from "@/components/Tags";
import { ExternalLink } from "@/components/ui/ExternalLink";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

const TEMPLATE_PAGES = ["N11212641962", "N2094662089", "R2833528", "R1544956", "R7902476"];

export async function generateStaticParams() {
  const cities: City[] = await getCities();

  // Only a few pages: the deploy renders every city page from its data file
  // (hosting/deploy.ts), with the template taken from these (the first, then
  // pages that between them use every client module: hosting/renderer/ui-assets.ts
  // checks each is there). A full prerender would read every city from the
  // table at once and take its read capacity from the sign-ups.
  // Only the URL the site links to (lib/cityPath.ts).
  return cities.filter((city) => TEMPLATE_PAGES.includes(city.id)).map((city) => ({
    id: city.id,
    name: citySlug(city.name) ? [citySlug(city.name)] : [],
  }));
}

const isEmpty = (city: City) => (city.hackers ?? 0) <= 0;
// The map at a place: /?at=lat,lon (components/MapContainer.tsx), or the
// plain map for a page without coordinates.
const mapAt = (city: City) => {
  const g = cityGeo(city);
  return g && Number.isFinite(g.lat) && Number.isFinite(g.lon)
    ? `/?at=${g.lat},${g.lon}`
    : "/";
};

// "Paris, France", as the count bar names it.
const placeName = (city: City) =>
  city.country ? `${city.name}, ${city.country}` : city.name;

// Each city's own title and description in search results and shared links,
// and its one URL as canonical and og:url (a bare id or an old name redirects
// there anyway). Redirected and unknown ids get none: they render no page.
export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const city = await getCity(decode((await params).id));
  if (city === undefined) return {};
  const place = placeName(city);
  // The city first, as people search for it: "Paris, France · meet.hn".
  const title = `${place} · meet.hn`;
  const description =
    city.hackers === 1
      ? `Meet the 1 hacker in ${place}: their profile and socials.`
      : `Meet the ${city.hackers} hackers in ${place}: their profiles and socials.`;
  return {
    title,
    description,
    alternates: { canonical: cityPath(city) },
    // A shared link shows the city, and points to it, on the site's card.
    openGraph: { ...siteOpenGraph, url: cityPath(city), title, description },
  };
}

export default async function CityPage({
  params,
}: {
  params: Promise<{ id: string; name?: string[] }>;
}) {
  const { id, name } = await params;
  const selectedCity = await getCity(decode(id));
  if (selectedCity === undefined) {
    // Merged or re-keyed page: old links (pasted in HN profiles) keep
    // working, in one hop to the page's own URL (or the map, if it's empty).
    const to = await getRedirect(decode(id));
    const target = to === undefined ? undefined : await getCity(to);
    if (target) {
      if (isEmpty(target)) redirect(mapAt(target));
      permanentRedirect(cityPath(target));
    }
    // An old coordinate id ("lat,lon") no page covers: the map at that spot.
    const at = parseAtParam(decode(id));
    if (at) redirect(`/?at=${at.lat},${at.lon}`);
    return notFound();
  }
  // Nobody here (any more): the map, centred on the place. Temporary, since
  // the page comes back with the next sign-up (docs/adr/0002 decision 6).
  if (isEmpty(selectedCity)) redirect(mapAt(selectedCity));
  // A bare id, or an old or misspelled name.
  if ((name ?? []).map(decode).join("/") !== citySlug(selectedCity.name)) {
    permanentRedirect(cityPath(selectedCity));
  }

  // Read by the map preview (components/MapPreview.tsx) so it opens on this
  // city, at its zoom, as the map does (components/MapContainer.tsx: the
  // same zoom from the same list).
  const geo = cityGeo(selectedCity);
  const cities = await getCities(); // the map's list (components/MapComponent.tsx)
  const previewCity =
    geo && Number.isFinite(geo.lat) && Number.isFinite(geo.lon)
      ? {
          [MAP_PREVIEW_CITY_ATTR]: `${geo.lat},${geo.lon},${placeZoom(geo, mapPlaces(cities))}`,
        }
      : {};

  const users = (await getUsers(selectedCity.id)).map(getClientUser);
  const withInterests = users.filter((u) => u.tags?.length).length;

  return (
    <div {...previewCity}>
      <div className="flex items-center justify-between gap-3">
        <p className="text-3xl">{getFlagEmoji(selectedCity.countryCode)}</p>
        <PlaceSignUp
          place={{
            id: selectedCity.id,
            name: selectedCity.name,
            fullName: selectedCity.fullName,
            country: selectedCity.country,
            countryCode: selectedCity.countryCode,
            hackers: selectedCity.hackers,
          }}
        />
      </div>
      <section>
        <CountBar
          hackers={selectedCity.hackers}
          place={placeName(selectedCity)}
        />
        {selectedCity.communityLinks === undefined ? null : (
          <>
            <div className="mt-2 flex items-center gap-2">
              <p className="font-semibold">Community Links</p>
              <Popover>
                <PopoverTrigger asChild>
                  <button className="p-1">
                    <QuestionMarkCircledIcon className="h-5 w-5" />
                  </button>
                </PopoverTrigger>
                <PopoverContent
                  align="center"
                  side="right"
                  avoidCollisions={true}
                  className="bg-[#fefef8] px-2 py-1.5"
                >
                  <p className="text-sm">
                    Want to list your link here? Send an email to{" "}
                    <span className="font-medium">community@meet.hn</span>
                  </p>
                </PopoverContent>
              </Popover>
            </div>
            <ul className="list-inside">
              {selectedCity.communityLinks.map((cl) => (
                <li key={cl.link}>
                  →{" "}
                  <ExternalLink href={cl.link} rel="nofollow">
                    {cl.name}
                  </ExternalLink>
                </li>
              ))}
            </ul>
          </>
        )}
        <InterestsBar withInterests={withInterests} users={users.length} />
        <UserTable users={users} />
        <Suspense fallback={null}>
          <HighlightMe placeId={selectedCity.id} />
        </Suspense>
      </section>
    </div>
  );
}

function UserTable({ users }: { users: ClientUser[] }) {
  return (
    <UserGrid>
      {users.map((clientUser) => {
        const isClientUserRegisterToAtHn =
          clientUser.socials?.find((s) => s.name === "at.hn") !== undefined;

        return (
          <Fragment key={clientUser.username}>
            {/* One row (components/HighlightMe.tsx finds it), on the
                list's columns. */}
            <div
              data-hn-user={clientUser.username}
              className="col-span-full grid grid-cols-subgrid gap-y-1"
            >
              <p>
                <ExternalLink
                  href={
                    isClientUserRegisterToAtHn
                      ? `https://${clientUser.username}.at.hn`
                      : `https://news.ycombinator.com/user?id=${clientUser.username}`
                  }
                  className="font-medium"
                  rel="ugc nofollow"
                >
                  {clientUser.username}
                </ExternalLink>
              </p>
              {/* HighlightMe offers "Add socials" here on the visitor's
                  own row when it lists none. */}
              <div className="mt-0.5" data-socials="">
                {clientUser.socials ? (
                  <Socials
                    socials={clientUser.socials.filter(
                      (s) => s.name !== "at.hn",
                    )}
                  />
                ) : null}
              </div>
              {clientUser.tags?.length ? (
                // Shown by the Interests switch (app/globals.css).
                <div className="user-tags col-span-full my-1 flex-wrap gap-1 text-sm">
                  {clientUser.tags.map((tag) => (
                    <Tag key={tag}>{tag}</Tag>
                  ))}
                </div>
              ) : null}
            </div>
            <Separator />
          </Fragment>
        );
      })}
    </UserGrid>
  );
}

// Params can arrive percent-encoded (é as %C3%A9).
function decode(s: string) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
