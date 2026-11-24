// POST /api/lookup: the form's three lookups, as the live server actions
// (app/_actions/getUser.ts, getCity.ts, resolvePick.ts) answer them.
//   {kind: "user", username} → the user row or null
//   {kind: "city", cityId}   → the page row or null
//   {kind: "pick", pickId}   → the page this pick lands on (resolvePick) or null
// No HN check here (nothing is written), so the rate-limit rule on /api/*
// covers these too: "pick" can call Nominatim (hybrid/DESIGN.md).

import { after } from "next/server";

import { resolvePick } from "@/app/_actions/resolvePick";
import { getCity } from "@/app/_db/City";
import { getUser } from "@/app/_db/User";
import { readJson, reply } from "@/app/_hybrid/http";
import { isOsmBusy } from "@/app/_hybrid/osm";
import { maybeRedoStale } from "@/app/_hybrid/redo";

export const dynamic = "force-dynamic";

const short = (s: unknown): s is string => typeof s === "string" && s.length > 0 && s.length <= 200;

export async function POST(req: Request) {
  after(maybeRedoStale);
  const q = await readJson<{ kind?: string; username?: unknown; cityId?: unknown; pickId?: unknown }>(req);
  if (q?.kind === "user" && short(q.username)) return reply((await getUser(q.username)) ?? null);
  if (q?.kind === "city" && short(q.cityId)) return reply((await getCity(q.cityId)) ?? null);
  if (q?.kind === "pick" && short(q.pickId)) {
    try {
      return reply(await resolvePick(q.pickId));
    } catch (e) {
      if (isOsmBusy(e)) return reply({ error: "busy" }, 503); // the form treats it as a failed lookup
      throw e;
    }
  }
  return reply({ error: "bad request" }, 400);
}
