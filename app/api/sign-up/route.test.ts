// @vitest-environment node
// POST /api/sign-up: an HN API error is never "no HN profile".
import { expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ after: () => {} }));
vi.mock("next/cache", () => ({ revalidateTag: () => {}, unstable_cache: (f: unknown) => f, updateTag: () => {} }));
vi.mock("@/app/_hybrid/render", () => ({ lib: {}, getRenderer: async () => ({}) }));
vi.mock("@/app/_hybrid/sweep", () => ({ maybeSweep: async () => {}, finishOneOffs: async () => {} }));
vi.mock("@/app/_db/Client", () => ({ docClient: { send: async () => { throw new Error("no table in this test"); } } }));

vi.stubGlobal("fetch", async (url: string | URL) => {
  if (String(url).includes("/v0/user/")) return new Response(JSON.stringify({ error: "Service Unavailable" }), { status: 503 });
  throw new Error(`unexpected fetch ${url}`);
});

it("asks to try again, rather than saying the profile doesn't exist, when HN's API errs", async () => {
  const { POST } = await import("@/app/api/sign-up/route");
  const r = await POST(new Request("https://api.meet.hn/api/sign-up", { method: "POST", body: JSON.stringify({ username: "member", formCity: { pickId: "N1" } }) }));
  const body = (await r.json()) as { success: boolean; message: string };
  expect(body.success).toBe(false);
  expect(body.message).toMatch(/try again/);
  expect(body.message).not.toMatch(/couldn't find/i);
});
