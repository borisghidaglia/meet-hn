import { describe, expect, it } from "vitest";

import { parseTags } from "./Tags";

describe("parseTags", () => {
  it("reads the form's block", () => {
    expect(parseTags("Interests:\nProgramming, Science, Writing<p>---")).toEqual(["Programming", "Science", "Writing"]);
  });
  it("keeps the first tag after a blank line", () => {
    expect(parseTags("Interests:<p>Programming, Science, Writing<p>---")).toEqual(["Programming", "Science", "Writing"]);
  });
  it("reads tags on lines or paragraphs of their own", () => {
    expect(parseTags("Interests:\nProgramming\nScience<p>Writing<p>---")).toEqual(["Programming", "Science", "Writing"]);
  });
  it("drops what is not a tag", () => {
    expect(parseTags("Interests:<p>Programming, cool stuff, <i>Science</i><p>---")).toEqual(["Programming", "Science"]);
  });
});
