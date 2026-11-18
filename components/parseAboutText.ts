import { parseSocials, Social } from "@/components/Socials";
import { parseTags } from "@/components/Tags";

// The reverse of components/aboutText.ts: a block as users paste it into
// their HN "about" (the place's link, then optionally socials, interests and a
// "---" line), back to what the form holds. Anything else is not a block:
// undefined. Used only by the dev paste (components/DevPasteBlock.tsx).
export type AboutBlock = {
  placeId: string;
  socials: [name: Social["name"], value: string][];
  tags: string[];
};

const LINK = /^(?:https?:\/\/)?meet\.hn\/city\/([^/\s?#]+)(?:\/[^\s]*)?$/;

export function parseAboutText(text: string): AboutBlock | undefined {
  const lines = text
    .replace(/\r\n?/g, "\n")
    .trim()
    .split("\n")
    .map((line) => line.trim());
  const link = lines[0]?.match(LINK);
  if (!link) return;
  let placeId: string;
  try {
    placeId = decodeURIComponent(link[1] ?? "");
  } catch {
    return;
  }

  // The rest, if any: a blank line, then sections, then "---".
  const rest = lines.slice(1);
  if (rest.length > 0) {
    if (rest[0] !== "" || rest.at(-1) !== "---") return;
    let section: "Socials:" | "Interests:" | undefined;
    for (const line of rest.slice(0, -1)) {
      if (line === "") section = undefined;
      else if (line === "Socials:" || line === "Interests:") {
        if (section) return;
        section = line;
      } else if (section === undefined) return;
      else if (section === "Socials:" && !line.startsWith("- ")) return;
    }
  }

  // The parsers read the about as the HN API serves it: blank lines as <p>.
  const about = lines.join("\n").replace(/\n\n/g, "<p>");
  return {
    placeId,
    socials: (parseSocials(about) ?? []).map((s) => [s.name, s.value]),
    tags: parseTags(about) ?? [],
  };
}
