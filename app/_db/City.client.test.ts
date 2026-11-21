// The known places (app/places.json) are fetched once per visit, and a failed
// load is retried on the next search focus instead of leaving the list empty.
import { describe, expect, it, vi } from "vitest";

import { loadKnownPlaces } from "@/app/_db/City.client";

describe("loadKnownPlaces", () => {
  it("tries again after an error status, then keeps the list", async () => {
    const places = [{ id: "R71525", name: "Paris", fullName: "Paris, France", hackers: 3 }];
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("", { status: 503 }))
      .mockResolvedValue(new Response(JSON.stringify(places)));
    vi.stubGlobal("fetch", fetchMock);
    expect(await loadKnownPlaces()).toEqual([]);
    expect(await loadKnownPlaces()).toEqual(places);
    expect(await loadKnownPlaces()).toEqual(places);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
