"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

import { ME_PARAM } from "@/app/_lib/landing";
import { PILL } from "@/components/MoveHere";
import {
  savedUsername,
  signUpHref,
  subscribeToSavedForm,
} from "@/components/signUpFormState";

// The visitor's own row on a place page, as far as this browser knows it.
//
// After a sign-up or a move (app/api/sign-up), the page opens with
// ?me=<username>: scroll to their row and highlight it for two seconds
// (app/globals.css), then drop the parameter so a reload or a shared link
// doesn't do it again.
//
// The row of the username the sign-up form saved, when it lists no socials,
// gets an "Add socials" link in their place: socials are added on the form
// (opened on this place, so it says "Save"), which is not obvious from here.
// The page is prerendered and the same for everyone: the link exists only in
// this browser, once the saved username is read.
export function HighlightMe({ placeId }: { placeId: string }) {
  const me = useSearchParams().get(ME_PARAM);
  useEffect(() => {
    if (!me) return;
    const row = document.querySelector<HTMLElement>(
      `[data-hn-user="${CSS.escape(me)}"]`,
    );
    if (row) {
      const reduce = window.matchMedia(
        "(prefers-reduced-motion: reduce)",
      ).matches;
      row.scrollIntoView({
        block: "center",
        behavior: reduce ? "auto" : "smooth",
      });
      row.dataset.highlight = "";
      // Not cleared on unmount: dropping the parameter re-runs this effect.
      setTimeout(() => delete row.dataset.highlight, 2000);
    }
    const url = new URL(window.location.href);
    url.searchParams.delete(ME_PARAM);
    window.history.replaceState(null, "", url);
  }, [me]);

  // null while prerendering and hydrating: the storage isn't read yet.
  const username = useSyncExternalStore(
    subscribeToSavedForm,
    savedUsername,
    () => null,
  );
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    // The rows are this page's markup, in the DOM once this page commits
    // (a render would still see the previous page's during a navigation).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSlot(username ? emptySocialsOf(username) : null);
  }, [username]);
  return slot
    ? createPortal(
        <Link href={signUpHref(placeId)} className={PILL}>
          Add socials
        </Link>,
        slot,
      )
    : null;
}

// The socials cell of `username`'s row when it shows none. HN usernames are
// matched as the form's lookups match them, ignoring case.
function emptySocialsOf(username: string): HTMLElement | null {
  const cell = document.querySelector<HTMLElement>(
    `[data-hn-user="${CSS.escape(username)}" i] [data-socials]`,
  );
  return cell && !cell.querySelector("a, li") ? cell : null;
}
