import { describe, expect, it } from "vitest";

import { revalidateHost } from "./revalidateHost";

describe("revalidateHost", () => {
  it("never posts to the live site from the local setup (LOCAL_ONLY)", () => {
    expect(() => revalidateHost({ LOCAL_ONLY: "1" })).toThrow(/refusing to revalidate https:\/\/meet\.hn/);
    expect(() => revalidateHost({ LOCAL_ONLY: "1", REVALIDATE_HOST: "https://meet.hn" })).toThrow();
    expect(() => revalidateHost({ LOCAL_ONLY: "1", REVALIDATE_HOST: "https://preview.vercel.app" })).toThrow();
    expect(revalidateHost({ LOCAL_ONLY: "1", REVALIDATE_HOST: "http://localhost:3077" })).toBe("http://localhost:3077");
  });

  it("outside the local setup: REVALIDATE_HOST, else localhost in development, else the live site", () => {
    expect(revalidateHost({ REVALIDATE_HOST: "http://localhost:3077" })).toBe("http://localhost:3077");
    expect(revalidateHost({ NODE_ENV: "development" })).toBe("http://localhost:3000");
    expect(revalidateHost({})).toBe("https://meet.hn");
  });
});
