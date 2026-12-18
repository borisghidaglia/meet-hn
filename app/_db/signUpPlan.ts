import "server-only";

// Turns a pick into a plan of writes, using the pure resolver. Called twice:
// dry from the form (to show the right page + link before the user pastes it)
// and again, authoritatively, when the sign-up is submitted.
//
// A sign-up never moves or re-keys a page (docs/adr/0002 decision 15): the
// person joins the page they picked, or the one their pick provably is. Only
// the pick is looked up; a page's own OSM object is never checked here.
// Outdated pages are found and fixed by hand (the check script,
// scripts/places/osmCheck.ts, is in git history at 27e800f).

import { City } from "@/app/_db/schema";
import { containingCity, loadDirectory, lookupOsm, placeToCity } from "@/app/_db/Place";
import { isContinent, isPagePlace } from "@/app/_lib/placeLevel";
import { Resolution, resolvePlace } from "@/app/_lib/resolvePlace";

export type SignUpPlan = {
  pickId: string;
  pageId: string; // where the user ends up
  matchedPageId: string | null; // the existing page the pick matched
  resolution: Resolution["kind"];
  rule?: string;
  city: City; // page record (existing, or to be created from the pick)
  create: boolean;
  redirect?: { from: string; to: string; reason: string };
  suspects: { pageId: string; reason: string }[];
  dir: Awaited<ReturnType<typeof loadDirectory>>;
};

export async function planSignUp(pickId: string): Promise<SignUpPlan | null> {
  const dir = await loadDirectory();
  const base = { pickId, create: false, suspects: [], dir, matchedPageId: null };
  const known = dir.cities.get(pickId);
  if (known && isContinent(known)) return null; // a continent page from before (Antarctica): no sign-ups
  // Live page or redirect: no OSM call needed (also covers legacy ids).
  if (dir.cities.has(pickId)) return { ...base, pageId: pickId, resolution: "page", city: dir.cities.get(pickId)! };
  const to = dir.redirect(pickId);
  if (to && dir.cities.has(to) && !isContinent(dir.cities.get(to)!)) return { ...base, pageId: to, resolution: "redirect", city: dir.cities.get(to)! };

  const picked = await lookupOsm(pickId);
  if (!picked || isContinent(picked)) return null; // not an OSM object we can verify, or a continent
  // An address or a postcode is no page: use the city that contains it.
  const pick = isPagePlace(picked) ? picked : await containingCity(picked.lat, picked.lon);
  if (!pick || !isPagePlace(pick)) return null;
  const r = resolvePlace(pick, dir);
  if (r.kind === "new")
    return { ...base, pageId: pick.id, resolution: "new", city: placeToCity(pick, Date.now()), create: true, suspects: r.suspects };
  const page = dir.cities.get(r.pageId)!;
  if (isContinent(page)) return null; // reached by a redirect or the same Wikidata item: still no sign-ups
  if (r.kind !== "match") return { ...base, pageId: r.pageId, resolution: r.kind, city: page };

  const reason = `sign-up pick ${pick.id} matched ${page.id} by ${r.rule}`;
  return {
    ...base, matchedPageId: page.id, pageId: page.id, resolution: "match", rule: r.rule, city: page,
    redirect: { from: pick.id, to: page.id, reason },
  };
}
