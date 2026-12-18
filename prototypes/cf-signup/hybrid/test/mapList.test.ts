// The map's list read again (next/mapList.ts): what changes on screen.
// Run: npx vitest run prototypes/cf-signup/hybrid/test (repo root).
import { describe, expect, it } from "vitest";

import { keepUnchanged, toCities } from "../../next/mapList";

const base = { places: [
  { id: "A", name: "Alpha", lat: 1, lon: 2, country: "X", countryCode: "XX" },
  { id: "B", name: "Beta", lat: 3, lon: 4 },
  { id: "C", name: "Gamma", lat: 5, lon: 6, links: 2 },
] };
const read = (counts: Record<string, number>, added: typeof base.places = []) => toCities(base, { counts, added });

describe("toCities", () => {
  it("lists the places with members, with their counts", () => {
    expect(read({ A: 2, C: 1 })).toEqual([
      { id: "A", name: "Alpha", hackers: 2, lat: 1, lon: 2, country: "X", countryCode: "XX" },
      { id: "C", name: "Gamma", hackers: 1, lat: 5, lon: 6, links: 2 },
    ]);
  });
  it("adds the places new since the deploy", () => {
    expect(read({ D: 1 }, [{ id: "D", name: "Delta", lat: 7, lon: 8 }]).map((c) => c.id)).toEqual(["D"]);
  });
});

describe("keepUnchanged", () => {
  it("keeps the shown list when nothing changed", () => {
    const shown = read({ A: 2, B: 1 });
    expect(keepUnchanged(shown, read({ A: 2, B: 1 }))).toBe(shown);
  });
  it("a new count: a new list, the other places' objects kept", () => {
    const shown = read({ A: 2, B: 1 });
    const next = keepUnchanged(shown, read({ A: 3, B: 1 }));
    expect(next).not.toBe(shown);
    expect(next[0]).toEqual({ ...shown[0], hackers: 3 });
    expect(next[0]).not.toBe(shown[0]);
    expect(next[1]).toBe(shown[1]);
  });
  it("a place joins or leaves the map: a new list", () => {
    const shown = read({ A: 2, B: 1 });
    const joined = keepUnchanged(shown, read({ A: 2, B: 1, C: 1 }));
    expect(joined.map((c) => c.id)).toEqual(["A", "B", "C"]);
    expect(joined[0]).toBe(shown[0]);
    const left = keepUnchanged(shown, read({ A: 2 }));
    expect(left.map((c) => c.id)).toEqual(["A"]);
    expect(left[0]).toBe(shown[0]);
  });
  it("the same places in another order: a new list (markers redrawn), objects kept", () => {
    const shown = read({ A: 2, B: 1 });
    const swapped = keepUnchanged(shown, [...shown].reverse().map((c) => ({ ...c })));
    expect(swapped).not.toBe(shown);
    expect(swapped[0]).toBe(shown[1]);
  });
});
