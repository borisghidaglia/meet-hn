// The HN check reads the profile of the username given, and only that one.
import { afterEach, describe, expect, it, vi } from "vitest";

import { getHnUser } from "@/app/_actions/common/hn";

const fetchMock = vi.fn(async () => new Response(JSON.stringify({ about: "x" })));
vi.stubGlobal("fetch", fetchMock);
afterEach(() => fetchMock.mockClear());

describe("getHnUser", () => {
  it("asks HN's API for that user", async () => {
    expect(await getHnUser("some_user-1")).toEqual({ about: "x" });
    expect(fetchMock).toHaveBeenCalledWith("https://hacker-news.firebaseio.com/v0/user/some_user-1.json");
  });

  it.each(["x/../pg", "pg.json?x=", "a b", "x%2F..%2Fpg", ""])("refuses %j without asking HN, so it can't read another profile", async (name) => {
    expect(await getHnUser(name)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("drops a pasted tab, as the URL parser always did", async () => {
    await getHnUser("some_user\t");
    expect(fetchMock).toHaveBeenCalledWith("https://hacker-news.firebaseio.com/v0/user/some_user.json");
  });
});
