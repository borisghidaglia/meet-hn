// @vitest-environment node
// The deploy's data and pages steps (hybrid/deploySteps.ts) on a fake store
// with R2's conditional writes: a publish that lands between the deploy's
// reads and its writes is never overwritten, and the city is redone from the
// newer data. Run: npx vitest run prototypes/cf-signup/hybrid/test (repo root).
import { describe, expect, it } from "vitest";

import { COUNTS, type CountsFile } from "../app/_hybrid/mapFiles";
import * as P from "../app/_hybrid/pages";
import { dataStep, etagOf, listFor, pagesStep, redirectPlan, same, type Listed, type Meta, type PutFile, type Renderer, type Store } from "../deploySteps";

// --- a store that keeps R2's rules ---

type Op = "list" | "head" | "get" | "getMany" | "put" | "putMany" | "del";
class FakeStore implements Store {
  files = new Map<string, { body: string; meta: Meta }>();
  calls: { op: Op; key: string }[] = [];
  wrote: PutFile[] = []; // every write that passed, in order
  // Called before each call: a test lets a "publish" land at that moment.
  on: (op: Op, key: string, n: number) => void | Promise<void> = () => {};
  private count = new Map<string, number>();
  private async call(op: Op, key: string) {
    this.calls.push({ op, key });
    const n = (this.count.get(op) ?? 0) + 1;
    this.count.set(op, n);
    await this.on(op, key, n);
  }
  etag = (key: string) => (this.files.has(key) ? etagOf(this.files.get(key)!.body) : null);
  set(key: string, body: string, meta: Meta) { this.files.set(key, { body, meta }); }
  private write(f: PutFile) {
    const cur = this.etag(f.key);
    if (f.etag === null ? cur !== null : f.etag !== undefined && cur !== f.etag) return false;
    this.set(f.key, String(f.body), f.meta);
    this.wrote.push(f);
    return true;
  }
  async list(prefix: string, delimiter: string | undefined, each: (o: Listed) => void) {
    await this.call("list", prefix);
    for (const [key, f] of [...this.files].sort()) {
      if (!key.startsWith(prefix) || (delimiter && key.slice(prefix.length).includes(delimiter))) continue;
      each({ key, etag: etagOf(f.body), size: Buffer.byteLength(f.body), contentType: f.meta.contentType, cacheControl: f.meta.cacheControl });
    }
  }
  async head(key: string) { await this.call("head", key); return this.etag(key); }
  async get(key: string) { await this.call("get", key); return this.files.has(key) ? { text: this.files.get(key)!.body, etag: this.etag(key)! } : null; }
  async getMany(files: { key: string }[]) {
    await this.call("getMany", files.map((f) => f.key).join(","));
    return new Map(files.map((f) => [f.key, this.files.has(f.key) ? { text: this.files.get(f.key)!.body, etag: this.etag(f.key)! } : null]));
  }
  async put(f: PutFile) { await this.call("put", f.key); return this.write(f); }
  async putMany(files: PutFile[]) { await this.call("putMany", files.map((f) => f.key).join(",")); return files.map((f) => this.write(f)); }
  async del(key: string) { await this.call("del", key); this.files.delete(key); }
  count_(op: Op) { return this.calls.filter((c) => c.op === op).length; }
}

// --- a site: cities, a renderer per build, and what a publish does ---

type C = { id: string; name: string; hackers?: number; lat?: number; lon?: number };
const city = (id: string, hackers: number): C => ({ id, name: `Name${id}`, hackers, lat: 1, lon: 2 });
// The zoom of a page: the map's count for "near" (so the counts decide it).
const renderer = (build: string): Renderer<C> => ({
  cityPath: (c) => `/city/${c.id}/${c.name}`,
  cityGeo: (c) => (c.lat === undefined ? null : { lat: c.lat, lon: c.lon! }),
  zoomWith: (counts) => () => counts.counts.near ?? 0,
  page: (c, members, _geo, zoom) => ({
    html: `<html build=${build} city=${c.id} zoom=${zoom}>${members.map((m) => m.username).join(",")}</html>`,
    rsc: `rsc build=${build} city=${c.id} zoom=${zoom} ${members.map((m) => m.username).join(",")}`,
    tree: `tree build=${build} /city/${c.id}/${c.name}`,
  }),
});
const entry = (username: string, updatedAt = 1): P.Entry => ({ username, socials: null, tags: null, updatedAt });
let revs = 0;
const membersFile = (cityId: string, names: string[]) => JSON.stringify({ v: 1, cityId, builtAt: 1, rev: `r${++revs}`, members: names.map((n) => entry(n)) } satisfies P.MembersFile);
const countsFile = (near: number, updatedAt: number) => JSON.stringify({ updatedAt, counts: { near }, added: [] } satisfies CountsFile);
const keys = (c: C) => P.pageKeys(c.id);
const emptyStub = (c: C) => P.stubHtml(P.mapAt({ lat: c.lat!, lon: c.lon! }));
const zoomIn = (s: FakeStore) => (JSON.parse(s.files.get(COUNTS)?.body ?? '{"counts":{}}') as CountsFile).counts.near ?? 0;

// A publish, as one moment: the city's data file (a new version) and its
// page's three files from it, with the function's build and the counts now.
function publish(s: FakeStore, c: C, names: string[], build: string) {
  s.set(P.membersKey(c.id), membersFile(c.id, names), P.JSON_FILE);
  writePages(s, c, names, build, zoomIn(s));
}
function writePages(s: FakeStore, c: C, names: string[], build: string, zoom: number) {
  const k = keys(c);
  if (!names.length) {
    s.set(k.html, emptyStub(c), P.HTML);
    s.files.delete(k.rsc);
    s.files.delete(k.tree);
    return;
  }
  const page = renderer(build).page(c, names.map((n) => entry(n)), null, zoom);
  s.set(k.html, page.html, P.HTML);
  s.set(k.rsc, page.rsc, P.RSC);
  s.set(k.tree, page.tree, P.RSC);
}
const pageOf = (s: FakeStore, c: C) => ({ html: s.files.get(keys(c).html)?.body, rsc: s.files.get(keys(c).rsc)?.body, tree: s.files.get(keys(c).tree)?.body });
const expected = (c: C, names: string[], build: string, zoom: number) => renderer(build).page(c, names.map((n) => entry(n)), null, zoom);

// A site of three cities with members and one empty, as build "old" left it.
function site() {
  const s = new FakeStore();
  const cities = [city("a", 2), city("b", 1), city("c", 1), city("empty", 0)];
  s.set(COUNTS, countsFile(5, 1), P.JSON_FILE);
  publish(s, cities[0]!, ["ann", "al"], "old");
  publish(s, cities[1]!, ["bob"], "old");
  publish(s, cities[2]!, ["cy"], "old");
  writePages(s, cities[3]!, [], "old", 0);
  return { s, cities, a: cities[0]!, b: cities[1]!, empty: cities[3]! };
}
const run = (s: FakeStore, cities: C[], build = "new") => pagesStep(s, cities, renderer(build), { sleep: async () => {} });

describe("same / listFor", () => {
  const listed = (body: string, meta: Meta): Listed => ({ key: "k", etag: etagOf(body), size: Buffer.byteLength(body), ...meta });
  it("is the same file only with the same bytes, content type and cache control", () => {
    expect(same(listed("x", P.HTML), { body: "x", meta: P.HTML })).toBe(true);
    expect(same(listed("x", P.HTML), { body: "y", meta: P.HTML })).toBe(false);
    expect(same(listed("x", P.HTML), { body: "x", meta: P.RSC })).toBe(false);
    expect(same(listed("x", P.HTML), { body: "x", meta: { ...P.HTML, cacheControl: "no-store" } })).toBe(false);
    expect(same(undefined, { body: "x", meta: P.HTML })).toBe(false);
    expect(same(listed("é", P.HTML), { body: Buffer.from("é"), meta: P.HTML })).toBe(true);
  });
  it("lists one prefix per top folder, the root without its folders, and keeps only the keys asked for", async () => {
    const s = new FakeStore();
    for (const k of ["robots.txt", "index.html", "other.txt", "_next/static/a.js", "_next/static/old/z.js", "_hybrid/template-1.json", "_hybrid/template-2.json", "city/x/N.html"]) s.set(k, k, P.HTML);
    const out = await listFor(s, ["robots.txt", "index.html", "missing.txt", "_next/static/a.js", "_next/static/b.js", "_hybrid/template-2.json"]);
    expect([...out.keys()].sort()).toEqual(["_hybrid/template-2.json", "_next/static/a.js", "index.html", "robots.txt"]);
    expect(s.calls.map((c) => c.key).sort()).toEqual(["", "_hybrid/template-2.json", "_next/static/"]);
  });
});

describe("pages: what is written", () => {
  it("writes every page of a new build, each file on the version listed", async () => {
    const { s, cities, a, empty } = site();
    const out = await run(s, cities);
    expect(out).toMatchObject({ rendered: 3, stubs: 1, redone: 0, written: 9, unchanged: 0, noData: [] });
    expect(pageOf(s, a)).toEqual(expected(a, ["ann", "al"], "new", 5));
    expect(pageOf(s, empty).html).toBe(emptyStub(empty));
    expect(s.wrote.every((f) => typeof f.etag === "string")).toBe(true); // If-Match, each
    expect(s.count_("head") + s.count_("get") - 2).toBe(0); // no request per page: only the two reads of the counts
  });
  it("writes nothing when nothing changed, and still checks the data and the counts after", async () => {
    const { s, cities } = site();
    await run(s, cities);
    s.calls = [];
    s.wrote = [];
    const out = await run(s, cities);
    expect(out).toMatchObject({ rendered: 3, stubs: 1, redone: 0, written: 0, unchanged: 9 });
    expect(s.wrote).toEqual([]);
    expect(s.calls.filter((c) => c.op === "list" && c.key.startsWith("members/")).length).toBe(2); // which files; then still those versions
    expect(s.calls.filter((c) => c.op === "get" && c.key === COUNTS).length).toBe(2);
  });
  it("writes a file whose bytes are the same but whose cache control is not", async () => {
    const { s, cities, a } = site();
    await run(s, cities);
    s.files.get(keys(a).html)!.meta = { ...P.HTML, cacheControl: "public, max-age=60" };
    s.wrote = [];
    const out = await run(s, cities);
    expect(out).toMatchObject({ written: 1, unchanged: 8 });
    expect(s.files.get(keys(a).html)!.meta).toEqual(P.HTML);
  });
  it("writes a missing file only if it is still missing", async () => {
    const { s, cities, a } = site();
    s.files.delete(keys(a).tree);
    await run(s, cities);
    expect(s.wrote.find((f) => f.key === keys(a).tree)!.etag).toBe(null);
    expect(pageOf(s, a)).toEqual(expected(a, ["ann", "al"], "new", 5));
  });
  it("reads the page versions before any data file and before the counts", async () => {
    const { s, cities } = site();
    await run(s, cities);
    const first = (f: (c: { op: Op; key: string }) => boolean) => s.calls.findIndex(f);
    const pagesListed = first((c) => c.op === "list" && c.key.startsWith("city/"));
    expect(pagesListed).toBe(0);
    expect(first((c) => c.op === "getMany")).toBeGreaterThan(pagesListed);
    expect(first((c) => c.op === "get" && c.key === COUNTS)).toBeGreaterThan(pagesListed);
  });
  it("turns an emptied city's page into the redirect, and removes its other two files", async () => {
    const { s, cities, b } = site();
    s.set(P.membersKey(b.id), membersFile(b.id, []), P.JSON_FILE);
    const out = await run(s, cities);
    expect(out).toMatchObject({ rendered: 2, stubs: 2, redone: 0 });
    expect(pageOf(s, b)).toEqual({ html: emptyStub(b), rsc: undefined, tree: undefined });
  });
  it("stops at a city with members and no data file, with no stub over its page", async () => {
    const { s, cities, b } = site();
    s.files.delete(P.membersKey(b.id));
    const before = pageOf(s, b);
    const out = await run(s, cities);
    expect(out.noData).toEqual(["b"]);
    expect(pageOf(s, b)).toEqual(before);
  });
});

describe("pages: a publish during the deploy is never overwritten", () => {
  // The publish lands at the n-th call of `op`, once.
  const at = (s: FakeStore, op: Op, n: number, what: () => void, key?: (k: string) => boolean) => {
    let done = false;
    const prev = s.on;
    s.on = async (o, k, i) => {
      await prev(o, k, i);
      if (!done && o === op && (key ? key(k) : i === n)) { done = true; what(); }
    };
  };
  // After the publish, no write of this city's page from the data before it.
  const neverStale = (s: FakeStore, c: C, staleName: string, since: number) =>
    expect(s.wrote.slice(since).filter((f) => f.key.startsWith(`city/${c.id}/`) && String(f.body).includes(staleName) === false && !String(f.body).startsWith("tree"))).toEqual([]);

  it("between the listing and the data read: the write is refused, the city redone from the newer data", async () => {
    const { s, cities, a } = site();
    at(s, "getMany", 1, () => publish(s, a, ["ann", "al", "zed"], "old"));
    const out = await run(s, cities);
    expect(out).toMatchObject({ rendered: 3, redone: 1 });
    expect(pageOf(s, a)).toEqual(expected(a, ["ann", "al", "zed"], "new", 5));
  });
  it("between the data read and the write: refused, redone, the newer member kept", async () => {
    const { s, cities, a } = site();
    let since = 0;
    at(s, "putMany", 1, () => { publish(s, a, ["ann", "al", "zed"], "new"); since = s.wrote.length; });
    const out = await run(s, cities);
    expect(out.redone).toBe(1);
    expect(pageOf(s, a)).toEqual(expected(a, ["ann", "al", "zed"], "new", 5));
    neverStale(s, a, "zed", since);
  });
  it("a refused file redoes the whole city, even when its other files were written", async () => {
    const { s, cities, a } = site();
    // Only the HTML moved (a publish's three writes are not one step).
    at(s, "putMany", 1, () => s.set(keys(a).html, "<html>a publish in progress</html>", P.HTML));
    const out = await run(s, cities);
    expect(out.redone).toBe(1);
    expect(pageOf(s, a)).toEqual(expected(a, ["ann", "al"], "new", 5));
  });
  it("a publish whose pages have the bytes listed (so the writes pass) is caught by its data file's new version", async () => {
    const { s, cities, a } = site();
    // Someone left and came back between the deploy's data read and its
    // write: the page files are as listed, the data file is a newer version
    // with one more change the deploy's render lacks.
    at(s, "putMany", 1, () => {
      const pages = pageOf(s, a);
      publish(s, a, ["ann", "al", "zed"], "old");
      s.set(keys(a).html, pages.html!, P.HTML);
      s.set(keys(a).rsc, pages.rsc!, P.RSC);
      s.set(keys(a).tree, pages.tree!, P.RSC);
    });
    const out = await run(s, cities);
    expect(out.redone).toBe(1);
    expect(pageOf(s, a)).toEqual(expected(a, ["ann", "al", "zed"], "new", 5));
  });
  it("after the writes, before the check: the newer data is seen and the city redone", async () => {
    const { s, cities, a } = site();
    at(s, "list", 0, () => publish(s, a, ["ann"], "old"), (k) => k.startsWith("members/") && s.wrote.length > 0);
    const out = await run(s, cities);
    expect(out.redone).toBe(1);
    expect(pageOf(s, a)).toEqual(expected(a, ["ann"], "new", 5));
  });
  it("an unchanged page whose data a publish then changes (an older build's function) is redone with this build", async () => {
    const { s, cities, a } = site();
    await run(s, cities);
    s.wrote = [];
    at(s, "putMany", 0, () => publish(s, a, ["ann", "al", "zed"], "old"), () => true); // after the data read
    const out = await run(s, cities);
    expect(out).toMatchObject({ redone: 1, unchanged: 9, written: 0 });
    expect(pageOf(s, a)).toEqual(expected(a, ["ann", "al", "zed"], "new", 5));
  });
  it("a member joining an empty city during the deploy keeps their page", async () => {
    const { s, cities, empty } = site();
    at(s, "getMany", 1, () => publish(s, { ...empty, hackers: 1 }, ["eve"], "new"));
    const out = await run(s, cities);
    expect(pageOf(s, empty)).toEqual(expected(empty, ["eve"], "new", 5));
    expect(out.noData).toEqual([]);
  });
  it("a city emptied during the deploy ends as the redirect", async () => {
    const { s, cities, b } = site();
    at(s, "putMany", 1, () => publish(s, b, [], "new"));
    const out = await run(s, cities);
    expect(out.redone).toBe(1);
    expect(pageOf(s, b)).toEqual({ html: emptyStub(b), rsc: undefined, tree: undefined });
  });
  it("gives up after 6 tries when a city never settles, as before", async () => {
    const { s, cities, a } = site();
    let n = 0;
    s.on = (op, k) => { if ((op === "put" || op === "putMany") && k.includes(keys(a).html)) publish(s, a, ["ann", `n${++n}`], "old"); };
    await expect(run(s, cities)).rejects.toThrow("/city/a/Namea: not settled");
    expect(n).toBe(6); // the batch, then 5 tries alone
  });
});

describe("pages: the map's counts, read once before the renders and once after the writes", () => {
  const at = (s: FakeStore, when: (op: Op, key: string) => boolean, what: () => void) => {
    let done = false;
    s.on = (op, k) => { if (!done && when(op, k)) { done = true; what(); } };
  };
  it("reads the counts twice in a run, not once per page", async () => {
    const { s, cities } = site();
    await run(s, cities);
    expect(s.calls.filter((c) => c.key === COUNTS).length).toBe(2);
  });
  it("counts changed after the renders: every page whose zoom they change is redone with the new zoom", async () => {
    const { s, cities, a, b } = site();
    at(s, (op) => op === "putMany", () => s.set(COUNTS, countsFile(7, 2), P.JSON_FILE));
    const out = await run(s, cities);
    expect(out).toMatchObject({ rendered: 3, redone: 3 });
    expect(pageOf(s, a)).toEqual(expected(a, ["ann", "al"], "new", 7));
    expect(pageOf(s, b)).toEqual(expected(b, ["bob"], "new", 7));
  });
  it("counts rewritten with no page's zoom changed: nothing is redone", async () => {
    const { s, cities } = site();
    at(s, (op) => op === "putMany", () => s.set(COUNTS, countsFile(5, 2), P.JSON_FILE));
    expect(await run(s, cities)).toMatchObject({ rendered: 3, redone: 0 });
  });
  it("a zoom changed and changed back, the page files back to the bytes listed: the stale zoom is not left", async () => {
    const { s, cities, a } = site();
    // Listed at zoom 5. Just before the deploy reads the counts a neighbour
    // joins (7): the deploy renders with 7. Then that city's zoom publish
    // writes 7, the neighbour leaves (5), and the zoom publish writes 5: the
    // page files are the bytes listed again, so the deploy's writes pass.
    at(s, (op, k) => op === "get" && k === COUNTS, () => s.set(COUNTS, countsFile(7, 2), P.JSON_FILE));
    const prev = s.on;
    let back = false;
    s.on = (op, k) => {
      prev(op, k, 0);
      if (!back && op === "putMany") { back = true; s.set(COUNTS, countsFile(5, 3), P.JSON_FILE); writePages(s, a, ["ann", "al"], "old", 5); }
    };
    const out = await run(s, cities);
    expect(out.redone).toBe(3);
    expect(pageOf(s, a)).toEqual(expected(a, ["ann", "al"], "new", 5));
  });
  it("a zoom publish between the listing and the write refuses the write; the redo reads the counts again", async () => {
    const { s, cities, a, b } = site();
    at(s, (op) => op === "putMany", () => { s.set(COUNTS, countsFile(9, 2), P.JSON_FILE); writePages(s, a, ["ann", "al"], "old", 9); });
    await run(s, cities);
    expect(pageOf(s, a)).toEqual(expected(a, ["ann", "al"], "new", 9));
    expect(pageOf(s, b)).toEqual(expected(b, ["bob"], "new", 9));
  });
});

describe("data files", () => {
  const rowsOf = (names: string[], cityId: string): P.Row[] => names.map((u) => ({ username: u, cityId, about: "", updatedAt: 1 }));
  const deps = (table: Record<string, string[]>, refresh: boolean) => ({
    refresh, concurrency: 2, parseAbout: () => ({ socials: null, tags: null }),
    rows: async (id: string) => rowsOf(table[id] ?? [], id),
    userRow: async (u: string) => { const id = Object.keys(table).find((k) => table[k]!.includes(u)); return id ? rowsOf([u], id)[0]! : null; },
  });
  const names = (s: FakeStore, id: string) => (JSON.parse(s.files.get(P.membersKey(id))!.body) as P.MembersFile).members.map((m) => m.username);

  it("makes only the missing files of cities with members, from one listing", async () => {
    const { s, cities } = site();
    s.files.delete(P.membersKey("b"));
    const out = await dataStep(s, cities, deps({ a: ["ann", "al"], b: ["bob"], c: ["cy"] }, false));
    expect(out).toMatchObject({ made: 1, had: 2, refreshed: 0 });
    expect(names(s, "b")).toEqual(["bob"]);
    expect(s.wrote.map((f) => [f.key, f.etag])).toEqual([["members/b.json", null]]);
    expect(s.count_("head") + s.count_("get")).toBe(0);
  });
  it("a file a publish makes between the listing and the write is kept", async () => {
    const { s, cities, b } = site();
    s.files.delete(P.membersKey("b"));
    s.on = (op) => { if (op === "putMany") publish(s, b, ["bob", "newer"], "new"); };
    const out = await dataStep(s, cities, deps({ b: ["bob"] }, false));
    expect(out).toMatchObject({ made: 0, had: 3 });
    expect(names(s, "b")).toEqual(["bob", "newer"]);
  });
  it("a refresh rewrites every file, also one whose members are the same, on the version read", async () => {
    const { s, cities } = site();
    const before = s.etag(P.membersKey("a"));
    const out = await dataStep(s, cities, deps({ a: ["ann", "al"], b: ["bob"], c: ["cy"] }, true));
    expect(out).toMatchObject({ made: 0, refreshed: 3, had: 0 });
    expect(s.wrote.find((f) => f.key === "members/a.json")!.etag).toBe(before);
    expect(s.etag(P.membersKey("a"))).not.toBe(before);
    expect((JSON.parse(s.files.get("members/a.json")!.body) as P.MembersFile).builtAt).toBeGreaterThan(1);
  });
  it("a refresh never overwrites a file a publish wrote after it was read", async () => {
    const { s, cities, a } = site();
    s.on = (op) => { if (op === "putMany") publish(s, a, ["ann", "al", "newer"], "new"); };
    const out = await dataStep(s, cities, deps({ a: ["ann", "al"], b: ["bob"], c: ["cy"] }, true));
    expect(out).toMatchObject({ refreshed: 2, had: 1 });
    expect(names(s, "a")).toEqual(["ann", "al", "newer"]);
  });
  it("a refresh settles a row the index and the file disagree on by the user's own row", async () => {
    const { s, cities } = site();
    // The index still lists "gone" in b; their row says they left.
    const d = deps({ a: ["ann", "al"], b: ["bob"], c: ["cy"] }, true);
    const out = await dataStep(s, cities, { ...d, rows: async (id) => rowsOf(id === "b" ? ["bob", "gone"] : ({ a: ["ann", "al"], c: ["cy"] } as Record<string, string[]>)[id] ?? [], id) });
    expect(out.confirmedRows).toBe(1);
    expect(names(s, "b")).toEqual(["bob"]);
  });
});

describe("redirectPlan", () => {
  const city = (id: string, name: string) => ({ id, name });
  const live = new Map([["R1", city("R1", "Reggio nell'Emilia")], ["R2", city("R2", "Lille")], ["R3", city("R3", "King's Lynn")]]);
  const path = (c: { id: string; name: string }) => `/city/${c.id}/${c.name.split(" ").join("-")}`;
  it("a file at each old id, to its page; never at a live id, nor to no page", () => {
    const plan = redirectPlan([
      { entityId: "-1.5,36.8", to: "R2" }, { entityId: "R1", to: "R2" }, { entityId: "x", to: "R9" },
    ], live, path);
    expect(plan.files).toEqual([{ from: "-1.5,36.8", key: "city/-1.5,36.8.html", body: P.stubHtml("/city/R2/Lille") }]);
    expect(plan).toMatchObject({ onLivePage: 1, noTarget: 1, cutShort: 0, withdraw: [] });
  });
  it("the part before an apostrophe or bracket, when unambiguous", () => {
    const plan = redirectPlan([
      { entityId: "it-Reggio-nell'Emilia", to: "R1" }, { entityId: "fr-Lille)", to: "R2" },
      { entityId: "gb-King's-Lynn", to: "R3" }, { entityId: "gb-King's-Road", to: "R2" }, // ambiguous: withdrawn
      { entityId: "x(y", to: "R2" }, { entityId: "x", to: "R2" }, // the cut is an id itself
      { entityId: "R2(old)", to: "R1" }, // the cut is a live id
    ], live, path);
    expect(plan.files.map((f) => f.key).filter((k) => !/['()]/.test(k) && k !== "city/x.html")).toEqual(["city/it-Reggio-nell.html", "city/fr-Lille.html"]);
    expect(plan.files.find((f) => f.from === "it-Reggio-nell")!.body).toBe(P.stubHtml("/city/R1/Reggio-nell'Emilia"));
    expect(plan.withdraw).toEqual(["city/gb-King.html"]);
    expect(plan.cutShort).toBe(2);
  });
  it("two old ids cut alike to the same page: one file", () => {
    const plan = redirectPlan([{ entityId: "a'b", to: "R2" }, { entityId: "a(c", to: "R2" }], live, path);
    expect(plan.files.filter((f) => f.from === "a")).toHaveLength(1);
    expect(plan.withdraw).toEqual([]);
  });
});
