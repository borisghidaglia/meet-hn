import { describe, expect, it } from "vitest";

import { contains, decodeOutline, encodeOutline, fitsInside, forStorage, kmAtLeast, kmFromOutline, outlineOf } from "./outline";

// A square, lon/lat from w,s to e,n, as a one-polygon outline.
const square = (w: number, s: number, e: number, n: number, holes: number[][][] = []) =>
  outlineOf({ type: "Polygon", coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]], ...holes] })!;

describe("outline", () => {
  const big = square(0, 0, 1, 1);

  it("reads Polygon and MultiPolygon, not points or lines", () => {
    expect(big).toHaveLength(1);
    expect(outlineOf({ type: "MultiPolygon", coordinates: [big[0], square(2, 2, 3, 3)[0]] })).toHaveLength(2);
    expect(outlineOf({ type: "Point", coordinates: [1, 2] })).toBeNull();
    expect(outlineOf({ type: "LineString", coordinates: [[1, 2], [3, 4]] })).toBeNull();
    expect(decodeOutline(encodeOutline(big))).toEqual(big);
  });

  it("knows inside from outside, holes included", () => {
    const ring = square(0, 0, 1, 1, [[[0.4, 0.4], [0.6, 0.4], [0.6, 0.6], [0.4, 0.6], [0.4, 0.4]]]);
    expect(contains(ring, 0.2, 0.2)).toBe(true);
    expect(contains(ring, 0.5, 0.5)).toBe(false);
    expect(contains(ring, 1.5, 0.5)).toBe(false);
  });

  it("measures from the edge: 0 inside, ~111 km a degree of latitude away", () => {
    expect(kmFromOutline(big, 0.5, 0.5)).toBe(0);
    expect(kmFromOutline(big, 2, 0.5)).toBeCloseTo(111.2, 0);
    expect(kmAtLeast(big, 2, 0.5)).toBeLessThanOrEqual(kmFromOutline(big, 2, 0.5));
  });

  it("a place fits inside another, also when they share an edge (simplified a little differently)", () => {
    expect(fitsInside(square(0.2, 0.2, 0.5, 0.5), big)).toBe(true);
    expect(fitsInside(square(0, 0, 0.5, 1.004), big)).toBe(true); // 0.4 km over the shared edge
    expect(fitsInside(square(0.5, 0.5, 1.5, 1.5), big)).toBe(false);
    expect(fitsInside(big, square(0.2, 0.2, 0.5, 0.5))).toBe(false);
  });

  it("an outline too big for one item is simplified further, else kept as is", () => {
    const wiggly = outlineOf({
      type: "Polygon",
      coordinates: [[...Array.from({ length: 2000 }, (_, i) => [i / 1000, (i % 2) * 0.001]), [2, 1], [0, 1], [0, 0]]],
    })!;
    expect(forStorage(wiggly)).toBe(wiggly);
    const small = forStorage(wiggly, 2000)!;
    expect(encodeOutline(small).length).toBeLessThanOrEqual(2000);
    expect(contains(small, 0.5, 1)).toBe(true);
  });
});
