import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/app/_db/Client", () => ({ docClient: {} }));

import { removalWrites, signUpWrites } from "@/app/_db/Membership";
import { DbUser } from "@/app/_db/schema";

const T = "CityUserTable-local";
const user = { username: "alice", cityId: "R2", about: "meet.hn/city/R2" };
const onR1: DbUser = { username: "alice", cityId: "R1", about: "", createdAt: 100, updatedAt: 100 };

const kinds = (items: ReturnType<typeof signUpWrites>["items"]) =>
  items.map((i) => (i.Put ? "put" : i.Delete ? "delete" : `${i.Update!.Key!.entityId} ${i.Update!.ExpressionAttributeValues![":one"] ? "+1" : "-1"}`));

describe("signUpWrites", () => {
  it("a new user: the user row only if none exists, and +1 on a page that exists", () => {
    const { items, result } = signUpWrites(T, user, undefined, undefined, 5);
    expect(result).toEqual({ kind: "added" });
    expect(kinds(items)).toEqual(["put", "R2 +1"]);
    expect(items[0]!.Put!.ConditionExpression).toBe("attribute_not_exists(entityId)");
    expect(items[0]!.Put!.Item).toMatchObject({ createdAt: 5, updatedAt: 5 });
    expect(items[1]!.Update!.ConditionExpression).toBe("attribute_exists(entityId)");
  });

  it("a move: one user row (never a second), +1 on the new page, a guarded -1 on the old", () => {
    const { items, result } = signUpWrites(T, user, onR1, { hackers: 3 }, 5);
    expect(result).toEqual({ kind: "moved", from: "R1" });
    expect(kinds(items)).toEqual(["put", "R2 +1", "R1 -1"]);
    expect(items[0]!.Put!.Item).toMatchObject({ entityId: "alice", cityId: "R2", createdAt: 100, updatedAt: 5 });
    expect(items[0]!.Put!.ConditionExpression).toBe("cityId = :from");
    expect(items[2]!.Update!.ConditionExpression).toBe("attribute_exists(entityId) AND hackers > :zero");
  });

  it("never takes a count below 0, nor touches a page that is gone", () => {
    expect(kinds(signUpWrites(T, user, onR1, { hackers: 0 }, 5).items)).toEqual(["put", "R2 +1"]);
    expect(kinds(signUpWrites(T, user, onR1, undefined, 5).items)).toEqual(["put", "R2 +1"]);
  });

  it("signing up again on the same page changes no count", () => {
    const { items, result } = signUpWrites(T, { ...user, cityId: "R1" }, onR1, undefined, 5);
    expect(result).toEqual({ kind: "same", from: "R1" });
    expect(kinds(items)).toEqual(["put"]);
  });
});

describe("removalWrites", () => {
  it("deletes the user still on the page read, with a guarded -1", () => {
    const items = removalWrites(T, onR1, { hackers: 1 });
    expect(kinds(items)).toEqual(["delete", "R1 -1"]);
    expect(items[0]!.Delete!.ConditionExpression).toBe("cityId = :c");
  });
  it("no -1 when the count is 0 already or the page is gone", () => {
    expect(kinds(removalWrites(T, onR1, { hackers: 0 }))).toEqual(["delete"]);
    expect(kinds(removalWrites(T, onR1, undefined))).toEqual(["delete"]);
  });
});
