// POST /api/delete {username}: a leave, with its checks and messages:
//   1. the HN profile must no longer hold a meet.hn link (or have no about,
//      or not exist: the only way to remove a row no HN profile has). When
//      HN's API errs, nothing is removed: an error is never "no profile";
//   2. the profile's limit, as for a sign-up: a leave and a rejoin can't
//      overlap, so a publish may take the request's own change as saved;
//   3. a name with no row answers "not registered" before the map files are
//      read, so it costs the writer nothing;
//   4. ONE all-or-nothing write: the user row deleted, the city's count -1
//      (left out if it is already 0: then logged, alerted, and the city's
//      publish sets the count from its rows), the limit, the city's note, a
//      note for each page whose map zoom changes if the city empties, and
//      the Telegram note;
//   5. the city published (app/_hybrid/publish.ts); after the reply, those
//      neighbours, the Telegram message and the sweep.

import { TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { decode } from "he";
import { revalidateTag } from "next/cache";
import { after } from "next/server";

import { getHnUser, HN_UNAVAILABLE_MESSAGE, HnUnavailable } from "@/app/_lib/hn";
import { docClient } from "@/app/_db/Client";
import { getCityFromDb, getUserFromDb, removalWrites } from "@/app/_db/Membership";
import { alert } from "@/app/_hybrid/alerts";
import { readJson, reply } from "@/app/_hybrid/http";
import { limitMessage, limitWrite, readLimit } from "@/app/_hybrid/limits";
import { noteItem } from "@/app/_hybrid/notes";
import { mapListNow, publishCities, reportFailed } from "@/app/_hybrid/publish";
import { finishOneOffs, maybeSweep } from "@/app/_hybrid/sweep";
import { zoomNeighbours } from "@/app/_hybrid/zoom";

export const dynamic = "force-dynamic";
export const maxDuration = 60; // sweep.ts STALE_MS assumes it

const TABLE = () => process.env.DYNAMODB_TABLE!;
const answer = (success: boolean, message: string, extra: Record<string, unknown> = {}, status = 200) => reply({ success, message, ...extra }, status);
export async function POST(req: Request) {
  after(maybeSweep);
  const body = await readJson<{ username?: unknown }>(req);
  const typed = typeof body?.username === "string" ? body.username.trim() : body?.username; // as /api/sign-up
  if (typeof typed !== "string" || typed === "" || typed.length > 200) return answer(false, "Can't remove your account if you don't give me your username 😢", {}, 400);

  // 1. As live: with an HN profile, only that profile's row, once its about
  //    no longer links to meet.hn; without one, the exact name typed.
  let hnUser: Awaited<ReturnType<typeof getHnUser>>;
  try {
    hnUser = await getHnUser(typed);
  } catch (e) {
    if (!(e instanceof HnUnavailable)) throw e;
    console.error(e.message);
    return answer(false, HN_UNAVAILABLE_MESSAGE, { retry: true });
  }
  const username = hnUser?.id ?? typed;
  const about = hnUser?.about;
  if (about) {
    const d = decode(about);
    if (d.match(/meet\.hn\/city\/(\S+)<p>([\s\S]*?)---/) !== null || d.match(/meet\.hn\/city\/([^\n]+)\s*\n?/) !== null)
      return answer(false, "Some meet.hn data still exists in the user HN description. Waiting a minute to let HN API update.", { wait: true });
  }

  // 2. The limit, before any write.
  const limit = await readLimit(username);
  const now = Date.now();
  const limited = limitMessage(limit, now);
  if (limited) return answer(false, limited, {}, 429);

  // 3. A name with no row: answered from the table alone.
  const found = await getUserFromDb(username);
  if (!found) return answer(false, `${username} isn't registered on meet.hn`);

  // 4. One all-or-nothing write; on a lost race, read again.
  const map = await mapListNow().catch((e) => (console.error("map files", e), null)); // for the zoom neighbours
  let removed: { cityId: string; floor: boolean; neighbours: string[] } | null = null;
  for (let attempt = 0; attempt < 4 && !removed; attempt++) {
    const user = attempt === 0 ? found : await getUserFromDb(username);
    if (!user) return answer(false, `${username} isn't registered on meet.hn`);
    const page = await getCityFromDb(user.cityId);
    const items = removalWrites(TABLE(), user, page);
    items.push(limitWrite(username, limit, now));
    const leaves = page && (page.hackers ?? 0) === 1 ? page : undefined;
    const neighbours = map && leaves ? zoomNeighbours(map, undefined, leaves, [user.cityId]) : [];
    const notes = [
      noteItem({ kind: "page", id: user.cityId, username }, now, 0, username),
      ...neighbours.map((id, i) => noteItem({ kind: "page", id, after: [user.cityId] }, now, 2 + i, username)),
      noteItem({ kind: "notifyDelete", username }, now, 1, username),
    ];
    for (const n of notes) items.push({ Put: { TableName: TABLE(), Item: n } });
    try {
      await docClient.send(new TransactWriteCommand({ TransactItems: items }));
      removed = { cityId: user.cityId, floor: !!page && (page.hackers ?? 0) <= 0, neighbours };
      after(async () => {
        if (neighbours.length) await publishCities(neighbours); // after the city below: they read the counts it writes
        await finishOneOffs([notes.at(-1)!]);
      });
    } catch (e) {
      if ((e as { name?: string })?.name !== "TransactionCanceledException") throw e;
      const reasons = (e as { CancellationReasons?: { Code?: string }[] }).CancellationReasons ?? [];
      if (reasons[items.length - notes.length - 1]?.Code === "ConditionalCheckFailed")
        return answer(false, limitMessage(await readLimit(username), Date.now()) ?? "Please try again.", {}, 429);
    }
  }
  if (!removed) return answer(false, "The data kept changing while saving: please try again.", {}, 503);
  if (removed.floor) await alert({ kind: "floor", cityId: removed.cityId, username });
  revalidateTag(encodeURIComponent(username), { expire: 0 });
  revalidateTag("cities", { expire: 0 });

  // 5. The city, with the row as just deleted.
  const [p] = await publishCities([removed.cityId], { username, row: null, now });
  if (!p!.ok) {
    await reportFailed([p!], username);
    return answer(true, `${username} has been deleted. Their city page couldn't be updated right now; it will be shortly. If not, email hi@meet.hn.`, { published: false });
  }
  return answer(true, `${username} has been deleted successfully ✅`, { published: [p], neighbours: removed.neighbours.length });
}
