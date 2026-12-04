// POST /api/admin {action: "rebuild", cityId}: a city's data file rebuilt
// from the table and its page published, on demand (app/_hybrid/publish.ts).
// For the admin only, with ADMIN_SECRET.

import { publishCity } from "@/app/_hybrid/publish";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: Request) {
  const secret = process.env.ADMIN_SECRET;
  if (!secret || secret.length < 32 || req.headers.get("authorization") !== `Bearer ${secret}`) return new Response("Unauthorized", { status: 401 });
  const q = (await req.json().catch(() => null)) as { action?: string; cityId?: unknown } | null;
  if (q?.action !== "rebuild" || typeof q.cityId !== "string" || q.cityId.length > 200) return Response.json({ error: "bad request" }, { status: 400 });
  return Response.json(await publishCity(q.cityId, undefined, { rebuild: true, force: true }));
}
