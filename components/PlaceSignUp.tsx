"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState, useSyncExternalStore } from "react";

import { getUser } from "@/app/_actions/getUser";
import { DbUser, FormCity } from "@/app/_db/schema";
import { MOVE_PARAM, MoveHere, PILL } from "@/components/MoveHere";
import { savedUsername, signUpHref } from "@/components/signUpFormState";

// Beside a place page's flag: "Live here? Join". Decision 3, docs/adr/0002:
// - no saved username, or one not listed anywhere: it opens the sign-up form
//   with this place picked;
// - a saved username listed on another page: it opens the move panel right
//   here (components/MoveHere.tsx);
// - a saved username listed on this page: nothing (the form edits socials).
//
// The page is prerendered: the saved username is only known in the browser,
// and whether it is listed only from the server. Until then nothing shows; it
// sits in the flag's row, which it never makes taller, so nothing moves when
// it appears. No place name in it, so a long one never breaks it.
export function PlaceSignUp({ place }: { place: FormCity }) {
  // The URL is only read in the browser (the page is prerendered).
  return (
    <Suspense fallback={null}>
      <PlaceSignUpClient place={place} />
    </Suspense>
  );
}

function PlaceSignUpClient({ place }: { place: FormCity }) {
  // null while prerendering and hydrating: the storage isn't read yet.
  const username = useSyncExternalStore(subscribeToStorage, savedUsername, () => null);
  const moveOpen = useSearchParams().get(MOVE_PARAM) === "1";
  const [listed, setListed] = useState<{ username: string; user?: DbUser }>();

  // Looked up again when the move panel closes: a move that just succeeded
  // lands here, without ?move, and the pill must go.
  const [wasOpen, setWasOpen] = useState(moveOpen);
  const [lookups, setLookups] = useState(0);
  if (wasOpen !== moveOpen) {
    setWasOpen(moveOpen);
    if (!moveOpen) setLookups((n) => n + 1);
  }

  useEffect(() => {
    if (!username) return;
    let current = true;
    getUser(username)
      .then((user) => current && setListed({ username, user }))
      // Not known to be listed: offer to join, which also moves a listed
      // user (decision 4).
      .catch(() => current && setListed({ username }));
    return () => {
      current = false;
    };
  }, [username, lookups]);

  const known = username === "" || (username !== null && listed?.username === username);
  const user = username ? listed?.user : undefined;
  if (!known || user?.cityId === place.id) return null;
  if (user?.cityId) return <MoveHere place={place} user={user} open={moveOpen} />;
  return (
    <Link href={signUpHref(place.id)} className={PILL}>
      Live here? Join
    </Link>
  );
}

// Another tab saving the form updates this one too.
function subscribeToStorage(onChange: () => void) {
  window.addEventListener("storage", onChange);
  return () => window.removeEventListener("storage", onChange);
}
