// What hosting/renderer/bundle-renderer.mjs bundles: the city page's renderer and the
// live app's own helpers the page needs (its URL, its place, its map zoom),
// as one plain module the sign-up function and hosting/deploy.ts both load.
export { createRenderer, flightOf, parseAbout } from "./render.ts";
// @ts-ignore: resolved by the bundler to the build's app
export { cityPath } from "@/app/_lib/cityPath";
// @ts-ignore
export { cityGeo } from "@/app/_lib/geo";
// @ts-ignore
export { mapPlaces } from "@/app/_lib/mapCity";
// @ts-ignore
export { placeZoom } from "@/app/_lib/mapView";
