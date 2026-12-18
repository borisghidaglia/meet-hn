// @vitest-environment node
// POST /api/delete: a name with no row costs the writer nothing, and an HN
// API error removes nothing.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ after: () => {} }));
vi.mock("next/cache", () => ({ revalidateTag: () => {}, unstable_cache: (f: unknown) => f, updateTag: () => {} }));
vi.mock("@/app/_hybrid/render", () => ({ lib: {}, getRenderer: async () => ({}) }));
vi.mock("@/app/_hybrid/sweep", () => ({ maybeSweep: async () => {}, finishOneOffs: async () => {} }));
vi.mock("@/app/_hybrid/limits", () => ({ readLimit: async () => undefined, limitMessage: () => null, limitWrite: () => ({}) }));
const db = vi.hoisted(() => ({ rows: new Map<string, { username: string; cityId: string }>(), sent: [] as unknown[] }));
vi.mock("@/app/_db/Membership", () => ({
  getUserFromDb: async (u: string) => db.rows.get(u),
  getCityFromDb: async () => undefined,
  removalWrites: () => [],
}));
vi.mock("@/app/_db/Client", () => ({ docClient: { send: async (c: unknown) => void db.sent.push(c) } }));

let hn: () => Response;
const writer: string[] = [];
vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
  const u = String(url);
  if (u.includes("/v0/user/")) return hn();
  writer.push(`${init?.method ?? "GET"} ${u}`); // everything else is the writer (R2 through it)
  return new Response(JSON.stringify({ places: [], updatedAt: 0, counts: {}, added: [] }), { headers: { etag: '"e"' } });
});

process.env.R2_SHIM_URL = "https://writer.invalid";
process.env.R2_SHIM_TOKEN = "t";
process.env.SITE_ORIGIN = "https://meet.hn";
process.env.DYNAMODB_TABLE = "test-table";

const del = async (username: string) => {
  const { POST } = await import("@/app/api/delete/route");
  const r = await POST(new Request("https://api.meet.hn/api/delete", { method: "POST", body: JSON.stringify({ username }) }));
  return (await r.json()) as { success: boolean; message: string };
};

beforeEach(() => {
  writer.length = 0;
  db.sent.length = 0;
  db.rows.clear();
});

describe("POST /api/delete", () => {
  it("answers 'not registered' for a name with no row, without calling the writer", async () => {
    hn = () => new Response("null"); // no such HN user
    for (let i = 0; i < 5; i++) {
      const r = await del(`nobody${i}`);
      expect(r).toMatchObject({ success: false, message: `nobody${i} isn't registered on meet.hn` });
    }
    expect(writer).toEqual([]);
    expect(db.sent).toEqual([]);
  });

  it.each([
    ["an error status", () => new Response(JSON.stringify({ error: "Service Unavailable" }), { status: 503 })],
    ["a 200 that isn't a profile", () => new Response(JSON.stringify({ error: "Permission denied" }))],
  ])("removes nothing when HN's API answers %s, though a row has the typed name", async (_, res) => {
    hn = res;
    db.rows.set("member", { username: "member", cityId: "c1" });
    const r = await del("member");
    expect(r.success).toBe(false);
    expect(r.message).toMatch(/try again/);
    expect(db.sent).toEqual([]);
    expect(writer).toEqual([]);
  });
});
