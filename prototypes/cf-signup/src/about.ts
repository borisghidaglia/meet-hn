// Reading an HN "about" section: HTML entities, the meet.hn link, socials and
// interests. A simplified stand-in for app/_db/User.client.ts (the real
// parseSocials knows ~40 networks; the CPU work, a regex pass plus one URL
// parse per line, is the same shape).

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

export function decodeEntities(s: string) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

// The city id in the pasted link: meet.hn/city/<id>[/<Name>].
export function linkedCityId(about: string) {
  const m = about.match(/meet\.hn\/city\/([^<\s]+)/);
  if (!m) return undefined;
  const parts = m[1].split("/");
  if (parts.length > 2) return undefined;
  try {
    return decodeURIComponent(parts[0]);
  } catch {
    return parts[0];
  }
}

const NETWORKS: [RegExp, string][] = [
  [/(^|\.)github\.com$/, "GitHub"],
  [/(^|\.)(x|twitter)\.com$/, "X"],
  [/(^|\.)linkedin\.com$/, "LinkedIn"],
  [/(^|\.)bsky\.app$/, "Bluesky"],
  [/(^|\.)instagram\.com$/, "Instagram"],
  [/(^|\.)youtube\.com$/, "YouTube"],
  [/(^|\.)reddit\.com$/, "Reddit"],
  [/(^|\.)mastodon\.social$/, "Mastodon"],
  [/(^|\.)substack\.com$/, "Substack"],
  [/(^|\.)at\.hn$/, "at.hn"],
  [/(^|\.)cal\.com$/, "Cal.com"],
  [/(^|\.)soundcloud\.com$/, "SoundCloud"],
  [/(^|\.)spotify\.com$/, "Spotify"],
];
const EMAIL = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;

export type Social = { name: string; value: string; url?: string };

export function parseSocials(about: string): Social[] {
  const block = about.match(/Socials:(\n|<p>)([\s\S]*?)(?=<p>Interests|\n?---)/);
  if (!block) return [];
  const out: Social[] = [];
  for (const raw of block[0].split(/\n|<p>/)) {
    const line = raw.trim();
    if (!line.startsWith("- ")) continue;
    const value = line.slice(2);
    if (EMAIL.test(value)) {
      out.push({ name: "Email", value });
      continue;
    }
    let url: URL;
    try {
      url = new URL("https://" + value);
    } catch {
      continue;
    }
    const net = NETWORKS.find(([re]) => re.test(url.hostname));
    out.push({ name: net ? net[1] : "Website", value, url: url.href });
  }
  return out.sort((a, b) => (a.name.toLowerCase() > b.name.toLowerCase() ? 1 : -1));
}

// components/Tags.tsx supportedTags.
const TAGS = new Set(["AI/ML", "AR/VR", "Art", "Biotech", "Blockchain", "Books", "Climate Tech", "Climbing", "Cybersecurity", "Cycling", "Data Science", "DevOps", "Digital Nomad", "Education", "Entrepreneurship", "Fintech", "Fitness", "Freelancing", "Gaming", "Hacking", "Hardware", "Healthcare", "Hiking", "Investment", "IoT", "Legal Tech", "Marketing", "Martial Arts", "Media", "Mentorship", "Mobile Development", "Music", "Networking", "Open Source", "Outdoor Activities", "Philosophy", "Privacy", "Programming", "Remote Work", "Research", "Robotics", "Running", "Science", "Social Impact", "Space Tech", "Sports", "Startups", "Technology", "Travel", "UI/UX Design", "Web Development", "Writing", "Yoga"]);

export function parseTags(about: string): string[] {
  const m = about.match(/Interests:(?=\n|<p>)([\s\S]*?)(?=<p>---)/);
  if (!m || !m[1]) return [];
  return m[1].split(",").map((t) => t.replace(/<p>/g, "").trim()).filter((t) => TAGS.has(t)).sort();
}
