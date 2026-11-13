"use client";

import { createContext, use, useState } from "react";
import { flushSync } from "react-dom";

// Whether city pages show their users' interest tags. The state lives in the
// root layout, which isn't re-created on navigation, so the choice holds from
// city to city. The tags are in the server-rendered list either way: CSS shows
// them while this wrapper's data-interests is "on" (see the city page).
const InterestsContext = createContext<[boolean, (on: boolean) => void]>([
  false,
  () => {},
]);

export function InterestsProvider({ children }: { children: React.ReactNode }) {
  const [on, setOn] = useState(false);
  return (
    <InterestsContext value={[on, setOn]}>
      <div data-interests={on ? "on" : "off"} className="contents">
        {children}
      </div>
    </InterestsContext>
  );
}

// Disabled where nobody lists interests; it still shows the choice, which
// holds for the next city.
export function InterestsSwitch({ disabled = false }: { disabled?: boolean }) {
  const [on, setOn] = use(InterestsContext);
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      disabled={disabled}
      onClick={(e) => {
        // Tags appear (or go) under every user: keep the row at the top of the
        // list where it is, so the list grows below the reader's place rather
        // than pushing it away. Chrome and Firefox do this on their own
        // (scroll anchoring); Safari doesn't.
        const row = firstRowBelow(document.querySelector("[data-city-bar]"));
        const top = row?.getBoundingClientRect().top;
        flushSync(() => setOn(!on));
        if (row && top !== undefined) {
          const moved = row.getBoundingClientRect().top - top;
          if (moved) scrollerOf(row).scrollBy(0, moved);
        }
      }}
      className="-mr-1 flex min-h-11 shrink-0 items-center gap-2 rounded-md px-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#ff6600] disabled:opacity-40"
    >
      Interests
      <span
        aria-hidden
        className={`relative h-6 w-10 rounded-full transition-colors motion-reduce:transition-none ${on ? "bg-[#ff6600]" : "bg-gray-400"}`}
      >
        <span
          className={`absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform motion-reduce:transition-none ${on ? "translate-x-4" : ""}`}
        />
      </span>
    </button>
  );
}

// The first user row not hidden under the city's sticky count.
function firstRowBelow(bar: Element | null) {
  const bottom = bar?.getBoundingClientRect().bottom ?? 0;
  return [...document.querySelectorAll("[data-user-row]")].find(
    (row) => row.getBoundingClientRect().top >= bottom,
  );
}

// The page on phones, the column on desktop.
function scrollerOf(el: Element): Element | Window {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const { overflowY } = getComputedStyle(p);
    if (
      (overflowY === "auto" || overflowY === "scroll") &&
      p.scrollHeight > p.clientHeight
    ) {
      return p;
    }
  }
  return window;
}
