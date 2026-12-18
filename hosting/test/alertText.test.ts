// The batched alert email's text (app/_hybrid/alertText.ts).
import { describe, expect, it } from "vitest";

import { summary } from "../../app/_hybrid/alertText";

const at = Date.UTC(2026, 11, 4, 10, 0, 0);
describe("summary", () => {
  it("groups problems by city and lists fixes apart", () => {
    const { subject, text } = summary([
      { at, kind: "failed", cityId: "c1", usernames: ["u1"], reason: "timeout", page: "/city/c1/A" },
      { at, kind: "mismatch", cityId: "c1", listed: 3, count: 4 },
      { at, kind: "floor", cityId: "c2", username: "u2" },
      { at, kind: "countFixed", cityId: "c3", from: 5, to: 4 },
      { at, kind: "recovered", cityId: "c1", usernames: ["u1"] },
    ], 2, at);
    expect(subject).toBe("meet.hn: 3 problems, 2 fixed");
    expect(text).toMatch(/City c1:\n  - .*page not updated \(timeout\); waiting: u1 \/city\/c1\/A\n  - .*listed 3 but the count was 4/);
    expect(text).toContain("City c2:");
    expect(text).toContain("Fixed on their own:\n  - 2026-12-04 10:00:00 UTC city c3: count 5 → 4");
    expect(text).toContain("Notes still waiting now: 2.");
  });
  it("only fixes: says so in the subject", () => {
    expect(summary([{ at, kind: "countFixed", cityId: "c", from: 1, to: 0 }], 0, at).subject).toBe("meet.hn: 1 fixed on their own");
  });
  it("shows 10 problems per city, then a count", () => {
    const many = Array.from({ length: 14 }, (_, i) => ({ at, kind: "failed" as const, cityId: "c", usernames: [`u${i}`], reason: "r" }));
    const { text } = summary(many, 0, at);
    expect(text.match(/page not updated/g)).toHaveLength(10);
    expect(text).toContain("  …and 4 more.");
  });
  it("shows the first 20 cities in full, then a count", () => {
    const many = Array.from({ length: 25 }, (_, i) => ({ at, kind: "stuck" as const, cityId: `c${i}`, note: `n${i}`, reason: "r" }));
    const { text } = summary(many, 0, at);
    expect(text.match(/^City /gm)).toHaveLength(20);
    expect(text).toContain("…and 5 more cities (5 problems).");
  });
});
