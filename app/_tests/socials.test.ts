// Socials: a pasted link is saved as the username the input asks for; a link
// saved doubled before that fix is repaired when read; addresses (XMPP,
// Matrix) are validated and never become links. Nothing that worked changes,
// and nothing reaches a page as markup or a non-https link.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { getClientUser } from "@/app/_db/User.client";
import {
  getBareValue,
  getSavedValue,
  parseSocials,
  repairStoredSocial,
  Social,
  Socials,
} from "@/components/Socials";

const about = (...lines: string[]) =>
  `meet.hn/city/R1\n\nSocials:\n${lines.map((l) => `- ${l}`).join("\n")}\n\n---`;
const parsed = (...lines: string[]) =>
  (parseSocials(about(...lines)) ?? []).map((s) => ({ name: s.name, value: s.value, href: s.url?.href }));
const one = (line: string) => parsed(line)[0];

describe("the form saves a pasted link as the username", () => {
  it.each([
    ["LinkedIn", "https://www.linkedin.com/in/alice/", "linkedin.com/in/alice"],
    ["LinkedIn", "http://linkedin.com/in/alice", "linkedin.com/in/alice"],
    ["LinkedIn", "www.linkedin.com/in/alice", "linkedin.com/in/alice"],
    ["LinkedIn", "HTTPS://WWW.LinkedIn.com/in/alice", "linkedin.com/in/alice"],
    ["LinkedIn", "https:/www.linkedin.com/in/alice", "linkedin.com/in/alice"], // a folded "//"
    ["Github", "https://github.com/alice", "github.com/alice"],
    ["Github", "https://www.github.com/alice/", "github.com/alice"],
    ["X/Twitter", "https://twitter.com/alice", "x.com/alice"],
    ["Calendly", "https://calendly.com/alice/30min", "calendly.com/alice/30min"],
    ["YouTube", "https://www.youtube.com/@alice", "youtube.com/@alice"],
    ["Bluesky", "https://bsky.app/profile/alice.bsky.social", "bsky.app/profile/alice.bsky.social"],
    ["Google Scholar", "https://scholar.google.com/citations?user=AbC123&hl=en", "scholar.google.com/citations?user=AbC123&hl=en"],
    ["Mastodon", "https://mastodon.social/@alice", "mastodon:mastodon.social/@alice"],
    ["Website", "https://example.com/blog", "example.com/blog"],
    ["XMPP", "xmpp:alice@example.org", "xmpp:alice@example.org"],
    ["Matrix", "https://matrix.to/#/@alice:matrix.org", "matrix:@alice:matrix.org"],
    ["LinkedIn", "https://pl.linkedin.com/in/alice", "linkedin.com/in/alice"], // a country's site
    ["YouTube", "https://m.youtube.com/@alice", "youtube.com/@alice"],
    ["X/Twitter", "https://mobile.twitter.com/alice", "x.com/alice"],
    ["Bluesky", "https://go.bsky.app/AbC", "bsky.app/profile/https://go.bsky.app/AbC"], // not a profile: as typed
    ["Github", "https://gist.github.com/alice", "github.com/https://gist.github.com/alice"], // not a profile: as typed
    // A link pasted twice, or after the social's own link.
    ["LinkedIn", "linkedin.com/in/https://www.linkedin.com/in/alice", "linkedin.com/in/alice"],
  ] as [Social["name"], string, string][])("%s: %s → %s", (name, typed, saved) => {
    expect(getSavedValue(name, typed)).toBe(saved);
    expect(one(saved)).toMatchObject({ name, value: saved });
  });

  // What people type in the inputs, as they type it (the input shows the
  // saved value's bare part): as before.
  it.each([
    ["LinkedIn", ["a", "al", "alice", "alice-b", "alice/"]],
    ["Github", ["a", "alice", "alice_b"]],
    ["Calendly", ["alice", "alice/", "alice/30min"]],
    ["Google Scholar", ["AbC", "AbC123"]],
    ["YouTube", ["@", "@alice"]],
    ["Discord", ["alice", "alice#0001"]],
    ["Mastodon", ["mastodon.social/@alice"]],
    ["Email", ["alice@example.org"]],
    ["Website", ["e", "example.com", "example.com/"]],
    ["XMPP", ["a", "alice@", "alice@example.org"]],
    ["Matrix", ["@", "@alice", "@alice:matrix.org"]],
  ] as [Social["name"], string[]][])("%s: typed values show as typed", (name, values) => {
    for (const typed of values) expect(getBareValue(name, getSavedValue(name, typed))).toBe(typed);
  });

  // Each keystroke saves, and the input shows the saved value's bare part.
  const typeIn = (name: Social["name"], text: string) =>
    [...text].reduce((shown, ch) => getBareValue(name, getSavedValue(name, shown + ch))!, "");
  it.each([
    ["Website", "http://example.com/x", "example.com/x"],
    ["Website", "https://example.com", "example.com"],
    ["Mastodon", "https://mastodon.social/@alice", "mastodon.social/@alice"],
    ["LinkedIn", "https://www.linkedin.com/in/alice", "alice"],
    ["Github", "github.com/alice", "alice"],
    ["XMPP", "xmpp:alice@example.org", "alice@example.org"],
    ["Matrix", "https://matrix.to/#/@alice:matrix.org", "@alice:matrix.org"],
  ] as [Social["name"], string, string][])("%s: a link typed key by key, %s, ends as %s", (name, text, shown) => {
    expect(typeIn(name, text)).toBe(shown);
  });

  it("saves what it saved before for a bare username", () => {
    expect(getSavedValue("LinkedIn", "alice")).toBe("linkedin.com/in/alice");
    expect(getSavedValue("Github", "alice")).toBe("github.com/alice");
    expect(getSavedValue("Google Scholar", "AbC")).toBe("scholar.google.com/citations?user=AbC");
    expect(getSavedValue("Discord", "alice#0001")).toBe("discord:alice#0001");
    expect(getSavedValue("Email", "alice@example.org")).toBe("alice@example.org");
  });
});

describe("a doubled link is repaired when read", () => {
  it.each([
    ["linkedin.com/in/https://www.linkedin.com/in/alice", "LinkedIn", "linkedin.com/in/alice"],
    ["linkedin.com/in/https://pl.linkedin.com/in/alice", "LinkedIn", "linkedin.com/in/alice"],
    ["linkedin.com/in/https:/www.linkedin.com/in/alice/", "LinkedIn", "linkedin.com/in/alice"],
    ["linkedin.com/in/www.linkedin.com/in/alice", "LinkedIn", "linkedin.com/in/alice"],
    ["linkedin.com/in/linkedin.com/in/https://linkedin.com/in/alice", "LinkedIn", "linkedin.com/in/alice"],
    ["github.com/https://github.com/alice", "Github", "github.com/alice"],
    ["x.com/https://twitter.com/alice", "X/Twitter", "x.com/alice"],
    ["calendly.com/https://calendly.com/alice/30min", "Calendly", "calendly.com/alice/30min"],
    ["t.me/https://t.me/alice", "Telegram", "t.me/alice"],
    ["soundcloud.com/https://soundcloud.com/alice", "SoundCloud", "soundcloud.com/alice"],
    ["scholar.google.com/citations?user=https://scholar.google.com/citations?user=AbC", "Google Scholar", "scholar.google.com/citations?user=AbC"],
  ])("%s → %s %s", (line, name, value) => {
    expect(one(line)).toEqual({ name, value, href: `https://${value}` });
  });

  it("keeps every value that isn't doubled exactly as it was", () => {
    for (const line of [
      "www.linkedin.com/in/alice", // its own "www."
      "linkedin.com/in/alice/", // its trailing slash
      "github.com/alice/repo",
      "x.com/alice?s=21",
      "github.com/https", // a name, not a link
      "pl.linkedin.com/in/alice", // its own country site, as it was
      "github.com/https://www.linkedin.com/in/alice", // another site's link: not guessed
    ])
      expect(one(line)).toEqual({ name: expect.any(String), value: line, href: new URL(`https://${line}`).href });
  });

  it("reads a link typed with its scheme, which used to be dropped", () => {
    expect(parseSocials(about("https://github.com/alice")) ?? []).toHaveLength(1);
    expect(one("https://github.com/alice")).toEqual({ name: "Github", value: "github.com/alice", href: "https://github.com/alice" });
    expect(one("http://example.com")).toEqual({ name: "Website", value: "example.com", href: "https://example.com/" });
    expect(one("mastodon:https://mastodon.social/@alice")).toMatchObject({ value: "mastodon:mastodon.social/@alice", href: "https://mastodon.social/@alice" });
  });

  it("repairs it as HN serves the about (entities), through getClientUser", () => {
    const encoded = about("linkedin.com/in/https://www.linkedin.com/in/alice").replace(/\//g, "&#x2F;");
    const user = getClientUser({ username: "alice", cityId: "R1", about: encoded, createdAt: 0, updatedAt: 0 } as never);
    expect(user.socials?.map((s) => s.url?.href)).toEqual(["https://linkedin.com/in/alice"]);
  });

  it("repairs a stored social (the city pages render those), and leaves the rest as they are", () => {
    const doubled = { name: "LinkedIn", value: "linkedin.com/in/https://www.linkedin.com/in/alice", url: "https://linkedin.com/in/https://www.linkedin.com/in/alice" };
    expect(repairStoredSocial(doubled)).toEqual({ name: "LinkedIn", value: "linkedin.com/in/alice", url: "https://linkedin.com/in/alice" });
    for (const fine of [
      { name: "LinkedIn", value: "www.linkedin.com/in/alice", url: "https://www.linkedin.com/in/alice" },
      { name: "Email", value: "alice@example.org" },
      { name: "Discord", value: "discord:alice" },
      { name: "Gone", value: "x" },
    ])
      expect(repairStoredSocial(fine)).toBe(fine);
  });
});

describe("no markup and no other scheme reaches a page", () => {
  const hostile = [
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "linkedin.com/in/javascript:alert(1)",
    "linkedin.com/in/https://javascript:alert(1)",
    'linkedin.com/in/https://www.linkedin.com/in/a"><script>alert(1)</script>',
    "linkedin.com/in/https://www.linkedin.com/in/a' onmouseover='alert(1)",
    "linkedin.com/in/https://www.linkedin.com/in/élise",
    "linkedin.com/in/https://www.linkedin.com/in/a\u202Eevil",
    "github.com/https://github.com/<img src=x onerror=alert(1)>",
    "https://exämple.com/\"><b>x</b>",
    "xmpp:<script>@example.org",
    'matrix:@a"><script>:x.org',
  ];

  it("every link is https, with no double quote, angle bracket, space or invisible character in it", () => {
    for (const s of parsed(...hostile)) {
      if (s.href === undefined) continue;
      expect(new URL(s.href).protocol).toBe("https:");
      expect(s.href).not.toMatch(/["<>\s\u202E\u200B]/); // percent-encoded ("'" stays, escaped in the attribute)
    }
  });

  it("renders as plain attributes and text: no element or attribute from the value, every link https", () => {
    const socials = parseSocials(about(...hostile)) ?? [];
    const html = renderToStaticMarkup(createElement(Socials, { socials }));
    const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
    expect(doc.querySelectorAll("script, img, b, iframe")).toHaveLength(0);
    for (const el of doc.body.querySelectorAll("*"))
      for (const a of el.getAttributeNames()) expect(a).not.toMatch(/^on/i);
    const links = [...doc.querySelectorAll("a")];
    expect(links.length).toBeGreaterThan(0);
    for (const a of links) expect(new URL(a.getAttribute("href")!).protocol).toBe("https:");
    expect(doc.querySelectorAll("li")).toHaveLength(socials.length);
  });

  it("keeps unicode as percent-encoding in a link", () => {
    expect(one("linkedin.com/in/https://www.linkedin.com/in/élise")).toEqual({
      name: "LinkedIn",
      value: "linkedin.com/in/élise",
      href: "https://linkedin.com/in/%C3%A9lise",
    });
  });
});

describe("XMPP and Matrix addresses", () => {
  it.each([
    "xmpp:alice@example.org",
    "xmpp:alice.b-c_d+e@chat.example.co.uk",
    "xmpp:élise@exämple.org",
    "xmpp:алиса@пример.рф",
    "matrix:@alice:matrix.org",
    "matrix:@alice.b=c-d/e+f_g:example.com:8448",
  ])("%s: kept, as text (no link)", (line) => {
    const s = one(line);
    expect(s).toEqual({ name: line.startsWith("xmpp") ? "XMPP" : "Matrix", value: line, href: undefined });
  });

  it.each([
    'xmpp:alice"@example.org',
    "xmpp:<script>@example.org",
    "xmpp:a lice@example.org",
    "xmpp:alice@example.org/phone", // a resource
    "xmpp:alice@localhost", // no TLD
    "xmpp:alice@\u202Eevil.com",
    "xmpp:al\u200Bice@example.org",
    "xmpp:@example.org",
    "xmpp:alice@bob@example.org",
    "xmpp:javascript:alert(1)@example.org",
    `xmpp:${"a".repeat(65)}@example.org`,
    "matrix:alice:matrix.org", // no "@"
    "matrix:@alice", // no server
    "matrix:@al ice:matrix.org",
    "matrix:@alice:matrix.org:99999",
    "matrix:@alice:javascript:alert(1)",
    'matrix:@a"><img src=x>:x.org',
    "matrix:@alice:mátrix.org", // server names are ASCII
    "matrix:@alice:\u202Ematrix.org",
  ])("%s: dropped", (line) => {
    expect(parsed(line)).toEqual([]);
  });

  it("an XMPP address on an allowed site's domain is XMPP, not a link to that site", () => {
    expect(one("xmpp:alice@github.com")).toEqual({ name: "XMPP", value: "xmpp:alice@github.com", href: undefined });
  });

  it("a bare address is still an email, as before", () => {
    expect(one("alice@example.org")).toEqual({ name: "Email", value: "alice@example.org", href: undefined });
  });

  it("renders as a copy button holding the bare address, escaped", () => {
    const html = renderToStaticMarkup(createElement(Socials, { socials: parseSocials(about("xmpp:élise@exämple.org", "matrix:@alice:matrix.org")) ?? [] }));
    expect(html).not.toContain("<a ");
    expect(html).toContain("<title>XMPP</title>");
    expect(html).toContain("<title>Matrix</title>");
  });
});
