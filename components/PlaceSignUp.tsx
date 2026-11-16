"use client";

import Link from "next/link";
import { useEffect, useState, useSyncExternalStore } from "react";

import { getUser } from "@/app/_actions/getUser";
import { cn } from "@/app/_lib/utils";
import { savedUsername, signUpHref } from "@/components/signUpFormState";
import { buttonVariants } from "@/components/ui/button";

// Under a place page's count: "Move here" when the username saved in the
// sign-up form is listed on meet.hn on another page, nothing when it is
// listed on this one, "Add yourself here" otherwise (none saved, or not
// listed: a form never submitted, a shared browser, a new device). Both open
// the form with this place picked. Decision 3, docs/adr/0002.
//
// The page is prerendered: the saved username is only known in the browser,
// and whether it is listed only from the server. Until then the row stays
// empty, at its full height (so is the page's placeholder's, components/
// PendingCity.tsx), so nothing below it moves when it fills in.
export function PlaceSignUp({ placeId }: { placeId: string }) {
  // null while prerendering and hydrating: the storage isn't read yet.
  const username = useSyncExternalStore(subscribeToStorage, savedUsername, () => null);
  const [listed, setListed] = useState<{ username: string; cityId?: string }>();
  useEffect(() => {
    if (!username) return;
    let current = true;
    getUser(username)
      .then((user) => current && setListed({ username, cityId: user?.cityId }))
      // Not known to be listed: offer to add them, which also moves a listed
      // user (decision 4).
      .catch(() => current && setListed({ username }));
    return () => {
      current = false;
    };
  }, [username]);

  const known =
    username === "" || (username !== null && listed?.username === username);
  const cityId = username ? listed?.cityId : undefined;
  return (
    <PlaceSignUpRow>
      {!known || cityId === placeId ? null : cityId ? (
        <Link href={signUpHref(placeId, cityId)} className={linkClass}>
          Move here
        </Link>
      ) : (
        <Link href={signUpHref(placeId)} className={linkClass}>
          Add yourself here
        </Link>
      )}
    </PlaceSignUpRow>
  );
}

// The row's fixed height, shared with the page's placeholder.
export function PlaceSignUpRow({ children }: { children?: React.ReactNode }) {
  return <div className="mt-1 flex h-11 items-center">{children}</div>;
}

const linkClass = cn(
  buttonVariants({ variant: "outline" }),
  "border-[#e15b02] bg-transparent text-[#e15b02] hover:bg-[#e15b02]/10 hover:text-[#e15b02] focus-visible:ring-[#e15b02]",
);

// Another tab saving the form updates this one too.
function subscribeToStorage(onChange: () => void) {
  window.addEventListener("storage", onChange);
  return () => window.removeEventListener("storage", onChange);
}
