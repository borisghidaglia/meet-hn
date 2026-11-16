import { Social } from "@/components/Socials";

export type DbUser = {
  username: string;
  cityId: string;
  about: string;
  createdAt: number;
  updatedAt: number;
};

export type SafeUrl = URL & { [SafeUrl]: true };
export const SafeUrl = Symbol("safeUrl");

export type ClientUser = DbUser & {
  socials?: (Social & { url?: SafeUrl; value: string })[];
  tags?: string[];
};

export type UserSocials = {
  [k in keyof typeof defaultSocialUrls]?: string;
};

export const defaultSocialUrls = {
  bluesky: undefined,
  instagram: undefined,
  linkedin: undefined,
  reddit: undefined,
  soundcloud: undefined,
  spotify: undefined,
  twitter: undefined,
  youtubeMusic: undefined,
};

export type UserWithoutMetadata = Omit<DbUser, "createdAt" | "updatedAt">;

export type City = {
  id: string; // `${lat},${lon}`
  name: string;
  fullName: string;
  hackers: number;
  country?: string;
  countryCode?: string;
  createdAt: number;
  communityLinks?: CommunityLinks[];
  // Set on OSM-keyed records (legacy `${lat},${lon}` ids carry them in the id).
  lat?: number;
  lon?: number;
  bbox?: [number, number, number, number]; // [south, north, west, east]
  placeType?: string; // Nominatim addresstype (city, suburb, state, …)
  state?: string; // address.state — same-name places in different states never merge
  wikidata?: string; // Wikidata QID of the OSM object, when it has one
  // The OSM areas containing the place, nearest first (Nominatim details,
  // address rows with an OSM id; the country has none). Server-only: the map
  // never receives it (app/_lib/mapCity.ts). See app/_lib/nearby.ts.
  parents?: { id: string; name: string }[];
};

export type CityWithoutMetadata = Omit<City, "createdAt">;
// What the sign-up form holds: the page the pick resolved to, plus the OSM
// object actually picked (they differ when the pick joined an existing page).
// lat/lon are client-only: where the map shows the pick (the server
// re-resolves the pick and never reads them).
export type FormCity = Pick<City, "id" | "name" | "fullName" | "country" | "countryCode" | "hackers"> & { pickId?: string; lat?: number; lon?: number };

type CommunityLinks = { name: string; link: string };
