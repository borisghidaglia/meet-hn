// The user row is keyed by the profile HN returned, never by what was typed:
// a row's name and its about always come from the same profile.
import { beforeEach, describe, expect, it, vi } from "vitest";

const hn = vi.hoisted(() => ({ user: null as null | { id: string; about?: string } }));
const saveSignUp = vi.hoisted(() => vi.fn(async (_u: { username: string }) => ({ kind: "added" as const })));
const removeSignUp = vi.hoisted(() => vi.fn(async (username: string) => ({ username, cityId: "R1" })));

vi.mock("@/app/_actions/common/hn", () => ({ getHnUser: vi.fn(async () => hn.user) }));
vi.mock("@/app/_db/Membership", () => ({ saveSignUp, removeSignUp }));
vi.mock("next/cache", () => ({ updateTag: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/app/_lib/telegram", () => ({ notifyUserAddition: vi.fn(), notifyUserDeletion: vi.fn(), notifySuspects: vi.fn() }));
vi.mock("@/app/_db/City", () => ({ citiesChanged: vi.fn(), getCity: vi.fn(async () => ({ id: "R1" })), saveCity: vi.fn() }));
vi.mock("@/app/_db/Place", () => ({ logSuspect: vi.fn(), writeRedirect: vi.fn() }));
vi.mock("@/app/_db/signUpPlan", () => ({
  planSignUp: vi.fn(async () => ({
    pickId: "R1", pageId: "R1", matchedPageId: null, resolution: "page", create: false, suspects: [],
    city: { id: "R1", name: "Somewhere", hackers: 0 },
    dir: { page: (id: string) => id === "R1", redirect: () => undefined },
  })),
}));

const { addUser } = await import("@/app/_actions/addUser");
const { deleteUser } = await import("@/app/_actions/deleteUser");
const form = (username: string) => {
  const f = new FormData();
  f.set("username", username);
  return f;
};

beforeEach(() => {
  saveSignUp.mockClear();
  removeSignUp.mockClear();
});

describe("sign-up", () => {
  it.each(["x/../pg", "\tpg", "pg\n"])("saves the row under the id HN returned, not the name typed (%j)", async (typed) => {
    hn.user = { id: "pg", about: "meet.hn/city/R1/Somewhere" };
    await addUser({ id: "R1", pickId: "R1" } as never, undefined, form(typed));
    expect(saveSignUp).toHaveBeenCalledTimes(1);
    expect(saveSignUp.mock.calls[0]?.[0].username).toBe("pg");
  });
});

describe("delete", () => {
  it("removes the row of the profile HN returned", async () => {
    hn.user = { id: "pg" }; // an empty about
    await deleteUser(undefined, form("pg\t"));
    expect(removeSignUp).toHaveBeenCalledWith("pg");
  });

  it("removes the exact name typed when HN has no such profile", async () => {
    hn.user = null;
    await deleteUser(undefined, form("x/../pg"));
    expect(removeSignUp).toHaveBeenCalledWith("x/../pg");
  });

  it("refuses while the profile still links meet.hn", async () => {
    hn.user = { id: "pg", about: "meet.hn/city/R1/Somewhere" };
    expect((await deleteUser(undefined, form("pg"))).wait).toBe(true);
    expect(removeSignUp).not.toHaveBeenCalled();
  });
});
