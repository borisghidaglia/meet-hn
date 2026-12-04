import "server-only";

// Notes a request left (it crashed, timed out, or its publish gave up): any
// later sign-up, move, edit or leave, after its reply (next/server after()),
// looks for notes older than a request can live, in one query on the notes
// index. Normally it finds none (about half a read unit). Each note found is
// claimed (one sweep at a time per note; the claim's condition also checks,
// strongly, that the note is still there as the index showed it), its city
// published, and the admin told in the batched alerts. A note that failed
// MAX_ATTEMPTS sweeps is set aside, with a "stuck" alert, so it can't hold up
// the others. No cron: on a quiet site, a note waits for the next change.

import { getCityFromDb, getUserFromDb } from "@/app/_db/Membership";
import { cityPath } from "@/app/_lib/cityPath";
import { notifySuspects, notifyUserAddition, notifyUserDeletion } from "@/app/_lib/telegram";

import { alert } from "./alerts";
import { claimNote, deleteNote, Mark, MarkItem, oldNotes, setAside } from "./notes";
import * as P from "./pages";
import { publishCities, purge, siteUrl } from "./publish";
import * as store from "./store";

// The sign-up and delete functions' maxDuration is 60 s: a note older than
// twice that belongs to no running request.
export const STALE_MS = 120_000;
const CLAIM_MS = 70_000;
export const MAX_ATTEMPTS = 5;
const PER_SWEEP = 25;

// --- the one-off notes ---

// A page id that merged into another: one hop to the page it is now. Live, a
// Bulk Redirect (LISTS_API); without one (the test), a file at the old URL's
// key that points there.
async function redirect(from: string, to: string) {
  const target = await getCityFromDb(to);
  if (!target) return;
  if (!process.env.LISTS_API) {
    const key = `city/${from}.html`;
    for (let tries = 1; tries <= 5; tries++) {
      if (await store.put(key, P.stubHtml(cityPath(target)), P.HTML, await store.head(key))) return purge([siteUrl(`/city/${encodeURIComponent(from)}`)]);
      await new Promise((r) => setTimeout(r, 300 * tries));
    }
    throw new Error(`redirect ${from}: not settled`);
  }
  const r = await fetch(process.env.LISTS_API, {
    method: "POST", headers: { "content-type": "application/json" }, cache: "no-store",
    body: JSON.stringify([{ redirect: { source_url: `meet.hn/city/${encodeURIComponent(from)}`, target_url: `https://meet.hn${cityPath(target)}`, status_code: 301 } }]),
  });
  if (!r.ok) throw new Error(`redirect list: ${r.status}`);
}

async function runOneOff(m: Exclude<Mark, { kind: "page" }>) {
  switch (m.kind) {
    case "redirect": return redirect(m.from, m.to);
    case "notify": {
      const [user, city] = await Promise.all([getUserFromDb(m.username), getCityFromDb(m.cityId)]);
      if (user && city) await notifyUserAddition(user, city);
      return;
    }
    case "notifyDelete": return void (await notifyUserDeletion(m.username));
    case "suspects": {
      const city = await getCityFromDb(m.cityId);
      if (city) await notifySuspects(city, m.suspects);
      return;
    }
  }
}

// Each one-off done, then its note deleted; a failure leaves it for the sweep.
export async function finishOneOffs(items: MarkItem[]) {
  return Promise.all(items.map(async (item) => {
    if (item.mark.kind === "page") return { kind: "page", ok: false };
    try {
      await runOneOff(item.mark);
      await deleteNote(item);
      return { kind: item.mark.kind, ok: true };
    } catch (e) {
      console.error("one-off", item.entityId, e);
      return { kind: item.mark.kind, ok: false, error: String(e) };
    }
  }));
}

// --- the sweep ---

export async function sweep(now = Date.now()) {
  const found = await oldNotes(now - STALE_MS, PER_SWEEP);
  if (!found.length) return { found: 0 };
  const claimed = (await Promise.all(found.map((n) => claimNote(n, now, CLAIM_MS)))).filter((n): n is MarkItem => n !== null);
  const live: MarkItem[] = [];
  for (const n of claimed) {
    if ((n.attempts ?? 0) <= MAX_ATTEMPTS) { live.push(n); continue; }
    await setAside(n, now);
    await alert({ kind: "stuck", ...(n.mark.kind === "page" ? { cityId: n.mark.id } : {}), note: n.entityId, reason: `failed ${MAX_ATTEMPTS} sweeps` });
  }
  // Pages: each city once (its publish applies all its notes). Cities with a
  // member's change first, then those owed only a render (their map zoom
  // reads the counts the first ones write).
  const pages = live.filter((n) => n.mark.kind === "page") as (MarkItem & { mark: { kind: "page"; id: string; username?: string } })[];
  const people = (id: string) => pages.filter((n) => n.mark.id === id && n.mark.username).map((n) => n.mark.username!);
  const ids = [...new Set(pages.map((n) => n.mark.id))];
  const first = ids.filter((id) => people(id).length);
  const results = [
    ...(await publishCities(first)),
    ...(await publishCities(ids.filter((id) => !first.includes(id)))),
  ];
  for (const r of results)
    if (r.ok && !r.idle && !r.gone) await alert({ kind: "recovered", cityId: r.cityId, ...(r.page ? { page: r.page } : {}), usernames: people(r.cityId) });
  const oneOffs = await finishOneOffs(live.filter((n) => n.mark.kind !== "page"));
  return { found: found.length, claimed: claimed.length, published: results, oneOffs };
}

// From the sign-up and delete functions, after their reply: at most every
// 30 s per instance, so a flood of requests doesn't multiply the queries.
let lastSweep = 0;
export function maybeSweep() {
  if (Date.now() - lastSweep < 30_000) return;
  lastSweep = Date.now();
  return sweep().catch((e) => console.error("sweep", e));
}
