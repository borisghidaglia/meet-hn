import { Directory, landsOn } from "./resolvePlace";

// The sign-up's profile-link check, in words people read: the place name and
// its current page id, for an old or redirected id too. An id we don't know is
// shown as it is.
type Pages = Pick<Directory, "page" | "redirect"> & { cities: Map<string, { name?: string }> };

export function placeLabel(id: string, dir: Pages) {
  const at = landsOn(id, dir);
  const name = dir.cities.get(at)?.name?.trim();
  return name ? `${name} (${at})` : id;
}

export const profileMismatchMessage = (hnId: string, picked: { id: string; name?: string }, dir: Pages) =>
  `Your HN profile links to ${placeLabel(hnId, dir)}, but you picked ${picked.name?.trim() ? `${picked.name.trim()} (${picked.id})` : picked.id}. ` +
  "If you just changed your profile, HN can take a minute to show it: wait a moment, then try again.";

// Before any link is read: no such profile, or no meet.hn link in its "about".
const HN_DELAY = "HN can take a minute to show it: wait a moment, then try again.";

export const noHnProfileMessage = (username: string) =>
  `We couldn't find the HN profile ${username}. Check the spelling of your HN username, ` +
  "capitals included: HN usernames are case-sensitive. " +
  `If you just created your account, ${HN_DELAY}`;

export const noMeetHnLinkMessage = (username: string, about: "empty" | "no link") =>
  `We checked the "about" of the HN profile ${username}: ` +
  (about === "empty" ? "it's empty, so it has no meet.hn link yet. " : "it has no meet.hn link yet. ") +
  `Paste your meet.hn text into it and save. If you just did, ${HN_DELAY}`;
