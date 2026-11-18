import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import NotFound from "./not-found";

// Next renders app/not-found.tsx along with every page. When it called
// redirect("/") while rendering on the server, every page load carried a
// failed component, and React's dev performance track then threw "Failed to
// execute 'measure' on 'Performance': ... cannot have a negative time stamp"
// in the dev overlay. That error needs a real Chrome with its timings (it
// doesn't show in the headless e2e browser), so this pins its cause: the
// page renders without redirecting, and the redirect is a browser one.
describe("app/not-found.tsx", () => {
  it("renders without redirecting on the server", () => {
    expect(() => NotFound()).not.toThrow();
  });

  it("leaves the redirect to a client component", () => {
    const src = fs.readFileSync(path.resolve(__dirname, "../components/RedirectHome.tsx"), "utf8");
    expect(src.trimStart().startsWith('"use client"')).toBe(true);
    expect(src).toMatch(/redirect\("\/"\)/);
  });
});
