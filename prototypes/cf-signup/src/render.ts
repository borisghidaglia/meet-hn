// One city page as a static HTML file: the same sections and markup as
// app/(not-root)/city/[id]/[[...name]]/page.tsx (head metadata, flag, count
// bar, community links, people with socials and interests, nearby places),
// without Next's scripts. Two renderers: plain template strings, and React's
// renderToString, to see what working with React costs.

import { createElement as h, Fragment } from "react";
import { renderToString } from "react-dom/server";

import type { Social } from "./about.ts";
import { NEARBY_KM, type Nearby } from "./nearby.ts";

export type MapCity = {
  id: string;
  name: string;
  country?: string;
  countryCode?: string;
  hackers: number;
  lat: number;
  lon: number;
  bbox?: [number, number, number, number] | null;
  placeType?: string | null;
  communityLinks?: { name: string; link: string }[];
};
export type PageUser = { username: string; socials: Social[]; tags: string[] };

const MAX_NEARBY = 12;
const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const segment = (s: string) => encodeURIComponent(s).replaceAll("%2C", ",");
export const cityPath = (c: { id: string; name: string }) => {
  const slug = c.name.split(" ").join("-");
  return `/city/${segment(c.id)}${slug ? `/${segment(slug)}` : ""}`;
};
const flag = (cc?: string) =>
  cc === undefined ? "🌍" : String.fromCodePoint(...cc.toUpperCase().split("").map((ch) => 127397 + ch.charCodeAt(0)));
const placeName = (c: MapCity) => (c.country ? `${c.name}, ${c.country}` : c.name);
const description = (c: MapCity) =>
  c.hackers === 1
    ? `Meet the 1 hacker in ${placeName(c)}: their profile and socials.`
    : `Meet the ${c.hackers} hackers in ${placeName(c)}: their profiles and socials.`;
const userHref = (u: PageUser) =>
  u.socials.some((s) => s.name === "at.hn") ? `https://${u.username}.at.hn` : `https://news.ycombinator.com/user?id=${u.username}`;
const km = (d: number) => (d < 1 ? "<1" : String(Math.round(d)));

// `zoom`: the map preview's zoom (app/_lib/mapView.ts placeZoom), as the live page sets it.
export function renderTemplate(city: MapCity, users: PageUser[], nb: Nearby, zoom?: number): string {
  const title = `${placeName(city)} · meet.hn`;
  const path = cityPath(city);
  const withInterests = users.filter((u) => u.tags.length).length;
  let s = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">`;
  s += `<title>${esc(title)}</title><meta name="description" content="${esc(description(city))}"><link rel="canonical" href="https://meet.hn${path}">`;
  s += `<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(description(city))}"><meta property="og:url" content="https://meet.hn${path}"><meta property="og:image" content="https://meet.hn/opengraph-image.png">`;
  s += `<link rel="stylesheet" href="/assets/app.css"><link rel="preload" href="/map/base.json" as="fetch" crossorigin><link rel="preload" href="/map/counts.json" as="fetch" crossorigin><script type="module" src="/assets/app.js"></script></head>`;
  s += `<body><main data-map-preview-city="${city.lat},${city.lon}${zoom === undefined ? "" : `,${zoom}`}"><p class="text-3xl">${flag(city.countryCode)}</p><section>`;
  s += `<p><span class="mr-2 text-xl font-semibold">${city.hackers}</span>${city.hackers === 1 ? "hacker" : "hackers"} in ${esc(placeName(city))}</p>`;
  if (city.communityLinks?.length) {
    s += `<div class="mt-2 flex items-center gap-2"><p class="font-semibold">Community Links</p></div><ul class="list-inside">`;
    for (const cl of city.communityLinks) s += `<li>→ <a href="${esc(cl.link)}" rel="nofollow" target="_blank">${esc(cl.name)}</a></li>`;
    s += `</ul>`;
  }
  s += `<label class="interests"><input type="checkbox"> Interests (${withInterests}/${users.length})</label><div class="grid grid-cols-[auto_1fr] gap-x-4">`;
  for (const u of users) {
    s += `<p><a href="${esc(userHref(u))}" class="font-medium" rel="nofollow" target="_blank">${esc(u.username)}</a></p><div class="mt-0.5"><ul class="flex flex-wrap items-center gap-1.5">`;
    for (const so of u.socials) {
      if (so.name === "at.hn") continue;
      s += so.url
        ? `<li class="grayscale hover:grayscale-0"><a href="${esc(so.url)}" rel="nofollow" target="_blank"><img src="/icons/${so.name}.svg" alt="${esc(so.name)}" width="16" height="16"></a></li>`
        : `<li class="grayscale hover:grayscale-0"><button data-copy="${esc(so.value)}"><img src="/icons/${so.name}.svg" alt="${esc(so.name)}" width="16" height="16"></button></li>`;
    }
    s += `</ul></div>`;
    if (u.tags.length) {
      s += `<div class="user-tags col-span-full my-1 flex-wrap gap-1 text-sm">`;
      for (const t of u.tags) s += `<span class="tag">${esc(t)}</span>`;
      s += `</div>`;
    }
    s += `<hr class="col-span-full">`;
  }
  s += `</div></section>`;
  if (nb.near.length || nb.region.length) {
    s += `<section class="mt-8">`;
    if (nb.near.length) {
      s += `<p><span class="mr-2 text-xl font-semibold">${nb.hackersNear}</span>more ${nb.hackersNear > 1 ? "hackers" : "hacker"} within ${NEARBY_KM} km</p><ul class="mt-1 list-inside">`;
      for (const { place, km: d } of nb.near.slice(0, MAX_NEARBY))
        s += `<li>→ <a href="${esc(cityPath(place))}" class="underline">${esc(place.name || "Unnamed place")}</a> <span class="text-gray-500">· ${place.hackers} · ${km(d)} km</span></li>`;
      s += `</ul>`;
      if (nb.near.length > MAX_NEARBY) s += `<p class="text-gray-500">and ${nb.near.length - MAX_NEARBY} more places</p>`;
    }
    if (nb.region.length) {
      s += `<p class="mt-4 font-semibold">Also in this region</p><ul class="mt-1 list-inside">`;
      for (const place of nb.region.slice(0, MAX_NEARBY))
        s += `<li>→ <a href="${esc(cityPath(place))}" class="underline">${esc(place.name || "Unnamed place")}</a> <span class="text-gray-500">· ${place.hackers}</span></li>`;
      s += `</ul>`;
      if (nb.region.length > MAX_NEARBY) s += `<p class="text-gray-500">and ${nb.region.length - MAX_NEARBY} more places</p>`;
    }
    s += `</section>`;
  }
  return s + `</main></body></html>`;
}

// The same page through React (no JSX build step: createElement).
function Page({ city, users, nb }: { city: MapCity; users: PageUser[]; nb: Nearby }) {
  const title = `${placeName(city)} · meet.hn`;
  const path = cityPath(city);
  const withInterests = users.filter((u) => u.tags.length).length;
  const link = (p: { id: string; name: string }) => h("a", { href: cityPath(p), className: "underline" }, p.name || "Unnamed place");
  return h("html", { lang: "en" },
    h("head", null,
      h("meta", { charSet: "utf-8" }),
      h("meta", { name: "viewport", content: "width=device-width, initial-scale=1" }),
      h("title", null, title),
      h("meta", { name: "description", content: description(city) }),
      h("link", { rel: "canonical", href: `https://meet.hn${path}` }),
      h("meta", { property: "og:title", content: title }),
      h("meta", { property: "og:description", content: description(city) }),
      h("meta", { property: "og:url", content: `https://meet.hn${path}` }),
      h("meta", { property: "og:image", content: "https://meet.hn/opengraph-image.png" }),
      h("link", { rel: "stylesheet", href: "/assets/app.css" }),
      h("script", { type: "module", src: "/assets/app.js" })),
    h("body", null,
      h("main", { "data-map-preview-city": `${city.lat},${city.lon}` },
        h("p", { className: "text-3xl" }, flag(city.countryCode)),
        h("section", null,
          h("p", null, h("span", { className: "mr-2 text-xl font-semibold" }, city.hackers), city.hackers === 1 ? "hacker" : "hackers", " in ", placeName(city)),
          city.communityLinks?.length
            ? h(Fragment, null,
                h("div", { className: "mt-2 flex items-center gap-2" }, h("p", { className: "font-semibold" }, "Community Links")),
                h("ul", { className: "list-inside" }, city.communityLinks.map((cl) => h("li", { key: cl.link }, "→ ", h("a", { href: cl.link, rel: "nofollow", target: "_blank" }, cl.name)))))
            : null,
          h("label", { className: "interests" }, h("input", { type: "checkbox" }), ` Interests (${withInterests}/${users.length})`),
          h("div", { className: "grid grid-cols-[auto_1fr] gap-x-4" },
            users.map((u) => h(Fragment, { key: u.username },
              h("p", null, h("a", { href: userHref(u), className: "font-medium", rel: "nofollow", target: "_blank" }, u.username)),
              h("div", { className: "mt-0.5" }, h("ul", { className: "flex flex-wrap items-center gap-1.5" },
                u.socials.filter((so) => so.name !== "at.hn").map((so) => h("li", { key: so.value, className: "grayscale hover:grayscale-0" },
                  so.url
                    ? h("a", { href: so.url, rel: "nofollow", target: "_blank" }, h("img", { src: `/icons/${so.name}.svg`, alt: so.name, width: 16, height: 16 }))
                    : h("button", { "data-copy": so.value }, h("img", { src: `/icons/${so.name}.svg`, alt: so.name, width: 16, height: 16 })))))),
              u.tags.length ? h("div", { className: "user-tags col-span-full my-1 flex-wrap gap-1 text-sm" }, u.tags.map((t) => h("span", { key: t, className: "tag" }, t))) : null,
              h("hr", { className: "col-span-full" }))))),
        nb.near.length || nb.region.length
          ? h("section", { className: "mt-8" },
              nb.near.length
                ? h(Fragment, null,
                    h("p", null, h("span", { className: "mr-2 text-xl font-semibold" }, nb.hackersNear), `more ${nb.hackersNear > 1 ? "hackers" : "hacker"} within ${NEARBY_KM} km`),
                    h("ul", { className: "mt-1 list-inside" }, nb.near.slice(0, MAX_NEARBY).map(({ place, km: d }) =>
                      h("li", { key: place.id }, "→ ", link(place), " ", h("span", { className: "text-gray-500" }, `· ${place.hackers} · ${km(d)} km`)))),
                    nb.near.length > MAX_NEARBY ? h("p", { className: "text-gray-500" }, `and ${nb.near.length - MAX_NEARBY} more places`) : null)
                : null,
              nb.region.length
                ? h(Fragment, null,
                    h("p", { className: "mt-4 font-semibold" }, "Also in this region"),
                    h("ul", { className: "mt-1 list-inside" }, nb.region.slice(0, MAX_NEARBY).map((place) =>
                      h("li", { key: place.id }, "→ ", link(place), " ", h("span", { className: "text-gray-500" }, `· ${place.hackers}`)))),
                    nb.region.length > MAX_NEARBY ? h("p", { className: "text-gray-500" }, `and ${nb.region.length - MAX_NEARBY} more places`) : null)
                : null)
          : null)));
}

export function renderReact(city: MapCity, users: PageUser[], nb: Nearby): string {
  return "<!doctype html>" + renderToString(h(Page, { city, users, nb }));
}
