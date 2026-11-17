"use client";

import Link from "next/link";
import { useEffect, useState, useSyncExternalStore } from "react";

import { getUser } from "@/app/_actions/getUser";
import { savedUsername, signUpHref } from "@/components/signUpFormState";

// Beside a place page's flag: "Live here? Join", the same for everyone,
// except a saved username already listed on this page (nothing then). It opens
// the form with this place picked; when the saved username is listed on
// another page, the form also says where they are listed now and what moves
// them (&from=, components/SignUpForm.tsx). Decision 3, docs/adr/0002.
//
// The page is prerendered: the saved username is only known in the browser,
// and whether it is listed only from the server. Until then nothing shows; it
// sits in the flag's row, which it never makes taller, so nothing moves when
// it appears. No place name in it, so a long one never breaks it.
export function PlaceSignUp({ placeId }: { placeId: string }) {
  // null while prerendering and hydrating: the storage isn't read yet.
  const username = useSyncExternalStore(subscribeToStorage, savedUsername, () => null);
  const [listed, setListed] = useState<{ username: string; cityId?: string }>();
  useEffect(() => {
    if (!username) return;
    let current = true;
    getUser(username)
      .then((user) => current && setListed({ username, cityId: user?.cityId }))
      // Not known to be listed: offer to join, which also moves a listed
      // user (decision 4).
      .catch(() => current && setListed({ username }));
    return () => {
      current = false;
    };
  }, [username]);

  const known = username === "" || (username !== null && listed?.username === username);
  const cityId = username ? listed?.cityId : undefined;
  if (!known || cityId === placeId) return null;
  return (
    <Link
      href={signUpHref(placeId, cityId)}
      className="shrink-0 whitespace-nowrap rounded-full border border-[#e15b02] px-3 py-1 text-sm font-medium text-[#e15b02] hover:bg-[#e15b02]/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#e15b02]"
    >
      Live here? Join
    </Link>
  );
}

// Another tab saving the form updates this one too.
function subscribeToStorage(onChange: () => void) {
  window.addEventListener("storage", onChange);
  return () => window.removeEventListener("storage", onChange);
}
