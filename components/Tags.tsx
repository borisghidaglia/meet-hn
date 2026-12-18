export const Tag = ({ children }: { children: React.ReactNode }) => (
  // White on #6b6b6b: 5.3:1 contrast (WCAG AA asks for 4.5:1).
  <span className="inline-flex items-center whitespace-nowrap rounded bg-[#6b6b6b] px-2.5 py-0.5 text-xs font-medium text-white">
    {children}
  </span>
);

export const parseTags = (about: string) => {
  const matchedTags = about.match(/Interests:(?=\n|<p>)([\s\S]*?)(?=<p>---)/);

  if (!matchedTags || !matchedTags[1]) return;

  // Commas between tags, as the form writes them; but people edit their
  // about by hand, and a blank line HN serves as <p> (after "Interests:", or
  // between tags) must not glue itself to a tag and drop it.
  const tags = matchedTags[1]
    .split(/,|<[^>]*>|\n/)
    .map((tag) => tag.trim())
    .filter((tag) => supportedTags.includes(tag as SupportedTag));

  return tags;
};

export type SupportedTag = (typeof supportedTags)[number];
export const supportedTags = [
  "AI/ML",
  "AR/VR",
  "Art",
  "Biotech",
  "Blockchain",
  "Books",
  "Climate Tech",
  "Climbing",
  "Cybersecurity",
  "Cycling",
  "Data Science",
  "DevOps",
  "Digital Nomad",
  "Education",
  "Entrepreneurship",
  "Fintech",
  "Fitness",
  "Freelancing",
  "Gaming",
  "Hacking",
  "Hardware",
  "Healthcare",
  "Hiking",
  "Investment",
  "IoT",
  "Legal Tech",
  "Marketing",
  "Martial Arts",
  "Media",
  "Mentorship",
  "Mobile Development",
  "Music",
  "Networking",
  "Open Source",
  "Outdoor Activities",
  "Philosophy",
  "Privacy",
  "Programming",
  "Remote Work",
  "Research",
  "Robotics",
  "Running",
  "Science",
  "Social Impact",
  "Space Tech",
  "Sports",
  "Startups",
  "Technology",
  "Travel",
  "UI/UX Design",
  "Web Development",
  "Writing",
  "Yoga",
] as const;
