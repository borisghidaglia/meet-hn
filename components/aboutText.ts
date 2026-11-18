import { cityPath } from "@/app/_lib/cityPath";

// The text users paste into their HN "about", line by line: the place's link,
// then their socials and interests, then "---". One shape for the sign-up
// form (components/SignUpForm.tsx) and the move panel (components/
// MoveHere.tsx); app/_actions/addUser.tsx reads it back, blank lines and all.
export function aboutLines(
  city: { id: string; name: string } | undefined,
  socials: [name: string, value: string | undefined][],
  tags: string[],
): string[] {
  const sorted = [...socials].sort(([a], [b]) =>
    a.toLowerCase() > b.toLowerCase() ? 1 : -1,
  );
  const someSocials = sorted.some(([, v]) => v !== "" && v !== undefined);
  const someTags = tags.length > 0;
  const more = someSocials || someTags;
  return [
    city?.id ? `meet.hn${decodeURI(cityPath(city))}` : undefined,
    more ? "" : undefined,
    someSocials ? "Socials:" : undefined,
    ...sorted.map(([, v]) => (v !== "" && v !== undefined ? `- ${v}` : undefined)),
    someSocials ? "" : undefined,
    someTags ? "Interests:" : undefined,
    someTags ? [...tags].sort().join(", ") : undefined,
    more ? "" : undefined,
    more ? "---\n" : undefined,
  ].filter((line): line is string => line !== undefined);
}

export const aboutText = (...args: Parameters<typeof aboutLines>) =>
  aboutLines(...args).join("\n");
