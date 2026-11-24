import { NextResponse, type NextRequest } from "next/server";

// The site is served by Cloudflare (R2). This app answers /api/* to anyone,
// and its pages only to its own sign-up (app/_hybrid/redo.ts renders them
// with the secret): a visitor reaching the Vercel URL can't spend renders.
export function proxy(req: NextRequest) {
  if (process.env.RENDER_SECRET && req.headers.get("x-render-secret") === process.env.RENDER_SECRET) return NextResponse.next();
  return new NextResponse("Not here: meet.hn is at https://meet.hn", { status: 404, headers: { "x-robots-tag": "noindex", "cache-control": "no-store" } });
}

export const config = { matcher: ["/((?!api/).*)"] };
