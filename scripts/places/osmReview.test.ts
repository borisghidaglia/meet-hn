import { describe, expect, it } from "vitest";

import type { Item } from "../cityOps";
import { Candidate, OsmState, reviewOsm } from "./osmReview";
import { checkInvariants, invariantsHold, planRekeys } from "./plan";

const NOW = Date.parse("2026-11-17T12:00:00Z");
const city = (id: string, name: string, o: Record<string, unknown> = {}): Item => ({ entityType: "CITY", entityId: id, id, name, fullName: `${name}, Country`, hackers: 1, createdAt: 10, ...o });
const user = (name: string, cityId: string): Item => ({ entityType: "USER", entityId: name, username: name, cityId });
const live = (tags: Record<string, string>): OsmState => ({ status: "live", version: 2, timestamp: "2026-11-17T10:00:00Z", tags });
const review = (items: Item[], osm: Record<string, OsmState>, cands: Record<string, Candidate[]> = {}) =>
  reviewOsm(items, new Map(Object.entries(osm)), new Map(Object.entries(cands)), NOW);

describe("reviewOsm", () => {
  it("Milan-style vandalism (live, tags wiped) proposes nothing", () => {
    const r = review([city("R44915", "Milan", { wikidata: "Q490" }), user("u", "R44915")], { R44915: live({}) });
    expect(r.findings.map((f) => f.kind)).toEqual(["no-name"]);
    expect(r.proposals).toEqual({ renames: [], rekeys: [] });
  });

  it("a live object whose names include the page's (any language, accents aside) is fine", () => {
    const r = review([city("R1", "Giessen")], { R1: live({ name: "Gießen", "name:en": "Giessen" }) });
    expect(r.findings).toEqual([]);
  });

  it("a renamed object gets a rename proposal, nothing else", () => {
    const r = review([city("N1", "Bắc Ninh")], { N1: live({ name: "Kinh Bắc", "name:en": "Kinh Bac" }) });
    expect(r.findings.map((f) => f.kind)).toEqual(["name-differs"]);
    expect(r.proposals.renames).toMatchObject([{ id: "N1", from: "Bắc Ninh", name: "Kinh Bac", fullName: "Kinh Bac, Country" }]);
    expect(r.proposals.rekeys).toEqual([]);
  });

  it("a deletion under 7 days old waits (it may be reverted)", () => {
    const r = review([city("R1", "Paris", { wikidata: "Q90" })], { R1: { status: "deleted", deletedAt: "2026-11-15T00:00:00Z", lastTags: {} } }, { R1: [{ id: "R2", tags: {} }] });
    expect(r.findings.map((f) => f.kind)).toEqual(["deleted-recent"]);
    expect(r.proposals.rekeys).toEqual([]);
  });

  it("an older deletion with exactly one live object carrying its Wikidata proposes a re-key that keeps name and spot", () => {
    const items = [city("R1", "Paris", { wikidata: "Q90", lat: 48.85, lon: 2.35 }), user("u", "R1")];
    const r = review(items, { R1: { status: "deleted", deletedAt: "2026-11-01T00:00:00Z", lastTags: {} } }, { R1: [{ id: "R2", tags: { wikidata: "Q90" } }] });
    expect(r.proposals.rekeys).toMatchObject([{ from: "R1", to: "R2", create: { name: "Paris", lat: 48.85, wikidata: "Q90" } }]);
    // Applied by hand later: users follow, the old id redirects in one hop.
    const ops = planRekeys(items, r.proposals.rekeys, NOW);
    expect(ops.userMoves).toEqual([{ username: "u", from: "R1", to: "R2" }]);
    expect(ops.redirectPuts.map((p) => [p.item.entityId, p.item.to])).toEqual([["R1", "R2"]]);
    expect(ops.cityPuts[0]!.item).toMatchObject({ entityId: "R2", id: "R2", name: "Paris", createdAt: 10 });
  });

  it("no Wikidata, or several candidates: no proposal, a person decides", () => {
    const gone: OsmState = { status: "deleted", deletedAt: "2026-11-01T00:00:00Z", lastTags: {} };
    const r = review([city("R1", "A"), city("R3", "B", { wikidata: "Q1" })], { R1: gone, R3: gone }, { R3: [{ id: "R4", tags: {} }, { id: "N5", tags: {} }] });
    expect(r.findings.map((f) => f.kind)).toEqual(["deleted-no-successor", "deleted-no-successor"]);
    expect(r.proposals.rekeys).toEqual([]);
  });

  it("reports redirects that are not one hop to a live page", () => {
    const items = [city("R1", "A"), { entityType: "REDIRECT", entityId: "x", to: "y" }, { entityType: "REDIRECT", entityId: "y", to: "R1" }];
    expect(review(items, { R1: live({ name: "A" }) }).redirectProblems.notOneHop).toEqual(["x → y"]);
  });
});

describe("planRekeys", () => {
  it("is idempotent and keeps every invariant", () => {
    const items = [city("R1", "Paris", { wikidata: "Q90" }), user("u", "R1"), { entityType: "REDIRECT", entityId: "old", to: "R1" } as Item];
    const rekey = { from: "R1", to: "R2", create: { name: "Paris", fullName: "Paris, Country", wikidata: "Q90" }, why: "test" };
    const ops = planRekeys(items, [rekey], NOW);
    // The older redirect moves on too, so it stays one hop.
    expect(ops.redirectPuts.map((p) => [p.item.entityId, p.item.to]).sort()).toEqual([["R1", "R2"], ["old", "R2"]]);
    const t = new Map(items.map((i) => [`${i.entityType}|${i.entityId}`, { ...i }]));
    for (const c of ops.cityPuts) t.set(`CITY|${c.item.entityId}`, { ...c.item });
    for (const p of ops.redirectPuts) t.set(`REDIRECT|${p.item.entityId}`, { ...p.item });
    for (const m of ops.userMoves) t.get(`USER|${m.username}`)!.cityId = m.to;
    for (const d of ops.cityDeletes) t.delete(`CITY|${d.before.entityId}`);
    const next = [...t.values()];
    next.find((i) => i.entityId === "R2")!.hackers = 1;
    expect(invariantsHold(checkInvariants(next))).toBe(true);
    const again = planRekeys(next, [rekey], NOW);
    expect(again.cityPuts.length + again.userMoves.length + again.redirectPuts.length + again.cityDeletes.length).toBe(0);
  });
});
