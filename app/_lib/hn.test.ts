// The HN check reads the profile of the username given, and only that one.
import { afterEach, describe, expect, it, vi } from "vitest";

import { getHnUser, HnUnavailable } from "@/app/_lib/hn";

const fetchMock = vi.fn(async (_url: string) => new Response(JSON.stringify({ id: "some_user-1", about: "x" })));
vi.stubGlobal("fetch", fetchMock);
afterEach(() => fetchMock.mockClear());

describe("getHnUser", () => {
  it("asks HN's API for that user", async () => {
    expect(await getHnUser("some_user-1")).toEqual({ id: "some_user-1", about: "x" });
    expect(fetchMock).toHaveBeenCalledWith("https://hacker-news.firebaseio.com/v0/user/some_user-1.json");
  });

  it.each(["x/../pg", "pg.json?x=", "a b", "x%2F..%2Fpg", ""])("refuses %j without asking HN, so it can't read another profile", async (name) => {
    expect(await getHnUser(name)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns the id HN has, which rows are keyed by", async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ id: "pg", about: "x" })));
    expect((await getHnUser("whatever"))?.id).toBe("pg");
  });

  it("is null when HN has no such user (its API answers null)", async () => {
    fetchMock.mockResolvedValueOnce(new Response("null"));
    expect(await getHnUser("nobody")).toBeNull();
  });

  it("drops a pasted tab, as the URL parser always did", async () => {
    await getHnUser("some_user\t");
    expect(fetchMock).toHaveBeenCalledWith("https://hacker-news.firebaseio.com/v0/user/some_user.json");
  });
});

// An HN error is never "no such user": delete would then remove the typed
// name's row, and sign-up would say the profile doesn't exist.
describe("getHnUser when HN's API errs", () => {
  it.each([
    ["an error status with a JSON body", () => new Response(JSON.stringify({ error: "Service Unavailable" }), { status: 503 })],
    ["an error status with null", () => new Response("null", { status: 500 })],
    ["a 200 that isn't a profile", () => new Response(JSON.stringify({ error: "Permission denied" }))],
    ["a 200 that isn't JSON", () => new Response("<html>busy</html>")],
  ])("throws HnUnavailable on %s", async (_, res) => {
    fetchMock.mockResolvedValueOnce(res());
    await expect(getHnUser("some_user")).rejects.toBeInstanceOf(HnUnavailable);
  });

  it("throws HnUnavailable when HN can't be reached", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    await expect(getHnUser("some_user")).rejects.toBeInstanceOf(HnUnavailable);
  });
});
