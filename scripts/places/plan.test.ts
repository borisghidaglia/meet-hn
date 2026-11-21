import { describe, expect, it } from "vitest";

import oldIds from "./data/old-ids.json";

import type { Item, Ops } from "../cityOps";
import {
  checkInvariants, invariantsHold, landing, planMissingRedirects, planOldIds, planRekeys, planRemoveUsers, planRenames, planWikidataMerges, usernameHash,
} from "./plan";

const city = (id: string, hackers: number, o: Record<string, unknown> = {}): Item => ({ entityType: "CITY", entityId: id, id, name: id, hackers, createdAt: 10, ...o });
const user = (name: string, cityId: string): Item => ({ entityType: "USER", entityId: name, username: name, cityId });
const redirect = (from: string, to: string): Item => ({ entityType: "REDIRECT", entityId: from, to });

// The table after `ops`, applied the way scripts/cityOps.ts applies them
// (pages put, redirects put, users moved, then counts recomputed from users).
function after(items: Item[], ops: Ops): Item[] {
  const key = (i: Item) => `${i.entityType}|${i.entityId}`;
  const t = new Map(items.map((i) => [key(i), { ...i }]));
  for (const c of ops.cityPuts) t.set(key(c.item), { ...c.item });
  for (const r of ops.redirectPuts) t.set(key(r.item), { ...r.item });
  for (const m of ops.userMoves) t.get(`USER|${m.username}`)!.cityId = m.to;
  for (const d of ops.cityDeletes) t.delete(key(d.before));
  for (const d of ops.userDeletes ?? []) t.delete(key(d.before));
  const out = [...t.values()];
  for (const c of out.filter((i) => i.entityType === "CITY"))
    c.hackers = out.filter((u) => u.entityType === "USER" && u.cityId === c.entityId).length;
  return out;
}

describe("planOldIds", () => {
  const items = [
    city("fr-Paris", 2), city("R7444", 5), city("us-Austin", 1),
    user("a", "fr-Paris"), user("b", "fr-Paris"), user("c", "us-Austin"),
    ...["d", "e", "f", "g", "h"].map((u) => user(u, "R7444")),
    redirect("Paris-old", "fr-Paris"),
  ];
  const targets = {
    "fr-Paris": { to: "R7444", oldName: "Paris" },
    "us-Austin": { to: "R113314", oldName: "Austin", create: { name: "Austin", country: "United States", lat: 30.27, lon: -97.74 } },
  };
  const ops = planOldIds(items, targets, 99);

  it("users only follow their page to the same place's OSM id", () => {
    expect(ops.userMoves).toEqual([
      { username: "a", from: "fr-Paris", to: "R7444" },
      { username: "b", from: "fr-Paris", to: "R7444" },
      { username: "c", from: "us-Austin", to: "R113314" },
    ]);
  });

  it("creates a missing OSM page (count from its users), merges into an existing one", () => {
    expect(ops.cityPuts.map((c) => [c.item.entityId, c.before ? "update" : "create"])).toEqual([["R7444", "update"], ["R113314", "create"]]);
    const t = after(items, ops);
    expect(t.find((i) => i.entityId === "R7444")!.hackers).toBe(7);
    expect(t.find((i) => i.entityId === "R113314")!.hackers).toBe(1);
  });

  it("every old link, also one that led to the old id, lands in one hop", () => {
    const r = checkInvariants(after(items, ops));
    expect(invariantsHold(r)).toBe(true);
    expect(r.nonOsmPages).toEqual([]);
    const t = after(items, ops);
    expect(t.find((i) => i.entityId === "Paris-old")!.to).toBe("R7444");
  });

  it("does nothing a second time", () => {
    const again = planOldIds(after(items, ops), targets, 99);
    expect(again.cityPuts.length + again.redirectPuts.length + again.userMoves.length + again.cityDeletes.length).toBe(0);
  });
});

describe("planWikidataMerges", () => {
  const items = [city("N1", 1, { wikidata: "Q8686" }), city("R2", 4, { wikidata: "Q8686" }), city("R3", 1), user("a", "N1"), ...["b", "c", "d", "e"].map((u) => user(u, "R2")), user("f", "R3")];

  it("merges the smaller page into the busier one when both share the item", () => {
    const { ops, skipped } = planWikidataMerges(items, [{ from: "N1", to: "R2", wikidata: "Q8686", name: "X" }]);
    expect(skipped).toEqual([]);
    expect(ops.userMoves).toEqual([{ username: "a", from: "N1", to: "R2" }]);
    expect(invariantsHold(checkInvariants(after(items, ops)))).toBe(true);
  });

  it("leaves pages without (the same) Wikidata alone", () => {
    const { ops, skipped } = planWikidataMerges(items, [{ from: "R3", to: "R2", wikidata: "Q8686", name: "Y" }]);
    expect(ops.userMoves).toEqual([]);
    expect(skipped[0]).toMatch(/Wikidata differs/);
  });
});

describe("planMissingRedirects", () => {
  const items = [city("R1", 1), user("a", "R1"), redirect("old", "R1")];
  it("adds a one-hop redirect; skips ids already a page or redirect", () => {
    const { ops, skipped } = planMissingRedirects(items, {
      "gone-1": { to: "old", why: "bio" }, // followed to R1
      R1: { to: "R1", why: "x" },
      old: { to: "R1", why: "x" },
      "gone-2": { to: "nowhere", why: "x" },
    });
    expect(ops.redirectPuts.map((r) => [r.item.entityId, r.item.to])).toEqual([["gone-1", "R1"]]);
    expect(skipped).toHaveLength(3);
  });
  it("landing follows a few hops, then gives up", () => {
    const cities = new Map([["R1", city("R1", 1)]]);
    expect(landing("a", cities, new Map([["a", "b"], ["b", "R1"]]))).toBe("R1");
    expect(landing("a", cities, new Map([["a", "b"], ["b", "a"]]))).toBeUndefined();
  });
});

describe("planRemoveUsers", () => {
  it("removes the user by hash, keeps their page with a recomputed count, and plans nothing a second time", () => {
    const items = [city("R1", 2), user("gone", "R1"), user("stays", "R1")];
    const removal = [{ sha256: usernameHash("gone"), place: "R1", why: "test" }];
    const { ops, notFound } = planRemoveUsers(items, removal);
    expect(ops.userDeletes!.map((d) => d.before.entityId)).toEqual(["gone"]);
    expect(notFound).toEqual([]);
    const next = after(items, ops);
    expect(next.find((i) => i.entityId === "R1")!.hackers).toBe(1);
    expect(invariantsHold(checkInvariants(next))).toBe(true);
    const again = planRemoveUsers(next, removal);
    expect(again.ops.userDeletes).toEqual([]);
    expect(again.notFound).toEqual(["R1"]);
  });
});

describe("planRenames", () => {
  const rename = { id: "N1", from: "Old", name: "New", fullName: "New, Region", why: "test" };
  it("renames the page in place, keeping its id, users and count, and plans nothing a second time", () => {
    const items = [city("N1", 1, { name: "Old", fullName: "Old, Region" }), user("u", "N1")];
    const { ops } = planRenames(items, [rename]);
    const next = after(items, ops);
    const page = next.find((i) => i.entityId === "N1")!;
    expect([page.name, page.fullName, page.hackers]).toEqual(["New", "New, Region", 1]);
    expect(invariantsHold(checkInvariants(next))).toBe(true);
    expect(planRenames(next, [rename]).ops.cityPuts).toEqual([]);
  });
  it("leaves a page alone whose name is neither the old nor the new one", () => {
    const r = planRenames([city("N1", 0, { name: "Other" })], [rename]);
    expect(r.ops.cityPuts).toEqual([]);
    expect(r.skipped).toEqual(['N1: is "Other", expected "Old"']);
  });
});

describe("checkInvariants", () => {
  it("catches negative and wrong counts, two-hop redirects, users off any page", () => {
    const r = checkInvariants([city("R1", -1), redirect("a", "b"), redirect("b", "R1"), user("u", "gone")]);
    expect(r.negative).toEqual(["R1"]);
    expect(r.countMismatch).toHaveLength(1);
    expect(r.redirectsNotOneHop).toEqual(["a → b"]);
    expect(r.usersOffPage).toEqual(["gone"]);
    expect(invariantsHold(r)).toBe(false);
  });
});

// The real data the old-ids step applies (decisions 7 and 12, docs/adr/0002).
describe("data/old-ids.json", () => {
  const targets = oldIds.targets as Record<string, { to: string; oldName: string; create?: { name: string } }>;

  it("Kerobokan stays Kerobokan (R17841136), not Kerobokan Kaja, though its old pin is in Kaja", () => {
    expect(targets["-8.6494174,115.1762415"]).toMatchObject({ to: "R17841136", oldName: "Kerobokan" });
    expect(Object.values(targets).some((t) => t.to === "R17841137")).toBe(false);
  });

  it("a created page keeps the name its users picked (only the postcode SK13 1EF becomes Padfield)", () => {
    const renamed = Object.values(targets).filter((t) => t.create && t.create.name !== t.oldName);
    expect(renamed.map((t) => [t.oldName, t.create!.name])).toEqual([["SK13 1EF", "Padfield"]]);
  });
});

// A merge onto a page that moves on in the same plan would strand its users
// on a page that is also a redirect.
describe("chains are refused", () => {
  const items = [city("R1", 1), city("R2", 1), city("R3", 1), user("a", "R1"), user("b", "R2"), user("c", "R3")];
  it("re-keys: R1 → R2 while R2 → R3", () => {
    expect(() => planRekeys(items, [{ from: "R1", to: "R2", create: {}, why: "x" }, { from: "R2", to: "R3", create: {}, why: "x" }])).toThrow(/chain/);
  });
  it("Wikidata merges: R1 → R2 while R2 → R3", () => {
    const w = { wikidata: "Q1", name: "x" };
    expect(() => planWikidataMerges(items, [{ from: "R1", to: "R2", ...w }, { from: "R2", to: "R3", ...w }])).toThrow(/chain/);
  });
});
