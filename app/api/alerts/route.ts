// POST /api/alerts: the end of an alert window. The writer Worker's Durable
// Object alarm (hosting/writer/edge.ts) calls it with the shared secret; it sends what
// waits, or says when to call again (app/_hybrid/alerts.ts).

import { flushOrWait } from "@/app/_hybrid/alerts";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const secret = process.env.ALERTS_SECRET;
  if (!secret || secret.length < 32 || req.headers.get("authorization") !== `Bearer ${secret}`) return new Response("Unauthorized", { status: 401 });
  return Response.json(await flushOrWait());
}
