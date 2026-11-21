// The HN check reads the profile of the username given, and only that one.
import { afterEach, describe, expect, it, vi } from "vitest";

import { getHnUser } from "@/app/_actions/common/hn";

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
