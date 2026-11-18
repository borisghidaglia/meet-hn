"use client";

import { useSearchParams } from "next/navigation";
import { useEffect } from "react";

import { ME_PARAM } from "@/app/_lib/landing";

// After a sign-up or a move (app/_actions/addUser.tsx), the page opens with
// ?me=<username>: scroll to their row and highlight it for two seconds
// (app/globals.css), then drop the parameter so a reload or a shared link
// doesn't do it again.
export function HighlightMe() {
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
  return null;
}
