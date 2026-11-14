import { InfoCircledIcon } from "@radix-ui/react-icons";
import Link from "next/link";

import { InterestsSwitch } from "@/components/Interests";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

// The parts of a city page's list that its placeholder (components/
// PendingCity.tsx) shows too: shared, so the placeholder lands exactly where
// the page will.

// The count stays in view (below the map on phones) until the list ends: put
// it in the <section> holding the list.
export function CountBar({
  hackers,
  place,
}: {
  hackers: number;
  place: string;
}) {
  return (
    <p
      data-city-bar
      className="sticky top-[calc(var(--map-height)-1px)] z-[5] -mx-5 bg-[#f6f6ef] px-5 py-2 md:-top-5"
    >
      <span className="mr-2 text-xl font-semibold">{hackers}</span>
      {hackers > 1 ? "hackers" : "hacker"} in {place}
    </p>
  );
}

// On every city page, so the placeholder can always draw it at the same
// height (44 px, the switch's). The placeholder doesn't know how many list
// interests: `withInterests` undefined draws a bar there. Where nobody lists
// any, a sentence and an (i) that says how to add yours replace the switch.
export function InterestsBar({
  withInterests,
  users,
}: {
  withInterests?: number;
  users: number;
}) {
  return (
    <div className="mt-2 flex min-h-11 items-center justify-between gap-4">
      {withInterests === 0 ? (
        <p className="flex items-center text-sm text-gray-600">
          No one here lists interests yet
          <InterestsInfo />
        </p>
      ) : (
        <>
          <p className="text-sm text-gray-600">
            {withInterests === undefined ? (
              <span
                aria-hidden
                className="inline-block h-3.5 w-5 rounded bg-gray-300/70 align-middle motion-safe:animate-pulse"
              />
            ) : (
              withInterests
            )}{" "}
            of {users} with interests
          </p>
          <InterestsSwitch />
        </>
      )}
    </div>
  );
}

// Opens on a click or a tap, so it works on phones too.
function InterestsInfo() {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="About interests"
          className="-my-2 flex h-11 w-11 items-center justify-center rounded-md text-gray-500 hover:text-gray-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#ff6600]"
        >
          <InfoCircledIcon className="h-4 w-4" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="center"
        side="bottom"
        avoidCollisions={true}
        className="bg-[#fefef8] px-3 py-2"
      >
        <p className="text-sm">
          Interests are topics people add to their entry, like Rust or climbing.
          To add yours, pick them under &ldquo;Add Tags&rdquo; in the{" "}
          <Link href="/" className="font-medium underline underline-offset-2">
            sign-up form
          </Link>
          . Already listed? Submitting the form again updates your entry.
        </p>
      </PopoverContent>
    </Popover>
  );
}

// Two columns (username, socials), a line above the first row and below each.
export function UserGrid({ children }: { children: React.ReactNode }) {
  return (
    <div className="mt-3 grid grid-cols-[max-content,1fr] gap-x-12 gap-y-1">
      <Separator />
      {children}
    </div>
  );
}

export const Separator = () => (
  <div className="col-span-full h-px bg-gray-300" />
);
