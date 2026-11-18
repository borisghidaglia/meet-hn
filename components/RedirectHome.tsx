"use client";

import { redirect } from "next/navigation";

// app/not-found.tsx: on a first load the server answers with the redirect;
// after a client navigation the router follows it.
export function RedirectHome(): never {
  redirect("/");
}
