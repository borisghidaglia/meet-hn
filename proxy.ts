import { NextResponse } from "next/server";

// The site is served by Cloudflare (R2): this app answers /api/* only. Its
// pages are never rendered here (the sign-up renders a city's files itself,
// app/_hybrid/publish.ts), so a visitor reaching the Vercel URL can't spend
// renders.
export function proxy() {
  return new NextResponse("Not here: meet.hn is at https://meet.hn", { status: 404, headers: { "x-robots-tag": "noindex", "cache-control": "no-store" } });
}

export const config = { matcher: ["/((?!api/).*)"] };
