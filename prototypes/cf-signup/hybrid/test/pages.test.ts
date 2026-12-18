// The data file's rules (app/_hybrid/pages.ts): what every publish and the
// deploy rely on. Run: npx vitest run prototypes/cf-signup/hybrid/test (repo root).
import { describe, expect, it } from "vitest";

import * as P from "../app/_hybrid/pages";

const parse: P.ParseAbout = (about) => ({ socials: about ? [{ name: "x", value: about }] : null, tags: null });
const row = (username: string, updatedAt: number, cityId = "c1", about = ""): P.Row => ({ username, cityId, about, updatedAt });
const entry = (username: string, updatedAt: number, about = "") => P.entryOf(row(username, updatedAt, "c1", about), parse);

describe("applyChanges", () => {
  const members = [entry("a", 1), entry("b", 2)];
  it("adds a joiner in page order", () => {
    expect(P.applyChanges(members, "c1", [{ username: "z", row: row("z", 0) }], parse).map((m) => m.username)).toEqual(["z", "a", "b"]);
  });
  it("removes a leaver (no row) and a mover (row on another city)", () => {
    expect(P.applyChanges(members, "c1", [{ username: "a", row: null }, { username: "b", row: row("b", 5, "c2") }], parse)).toEqual([]);
  });
  it("replaces an edit, moving it to the end", () => {
    const out = P.applyChanges(members, "c1", [{ username: "a", row: row("a", 9, "c1", "new") }], parse);
    expect(out.map((m) => [m.username, m.updatedAt])).toEqual([["b", 2], ["a", 9]]);
    expect(out[1]!.socials).toEqual([{ name: "x", value: "new" }]);
  });
  it("is idempotent: applying the same change twice changes nothing more", () => {
    const once = P.applyChanges(members, "c1", [{ username: "z", row: row("z", 3) }], parse);
    expect(P.applyChanges(once, "c1", [{ username: "z", row: row("z", 3) }], parse)).toEqual(once);
  });
  it("orders ties by name", () => {
    expect(P.applyChanges([], "c1", [{ username: "b", row: row("b", 1) }, { username: "a", row: row("a", 1) }], parse).map((m) => m.username)).toEqual(["a", "b"]);
  });
  it("leaves the input untouched", () => {
    const before = JSON.stringify(members);
    P.applyChanges(members, "c1", [{ username: "a", row: null }], parse);
    expect(JSON.stringify(members)).toBe(before);
  });
});

describe("rebuild", () => {
  it("toConfirm names everyone the index and the file disagree on", () => {
    const index = [row("a", 1), row("b", 2), row("c", 3)];
    const file = [entry("a", 1), entry("b", 7), entry("d", 4)];
    expect(P.toConfirm(index, file)).toEqual(["b", "c", "d"]);
  });
  it("toConfirm: nothing when they agree", () => {
    expect(P.toConfirm([row("a", 1)], [entry("a", 1)])).toEqual([]);
  });
  it("rebuilt takes the strongly read rows over the index", () => {
    const index = [row("a", 1), row("b", 2), row("gone", 3)];
    const confirmed = new Map<string, P.Row | null>([["b", row("b", 8)], ["gone", null], ["late", row("late", 5)], ["moved", row("moved", 6, "c2")]]);
    expect(P.rebuilt("c1", index, confirmed, parse).map((m) => [m.username, m.updatedAt])).toEqual([["a", 1], ["late", 5], ["b", 8]]);
  });
  it("rebuilt ignores index rows of another city", () => {
    expect(P.rebuilt("c1", [row("a", 1, "c2")], new Map(), parse)).toEqual([]);
  });
  it("sameMembers compares content and order", () => {
    expect(P.sameMembers([entry("a", 1)], [entry("a", 1)])).toBe(true);
    expect(P.sameMembers([entry("a", 1), entry("b", 2)], [entry("b", 2), entry("a", 1)])).toBe(false);
  });
});

describe("page files", () => {
  it("pageKeys: three keys from the city's id alone", () => {
    expect(P.pageKeys("R123")).toEqual({
      html: "city/R123.html", rsc: "city/R123.rsc", tree: "city/R123.segments/_tree.segment.rsc",
    });
    expect(P.redirectKey("-1.5,36.8")).toBe("city/-1.5,36.8.html");
  });
  // The script, run as a browser would on `href`: the address it puts in the bar, or null.
  const runIn = (html: string, href: string) => {
    const script = html.match(/<script>(.*?)<\/script>/)![1]!;
    const u = new URL(href);
    let to: string | null = null;
    const location = { href, pathname: u.pathname, search: u.search, hash: u.hash };
    new Function("location", "history", script)(location, { replaceState: (_s: unknown, _t: string, x: string) => (to = x) });
    return to;
  };
  it("withOwnAddress: first in the head, the page's own address in the bar from any other", () => {
    const html = P.withOwnAddress("<!DOCTYPE html><html><head><meta charset=\"utf-8\"></head></html>", "/city/R1/S%C3%A3o-Paulo");
    expect(html.startsWith("<!DOCTYPE html><html><head><script>")).toBe(true);
    const at = (p: string) => runIn(html, `https://meet.hn${p}`);
    expect(at("/city/R1/S%C3%A3o-Paulo")).toBe(null);
    expect(at("/city/R1/São-Paulo")).toBe(null); // the browser escapes it
    expect(at("/city/R1")).toBe("/city/R1/S%C3%A3o-Paulo");
    expect(at("/city/R1/S?x=1#y")).toBe("/city/R1/S%C3%A3o-Paulo?x=1#y");
    expect(at("/city/R1/s%c3%a3o-Paulo")).toBe("/city/R1/S%C3%A3o-Paulo");
    const apos = P.withOwnAddress("<head>", "/city/R2/Reggio-nell'Emilia");
    expect(runIn(apos, "https://meet.hn/city/R2/Reggio-nell'Emilia")).toBe(null);
    expect(runIn(apos, "https://meet.hn/city/R2/Reggio-nell%27Emilia")).toBe("/city/R2/Reggio-nell'Emilia");
    const dot = P.withOwnAddress("<head>", "/city/R3/.");
    expect(runIn(dot, `https://meet.hn${new URL("/city/R3/.", "https://meet.hn").pathname}`)).toBe(null);
    expect(P.withOwnAddress("<head>", "/city/R1/</script>")).not.toContain("</script></script>");
    expect(P.barePath("-1.5,36.8")).toBe("/city/-1.5,36.8");
  });
  it("stubHtml escapes its target", () => {
    expect(P.stubHtml('/?a="<x>&')).toContain('url=/?a=&quot;&lt;x>&amp;"');
  });
  it("mapAt: the place, or the map", () => {
    expect(P.mapAt({ lat: 1.5, lon: -2 })).toBe("/?at=1.5,-2");
    expect(P.mapAt(null)).toBe("/");
    expect(P.mapAt({ lat: NaN, lon: 0 })).toBe("/");
  });
});

describe("mapList", () => {
  const spot = (id: string) => ({ id, name: id, lat: 0, lon: 0 });
  it("lists places with a count, base then added, once each", () => {
    const out = P.mapList({ places: [spot("a"), spot("b"), spot("c")] }, { counts: { a: 2, c: 1, n: 3 }, added: [spot("n"), spot("a")] });
    expect(out.map((p) => [p.id, p.hackers])).toEqual([["a", 2], ["c", 1], ["n", 3]]);
  });
  it("drops places at 0", () => {
    expect(P.mapList({ places: [spot("a")] }, { counts: { a: 0 }, added: [] })).toEqual([]);
  });
});
