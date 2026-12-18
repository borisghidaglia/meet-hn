// A city page as Next prerenders it at 27e800f: the HTML, with the page's
// flight (RSC payload) in it, as one file. Next's own parts (the layouts, the
// head, the router's rows) come from one prerendered page (template.json, by
// scripts/ui-assets.ts); the page's own part is the live page's JSX
// (CityView.tsx) with the live components, rendered by tree.ts.
// It was checked equal to Next's for every page by the old prototype's
// scripts/check-ui.ts (git show ec5bd2c:prototypes/cf-signup/scripts/check-ui.ts).
import { createElement } from "react";
import { decode } from "he";

import { cityPath } from "../../../../app/_lib/cityPath.ts";
import { MAP_PREVIEW_CITY_ATTR } from "../../../../app/_lib/mapView.ts";
// @ts-ignore: TSX through the bundler's tsconfig paths
import { parseSocials, repairStoredSocial, supportedSocials } from "@/components/Socials";
// @ts-ignore
import { parseTags } from "@/components/Tags";

// @ts-ignore: TSX
import { CityView } from "./CityView.tsx";
import { flightScript } from "./escape.ts";
import { escapeHtml, Renderer, type Shared } from "./tree.ts";
import { setMedia, type MediaImport } from "./media.ts";

export type Template = {
  tree: string;
  html: { before: string; meta: string; afterMeta: string; afterPage: string; end: string };
  flight: string;
  rows: { page: string; fragment: string; suspense: string };
  clients: Record<string, [number, string[], string]>;
  // next/image's static imports (Socials' two images), as this build hashes them.
  media?: Record<string, MediaImport>;
};
// The renderer for one build: its template (scripts/ui-assets.ts) holds the
// build's own HTML, flight rows, client module ids and image paths, so the
// pages it writes load that build's scripts. Pure: no I/O, ~ms per page.
export function createRenderer(T: Template) {
  if (T.media) setMedia(T.media);
  // The client modules: the template's own rows where it has one, a fixed new
  // row each otherwise (so a shared row's flight stays valid).
  const hex = (s: string) => parseInt(s, 16);
  const clientIds = new Map<string, string>();
  const extraRows = new Map<string, string>();
  let max = hex(T.rows.page);
  {
    const strings = new Map<string, string>();
    const imports: [string, number, string][] = [];
    for (const line of T.flight.split("\n")) {
      const m = /^([0-9a-f]+):(.*)$/.exec(line);
      if (!m) continue;
      max = Math.max(max, hex(m[1]));
      if (m[2].startsWith('"')) try { strings.set(m[1], JSON.parse(m[2])); } catch {}
      if (m[2].startsWith("I[")) { const [mod, , name] = JSON.parse(m[2].slice(1)); imports.push([m[1], mod, name]); }
    }
    const byKey = new Map(imports.map(([id, mod, name]) => [`${mod}#${name.startsWith("$") ? strings.get(name.slice(1)) : name}`, id]));
    for (const [name, [mod, chunks, exp]] of Object.entries(T.clients)) {
      const have = byKey.get(`${mod}#${exp}`);
      if (have) { clientIds.set(name, have); continue; }
      const id = (++max).toString(16);
      clientIds.set(name, id);
      extraRows.set(name, `${id}:I${JSON.stringify([mod, chunks, exp])}\n`);
    }
  }
  const ids = {
    fragment: T.rows.fragment, suspense: T.rows.suspense,
    client: (name: string) => clientIds.get(name) ?? (() => { throw new Error(`no client module ${name}`); })(),
  };
  // The socials' logos: the same elements on every user's row.
  const shared = new Map<object, Shared>();
  for (const s of supportedSocials as { logo?: object }[])
    if (s.logo && !shared.has(s.logo)) shared.set(s.logo, Renderer.share(s.logo, (++max).toString(16), ids));

  const segment = (s: string) => encodeURIComponent(s).replaceAll("%2C", ",");
  const str = (s: string) => JSON.stringify(s[0] === "$" ? `$${s}` : s);
  const fill = (s: string, v: Record<string, string>) => s.replace(/\u0000([TDUIS])\u0000/g, (_, k) => v[k]);

  function renderCityPage(city: PageCity, users: PageUser[]): string {
    const place = city.country ? `${city.name}, ${city.country}` : city.name;
    const title = `${place} · meet.hn`;
    const description = city.hackers === 1
      ? `Meet the 1 hacker in ${place}: their profile and socials.`
      : `Meet the ${city.hackers} hackers in ${place}: their profiles and socials.`;
    const path = cityPath(city);
    const url = `https://meet.hn${path}`;
    const slug = path.split("/")[3] ?? "";

    const r = new Renderer(ids, shared);
    const view = createElement(CityView, {
      selectedCity: city,
      users: users.map(clientUser),
      previewCity: { [MAP_PREVIEW_CITY_ATTR]: `${city.lat},${city.lon},${city.zoom}` },
    });
    const page = r.node(view, true);

    let flight = fill(T.flight, { T: str(title), D: str(description), U: str(url), I: str(segment(city.id)), S: str(slug) });
    for (const name of r.used) flight += extraRows.get(name) ?? "";
    for (const s of r.rows) flight += `${s.id}:${s.f}\n`;
    flight += `${T.rows.page}:${page.f}\n`;

    const h = T.html;
    return h.before + fill(h.meta, { T: escapeHtml(title), D: escapeHtml(description), U: escapeHtml(url) }) + h.afterMeta + page.h + h.afterPage +
      flightScript(flight) + h.end;
  }

  // A city page's route tree, the router's first prefetch of it (Next's
  // _tree.segment.rsc), for the page at `path` (/city/<id>/<name>, as stored).
  const routeTree = (path: string) => {
    const [, , id, slug] = path.split("/");
    return fill(T.tree, { I: str(id), S: str(slug) });
  };
  return { renderCityPage, routeTree };
}


// A user's socials and interests as the page shows them (app/_db/User.client.ts
// getClientUser), parsed once, at sign-up: `null` when the profile has no
// such section (the page then shows none), the URL as its href.
export type StoredSocial = { name: string; value: string; url?: string };
export type PageUser = { username: string; socials: StoredSocial[] | null; tags: string[] | null };
export type PageCity = {
  id: string; name: string; fullName?: string; country?: string; countryCode?: string; hackers: number;
  lat: number; lon: number; zoom?: number; communityLinks?: { name: string; link: string }[];
};

export function parseAbout(about: string): { socials: StoredSocial[] | null; tags: string[] | null } {
  const d = decode(about);
  const socials = (parseSocials(d) as { name: string; value: string; url?: URL }[] | undefined)?.sort(({ name: a }, { name: b }) =>
    a.toLowerCase() > b.toLowerCase() ? 1 : -1,
  );
  const tags = (parseTags(d) as string[] | undefined)?.sort();
  return {
    socials: socials ? socials.map((s) => (s.url ? { name: s.name, value: s.value, url: s.url.href } : { name: s.name, value: s.value })) : null,
    tags: tags ?? null,
  };
}
const SOCIAL = new Map<string, object>((supportedSocials as { name: string }[]).map((s) => [s.name, s]));
// A stored link doubled by a paste (saved before the form stripped pasted
// links) is repaired here, as the Next page repairs it when it parses the
// about: a page heals when it is rendered again.
const repair = repairStoredSocial as (s: StoredSocial) => StoredSocial;
const clientUser = (u: PageUser) => ({
  username: u.username,
  socials: u.socials?.map(repair).map((s) => ({ ...SOCIAL.get(s.name), value: s.value, ...(s.url ? { url: { href: s.url } } : {}) })),
  tags: u.tags ?? undefined,
});

// The flight a page's HTML holds: what the router fetches (RSC: 1) on a
// client-side navigation to it.
export function flightOf(html: string): string | null {
  const start = html.lastIndexOf("<script>self.__next_f.push([1,");
  if (start < 0) return null;
  const end = html.indexOf("])</script>", start);
  return JSON.parse(html.slice(start + 30, end)) as string;
}
