import { describe, expect, it } from "vitest";

import { aboutText } from "@/components/aboutText";
import { parseAboutText } from "@/components/parseAboutText";

const toulouse = { id: "R35738", name: "Toulouse" };

describe("parseAboutText", () => {
  it("reads back what the form builds", () => {
    const text = aboutText(
      toulouse,
      [
        ["X/Twitter", "x.com/jdoe"],
        ["Github", "github.com/jdoe"],
      ],
      ["Web Development", "Startups"],
    );
    expect(parseAboutText(text)).toEqual({
      placeId: "R35738",
      socials: [
        ["Github", "github.com/jdoe"],
        ["X/Twitter", "x.com/jdoe"],
      ],
      tags: ["Startups", "Web Development"],
    });
  });

  it("reads a link alone, an https link, and Windows line breaks", () => {
    expect(parseAboutText("meet.hn/city/R35738/Toulouse\n")).toEqual({
      placeId: "R35738",
      socials: [],
      tags: [],
    });
    expect(
      parseAboutText("https://meet.hn/city/R35738/Toulouse")?.placeId,
    ).toBe("R35738");
    const crlf = aboutText(toulouse, [], ["Startups"]).replace(/\n/g, "\r\n");
    expect(parseAboutText(crlf)?.tags).toEqual(["Startups"]);
  });

  it("reads an old coordinate id", () => {
    expect(
      parseAboutText("meet.hn/city/43.6044622,1.4442469/Toulouse")?.placeId,
    ).toBe("43.6044622,1.4442469");
  });

  it("ignores anything else", () => {
    for (const text of [
      "",
      "hello",
      "see meet.hn/city/R35738/Toulouse",
      "meet.hn/city/R35738/Toulouse\nSocials:\n- github.com/jdoe\n\n---",
      "meet.hn/city/R35738/Toulouse\n\nSocials:\n- github.com/jdoe",
      "meet.hn/city/R35738/Toulouse\n\nI like cats\n\n---",
      "meet.hn/city/R35738/Toulouse\n\nSocials:\ngithub.com/jdoe\n\n---",
    ])
      expect(parseAboutText(text), text).toBeUndefined();
  });
});
