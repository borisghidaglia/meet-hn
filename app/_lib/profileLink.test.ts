import { describe, expect, it } from "vitest";

import type { Place } from "./nominatim";
import { noHnProfileMessage, noMeetHnLinkMessage, placeLabel, profileMismatchMessage } from "./profileLink";

const cities = new Map([["R35738", { name: "Toulouse" }], ["R71525", { name: "Paris" }]]);
const redirects = new Map([["43.6044622,1.4442469", "R35738"], ["fr-Toulouse", "R35738"]]);
const dir = { page: (id: string) => cities.get(id) as Place | undefined, redirect: (id: string) => redirects.get(id), cities };

describe("profileMismatchMessage", () => {
  it("names both places, an old id resolved to its current page", () => {
    expect(profileMismatchMessage("43.6044622,1.4442469", { id: "R71525", name: "Paris" }, dir)).toBe(
      "Your HN profile links to Toulouse (R35738), but you picked Paris (R71525). " +
        "If you just changed your profile, HN can take a minute to show it: wait a moment, then try again.",
    );
  });
  it("shows a page id with its name, and an unknown id as it is", () => {
    expect(placeLabel("R35738", dir)).toBe("Toulouse (R35738)");
    expect(placeLabel("fr-Toulouse", dir)).toBe("Toulouse (R35738)");
    expect(placeLabel("N999", dir)).toBe("N999");
  });
  it("falls back to the picked id when the pick has no name yet", () => {
    expect(profileMismatchMessage("R35738", { id: "N123" }, dir)).toContain("but you picked N123.");
  });
});

describe("the messages before any link is read", () => {
  it("says what was checked, what is missing, and that HN can lag", () => {
    expect(noHnProfileMessage("pg")).toBe(
      "We couldn't find the HN profile pg. Check the spelling of your HN username, " +
        "capitals included: HN usernames are case-sensitive. " +
        "If you just created your account, HN can take a minute to show it: wait a moment, then try again.",
    );
    expect(noMeetHnLinkMessage("pg", "empty")).toBe(
      'We checked the "about" of the HN profile pg: it\'s empty, so it has no meet.hn link yet. ' +
        "Paste your meet.hn text into it and save. If you just did, HN can take a minute to show it: wait a moment, then try again.",
    );
    expect(noMeetHnLinkMessage("pg", "no link")).toBe(
      'We checked the "about" of the HN profile pg: it has no meet.hn link yet. ' +
        "Paste your meet.hn text into it and save. If you just did, HN can take a minute to show it: wait a moment, then try again.",
    );
  });
});
