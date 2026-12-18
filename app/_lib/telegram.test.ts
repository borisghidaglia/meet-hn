// The sign-up notification is valid MarkdownV2 for any name and place:
// Telegram refuses the whole message over one bare reserved character, and
// HN names ("_", "-") and places ("-", ".", "(") have them.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import type { CityWithoutMetadata, UserWithoutMetadata } from "@/app/_db/schema";
import { notifySuspects, notifyUserAddition, notifyUserDeletion } from "@/app/_lib/telegram";

const RESERVED = "_*[]()~`>#+-=|{}.!\\";

// The MarkdownV2 rules the messages rely on: outside a link, every reserved
// character is escaped; a link is [text](target), its text escaped the same
// way, its target with only ")" and "\" escaped. Returns the first problem.
function markdownV2Problem(text: string): string | null {
  let i = 0;
  const escaped = () => (text[i] === "\\" ? ((i += 2), true) : false);
  while (i < text.length) {
    if (escaped()) continue;
    if (text[i] !== "[") {
      if (RESERVED.includes(text[i]!)) return `bare ${JSON.stringify(text[i])} at ${i}: ${text.slice(Math.max(0, i - 20), i + 20)}`;
      i++;
      continue;
    }
    i++; // the link's text
    while (i < text.length && text[i] !== "]") {
      if (escaped()) continue;
      if (RESERVED.includes(text[i]!)) return `bare ${JSON.stringify(text[i])} in a link's text at ${i}`;
      i++;
    }
    if (text[i + 1] !== "(") return `link without a target at ${i}`;
    i += 2; // the link's target
    while (i < text.length && text[i] !== ")") if (!escaped()) i++;
    if (i >= text.length) return "unclosed link target";
    i++;
  }
  return null;
}

const sent = vi.fn();
beforeEach(() => {
  sent.mockReset();
  vi.stubEnv("TELEGRAM_BOT_TOKEN", "t");
  vi.stubEnv("TELEGRAM_CHAT_ID", "c");
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: { body: string }) => {
    sent(JSON.parse(init.body).text);
    return new Response(JSON.stringify({ ok: true }));
  }));
});
const lastText = (): string => sent.mock.calls.at(-1)![0];

const user = (username: string, about = "") => ({ username, cityId: "R1", about }) as unknown as UserWithoutMetadata;
const city = (name: string, country: string, id = "R1") => ({ id, name, country, fullName: `${name}, ${country}` }) as unknown as CityWithoutMetadata;

describe("notifyUserAddition", () => {
  it.each([
    ["alice", "Paris", "France"], // nothing to escape: as before
    ["_alice_", "Paris", "France"], // a name's "_" (Telegram: "can't parse entities")
    ["bob-x", "Paris", "France"],
    ["carol_b-c", "Aix-en-Provence", "France"], // a place's "-"
    ["dave", "St. Louis", "United States"], // a place's "."
    ["erin", "Nha Trang (old)", "Viet Nam"], // a place's "(" and ")"
    ["frank", "Saint-Pierre", "Saint Pierre & Miquelon!"],
  ])("%s in %s, %s: valid MarkdownV2, naming them as they are", async (username, name, country) => {
    await notifyUserAddition(user(username), city(name, country));
    const text = lastText();
    expect(markdownV2Problem(text)).toBeNull();
    const unescape = (s: string) => s.replace(/\\(.)/g, "$1");
    expect(unescape(text)).toContain(`User: [${username}](https://news.ycombinator.com/user?id=${username})`);
    expect(unescape(text)).toContain(`City: [${name}, ${country}]`);
  });

  it("socials and interests with reserved characters (and a backslash) stay valid", async () => {
    await notifyUserAddition(user("alice_b", "meet.hn/city/R1\n\nSocials:\n- github.com/alice_b\n\nInterests:\nC++, a\\b, rust-lang"), city("Paris", "France"));
    expect(markdownV2Problem(lastText())).toBeNull();
  });

  it("a page path with a \")\" stays inside its link target", async () => {
    await notifyUserAddition(user("alice"), city("Name (x)", "Y", "R1"));
    expect(markdownV2Problem(lastText())).toBeNull();
    expect(lastText()).toContain("(https://meet.hn/city/R1/Name-(x\\))");
  });
});

describe("the other notifications (unchanged): valid MarkdownV2", () => {
  it("deletion of a name with _ and -", async () => {
    await notifyUserDeletion("_bob-x_");
    expect(markdownV2Problem(lastText())).toBeNull();
  });
  it("suspected duplicates", async () => {
    await notifySuspects(city("Aix-en-Provence", "France", "48.1,2.3"), [{ pageId: "pl-Łódź", reason: "same name (2 km)" }]);
    expect(markdownV2Problem(lastText())).toBeNull();
  });
});
