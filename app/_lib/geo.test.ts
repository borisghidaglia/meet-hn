import { describe, expect, it } from "vitest";

import { cityGeo, distanceKm } from "./geo";

describe("cityGeo", () => {
  it("reads legacy lat,lon ids and explicit fields", () => {
    expect(cityGeo({ id: "48.85,2.35", name: "Paris", hackers: 1 })).toMatchObject({ lat: 48.85, lon: 2.35 });
    expect(cityGeo({ id: "R71525", name: "Paris", hackers: 1, lat: 1, lon: 2 })).toMatchObject({ lat: 1, lon: 2 });
    expect(cityGeo({ id: "fr-Paris", name: "Paris", hackers: 1 })).toBeNull();
  });
  it("distanceKm is roughly right (Manhattan–Brooklyn ≈ 14 km centre to centre)", () => {
    expect(distanceKm({ lat: 40.7831, lon: -73.9712 }, { lat: 40.6526, lon: -73.9497 })).toBeCloseTo(14.6, 0);
  });
});
