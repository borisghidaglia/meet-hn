import { InterestsSwitch } from "@/components/Interests";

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

// On every city page, even where nobody lists interests (the switch is then
// disabled), so the placeholder can always draw it. The placeholder doesn't
// know how many list interests: `withInterests` undefined draws a bar there.
export function InterestsBar({
  withInterests,
  users,
}: {
  withInterests?: number;
  users: number;
}) {
  return (
    <div className="mt-2 flex items-center justify-between gap-4">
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
      <InterestsSwitch disabled={withInterests === 0} />
    </div>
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
