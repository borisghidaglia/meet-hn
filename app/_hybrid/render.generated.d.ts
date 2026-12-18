// The types of render.generated.js, which hosting/build.sh writes
// (hosting/renderer/bundle-renderer.mjs: render-entry.ts and what it imports).
import type { ParseAbout, StoredSocial } from "./pages";

export type PageUser = { username: string; socials: StoredSocial[] | null; tags: string[] | null };
export type PageCity = {
  id: string; name: string; fullName?: string; country?: string; countryCode?: string; hackers: number;
  lat: number; lon: number; zoom?: number; communityLinks?: { name: string; link: string }[];
};
export type Template = Record<string, unknown>;
export function createRenderer(t: Template): {
  renderCityPage(city: PageCity, users: PageUser[]): string;
  routeTree(path: string): string;
};
export function flightOf(html: string): string | null;
export const parseAbout: ParseAbout;
export function cityPath(city: { id: string; name: string }): string;
export function cityGeo(c: { id: string; name: string; hackers: number; lat?: number; lon?: number; country?: string; countryCode?: string; placeType?: string }): { lat: number; lon: number } | null;
export function mapPlaces(cities: { id: string; name: string; hackers: number; lat?: number; lon?: number }[]): { lat: number; lon: number }[];
export function placeZoom(at: { lat: number; lon: number }, places: Iterable<{ lat: number; lon: number }>): number;
