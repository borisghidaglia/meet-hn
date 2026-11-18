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
