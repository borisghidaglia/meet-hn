import { describe, expect, it } from "vitest";

import { aboutText } from "./aboutText";

const toulouse = { id: "R35738", name: "Toulouse" };

// The exact text the sign-up form produced before the move panel shared it.
describe("aboutText", () => {
  it("link, socials and interests, sorted, with the blank lines HN reads", () => {
    expect(
      aboutText(toulouse, [["X", "x.com/jdoe"], ["GitHub", "github.com/jdoe"]], ["Web Development", "Startups"]),
    ).toBe("meet.hn/city/R35738/Toulouse\n\nSocials:\n- github.com/jdoe\n- x.com/jdoe\n\nInterests:\nStartups, Web Development\n\n---\n");
  });
  it("the link alone when there is nothing else", () => {
    expect(aboutText(toulouse, [["GitHub", ""]], [])).toBe("meet.hn/city/R35738/Toulouse");
  });
  it("interests only, and empty socials skipped", () => {
    expect(aboutText(toulouse, [["GitHub", ""]], ["Rust"])).toBe("meet.hn/city/R35738/Toulouse\n\nInterests:\nRust\n\n---\n");
  });
  it("names with spaces keep their dashes", () => {
    expect(aboutText({ id: "R1", name: "New York" }, [], [])).toBe("meet.hn/city/R1/New-York");
  });
});
