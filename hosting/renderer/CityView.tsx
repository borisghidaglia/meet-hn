// The city page's markup: app/(not-root)/city/[id]/[[...name]]/page.tsx,
// its JSX unchanged (keep the two in step), fed the page and its users instead of reading
// them (hosting/renderer/render.ts renders it, with the live components it imports).
import { Fragment, Suspense } from "react";
import { QuestionMarkCircledIcon } from "@radix-ui/react-icons";

import { City, ClientUser } from "@/app/_db/schema";
import { getFlagEmoji } from "@/app/_lib/flag";
import {
  CountBar,
  InterestsBar,
  Separator,
  UserGrid,
} from "@/components/CityList";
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

// "Paris, France", as the count bar names it.
const placeName = (city: City) =>
  city.country ? `${city.name}, ${city.country}` : city.name;

export function CityView({
  selectedCity,
  users,
  previewCity,
}: {
  selectedCity: City;
  users: ClientUser[];
  previewCity: Record<string, string>;
}) {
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
