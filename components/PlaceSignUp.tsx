"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState, useSyncExternalStore } from "react";

import { getUser } from "@/app/_actions/getUser";
import { DbUser, FormCity } from "@/app/_db/schema";
import { ME_PARAM } from "@/app/_lib/landing";
import { MOVE_PARAM, MoveHere, PILL } from "@/components/MoveHere";
import {
  saveListedSignUpForm,
  savedUsername,
  signUpHref,
} from "@/components/signUpFormState";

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
//
// A sign-up or a move that just succeeded lands here with ?me=<username>
// (app/_lib/landing.ts). Once the lookup confirms that the saved username is
// listed here, the saved form is set to this place and their socials and
// interests as listed: the form then shows the link they now have, never the
// old place's (pasting that one back would move them back).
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
  const searchParams = useSearchParams();
  const moveOpen = searchParams.get(MOVE_PARAM) === "1";
  const [listed, setListed] = useState<{ username: string; user?: DbUser }>();

  // Kept past ?me (components/HighlightMe.tsx drops it right away) until the
  // lookup below confirms the landing.
  const me = searchParams.get(ME_PARAM);
  const [landedAs, setLandedAs] = useState(me);
  if (me && me !== landedAs) setLandedAs(me);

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

  useEffect(() => {
    const user = listed?.user;
    if (!username || landedAs?.toLowerCase() !== username.toLowerCase()) return;
    if (listed?.username !== username) return;
    if (user?.cityId !== place.id) return; // not (yet) confirmed: wait
    let current = true;
    // Loaded on demand: it decodes the HN about with `he`, which is heavy.
    import("@/app/_db/User.client").then(({ getClientUser }) => {
      if (!current) return;
      const c = getClientUser(user);
      saveListedSignUpForm(
        username,
        place,
        (c.socials ?? []).map((s) => [s.name, s.value]),
        c.tags ?? [],
      );
      setLandedAs(null);
    });
    return () => {
      current = false;
    };
  }, [landedAs, username, listed, place]);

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
