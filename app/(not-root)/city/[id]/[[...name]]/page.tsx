import type { Metadata } from "next";
import { notFound, permanentRedirect, redirect } from "next/navigation";
import { Fragment } from "react";
import { QuestionMarkCircledIcon } from "@radix-ui/react-icons";

import { getCities } from "@/app/_actions/getCities";
import { getCity } from "@/app/_actions/getCity";
import { City, ClientUser } from "@/app/_db/schema";
import { getRedirect } from "@/app/_db/Place";
import { getUsers } from "@/app/_db/User";
import { cityGeo, GeoPlace, NEARBY_KM, placeLists } from "@/app/_lib/nearby";
import { getClientUser } from "@/app/_db/User.client";
import { cityPath, citySlug } from "@/app/_lib/cityPath";
import { getFlagEmoji } from "@/app/_lib/flag";
import { siteOpenGraph } from "@/app/_lib/site";
import {
  CountBar,
  InterestsBar,
  Separator,
  UserGrid,
} from "@/components/CityList";
import { MAP_PREVIEW_CITY_ATTR, parseAtParam } from "@/app/_lib/mapView";
import { PlaceSignUp } from "@/components/PlaceSignUp";
import { Socials } from "@/components/Socials";
import { Tag } from "@/components/Tags";
import { ExternalLink } from "@/components/ui/ExternalLink";
import Link from "next/link";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

export async function generateStaticParams() {
  const cities: City[] = await getCities();

  // Only the URL the site links to (lib/cityPath.ts); the other forms are
  // redirects, rendered on their first visit.
  return cities.map((city) => ({
    id: city.id,
    name: citySlug(city.name) ? [citySlug(city.name)] : [],
  }));
}

const isEmpty = (city: City) => (city.hackers ?? 0) <= 0;
// The map at a place: /?at=lat,lon (components/MapContainer.tsx), or the
// plain map for a page without coordinates.
const mapAt = (city: City) => {
  const g = cityGeo(city);
  return g && Number.isFinite(g.lat) && Number.isFinite(g.lon) ? `/?at=${g.lat},${g.lon}` : "/";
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
  // city, as the map does.
  const geo = cityGeo(selectedCity);
  const previewCity =
    geo && Number.isFinite(geo.lat) && Number.isFinite(geo.lon)
      ? { [MAP_PREVIEW_CITY_ATTR]: `${geo.lat},${geo.lon}` }
      : {};

  const users = (await getUsers(selectedCity.id)).map(getClientUser);
  const withInterests = users.filter((u) => u.tags?.length).length;

  return (
    <div {...previewCity}>
      <p className="text-3xl">{getFlagEmoji(selectedCity.countryCode)}</p>
      <section>
        <CountBar
          hackers={selectedCity.hackers}
          place={placeName(selectedCity)}
        />
        <PlaceSignUp placeId={selectedCity.id} />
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
                  → <ExternalLink href={cl.link}>{cl.name}</ExternalLink>
                </li>
              ))}
            </ul>
          </>
        )}
        <InterestsBar withInterests={withInterests} users={users.length} />
        <UserTable users={users} />
      </section>
      <NearbySection city={selectedCity} />
    </div>
  );
}

const MAX_NEARBY = 12;

async function NearbySection({ city }: { city: City }) {
  const self = cityGeo(city);
  if (self === null) return null;
  const places = (await getCities())
    .map(cityGeo)
    .filter((p): p is GeoPlace => p !== null);
  const lists = placeLists(self, places);
  const { partOf } = lists;

  const label = (p: GeoPlace) => (
    <Link href={cityPath({ id: p.id, name: p.name })} className="underline">
      {p.name || "Unnamed place"}
    </Link>
  );
  const hackers = (n: number) => (n > 1 ? "hackers" : "hacker");
  const item = (p: GeoPlace, extra?: string) => (
    <li key={p.id}>
      → {label(p)}{" "}
      <span className="text-gray-500">
        · {p.hackers}
        {extra ? ` · ${extra}` : ""}
      </span>
    </li>
  );

  const main =
    lists.kind === "inside" ? (
      <>
        <p>
          <span className="mr-2 text-xl font-semibold">{lists.hackers}</span>
          more {hackers(lists.hackers)} in {lists.places}{" "}
          {lists.places > 1 ? "places" : "place"} inside {city.name}
        </p>
        {lists.groups.map((g) =>
          g.area === null ? (
            <ul key="all" className="mt-1 list-inside">
              {g.places.map((p) => item(p))}
            </ul>
          ) : (
            <div key={g.area.id} className="mt-3">
              <p className="font-semibold">
                {g.area.name}{" "}
                <span className="font-normal text-gray-500">· {g.hackers}</span>
              </p>
              <ul className="list-inside">{g.places.map((p) => item(p))}</ul>
            </div>
          ),
        )}
      </>
    ) : lists.near.length > 0 ? (
      <>
        <p>
          <span className="mr-2 text-xl font-semibold">{lists.hackers}</span>
          more {hackers(lists.hackers)} within {NEARBY_KM} km
        </p>
        <ul className="mt-1 list-inside">
          {lists.near
            .slice(0, MAX_NEARBY)
            .map(({ place, km }) => item(place, `${km < 1 ? "<1" : Math.round(km)} km`))}
        </ul>
        {lists.near.length > MAX_NEARBY ? (
          <p className="text-gray-500">
            and {lists.near.length - MAX_NEARBY} more places
          </p>
        ) : null}
      </>
    ) : null;

  if (main === null && partOf.length === 0) return null;
  return (
    <section className="mt-8">
      {main}
      {partOf.length > 0 ? (
        <>
          <p className="mt-4 font-semibold">Part of</p>
          <ul className="mt-1 list-inside">{partOf.map((p) => item(p))}</ul>
        </>
      ) : null}
    </section>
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
            <p>
              <ExternalLink
                href={
                  isClientUserRegisterToAtHn
                    ? `https://${clientUser.username}.at.hn`
                    : `https://news.ycombinator.com/user?id=${clientUser.username}`
                }
                className="font-medium"
              >
                {clientUser.username}
              </ExternalLink>
            </p>
            <div className="mt-0.5">
              {clientUser.socials ? (
                <Socials
                  socials={clientUser.socials.filter((s) => s.name !== "at.hn")}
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
