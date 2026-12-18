// The patch-in-place design, end to end, LOCAL ONLY: real requests to the API
// (`next start`), real files on "R2" (the edge Worker), a local DynamoDB with
// both indexes, the HN/Telegram mock. Each scenario checks the page as a
// visitor gets it, the city's data file, its count, the notes left and the
// alerts. Test usernames only (zz-…), registered on the mock.
//   node hosting/test/scenarios-e2e.mjs [only,these]
// Needs: DynamoDB Local on 8797 (CityUserTable-local, both indexes), the edge
// Worker on 8796, the mock on 8798, `next start` on 3094 (hosting/build.sh,
// then hosting/deploy.ts).
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(new URL("../../package.json", import.meta.url));
const { DynamoDBClient } = require("@aws-sdk/client-dynamodb");
const { DynamoDBDocumentClient, DeleteCommand, GetCommand, PutCommand, QueryCommand, UpdateCommand } = require("@aws-sdk/lib-dynamodb");

const EDGE = "http://localhost:8796", API = "http://localhost:3094", MOCK = "http://127.0.0.1:8798";
const TABLE = "CityUserTable-local", TOKEN = "local-dev-only";
const ALERTS_SECRET = "local-dev-only-alerts-secret-0123456789", ADMIN_SECRET = "local-dev-only-admin-secret-0123456789";
const db = DynamoDBDocumentClient.from(new DynamoDBClient({ region: "us-east-1", endpoint: "http://localhost:8797", credentials: { accessKeyId: "local", secretAccessKey: "local" } }));
const ONLY = process.argv[2] ? new Set(process.argv[2].split(",")) : null;
const RUN = `zz-${Date.now().toString(36)}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- helpers ---
const s3 = (key, init = {}) => fetch(`${EDGE}/__s3/${encodeURIComponent(key)}`, { ...init, headers: { authorization: `Bearer ${TOKEN}`, ...init.headers } });
const getJson = async (key) => { const r = await s3(key); return r.status === 404 ? null : r.json(); };
const base = await (await fetch(`${EDGE}/map/base.json`)).json();
const place = (id) => base.places.find((p) => p.id === id);
const slug = (id) => place(id).name.split(" ").join("-");
const link = (id) => `meet.hn/city/${id}/${slug(id)}`;
const hn = (username, about) => fetch(`${MOCK}/__hn`, { method: "POST", body: JSON.stringify({ username, about }) });
const post = async (path, body, headers = {}) => {
  const r = await fetch(`${API}${path}`, { method: "POST", headers: { "content-type": "text/plain", ...headers }, body: JSON.stringify(body) });
  return { status: r.status, ...(await r.json()) };
};
const signUp = async (username, id, extra = "") => { await hn(username, link(id) + extra); return post("/api/sign-up", { username, formCity: { id } }); };
const leave = async (username) => { await hn(username, "bye"); return post("/api/delete", { username }); };
const city = async (id) => (await db.send(new GetCommand({ TableName: TABLE, Key: { entityType: "CITY", entityId: id }, ConsistentRead: true }))).Item;
const user = async (u) => (await db.send(new GetCommand({ TableName: TABLE, Key: { entityType: "USER", entityId: u }, ConsistentRead: true }))).Item;
const query = async (pk, prefix = "") => (await db.send(new QueryCommand({
  TableName: TABLE, ConsistentRead: true, KeyConditionExpression: `entityType = :t${prefix ? " AND begins_with(entityId, :p)" : ""}`,
  ExpressionAttributeValues: { ":t": pk, ...(prefix ? { ":p": prefix } : {}) },
}))).Items;
const notes = (id) => query("MARK", id ? `page#${id}#` : "");
const events = () => query("ALERT", "ev#");
const sent = async () => (await getJson("_alerts/sent.json")) ?? [];
const counts = async () => (await (await fetch(`${EDGE}/map/counts.json`)).json()).counts;
const pagePath = (id) => `/city/${id}/${encodeURIComponent(slug(id))}`;
// The page as a visitor gets it: its members (data-hn-user), or the stub.
async function page(id) {
  const html = await (await fetch(`${EDGE}${pagePath(id)}`)).text();
  if (html.includes('http-equiv="refresh"')) return { stub: true, members: [] };
  const members = [...new Set([...html.matchAll(/data-hn-user="([^"]+)"/g)].map((m) => m[1]))];
  const count = Number(html.match(/Meet the (\d+) hacker/)?.[1]);
  return { stub: false, members, count, html };
}
// Everything about one city agrees: page, data file, count, counts.json, no notes left.
async function consistent(id, label) {
  const [p, file, c, cs, open] = await Promise.all([page(id), getJson(`members/${id}.json`), city(id), counts(), notes(id)]);
  const rows = (await db.send(new QueryCommand({ TableName: TABLE, IndexName: "cityId-updatedAt-index", KeyConditionExpression: "cityId = :c", ExpressionAttributeValues: { ":c": id } }))).Items;
  const want = rows.map((r) => r.username).sort();
  assert.deepEqual((file?.members ?? []).map((m) => m.username).sort(), want, `${label}: data file = rows`);
  assert.deepEqual([...p.members].sort(), want, `${label}: page = rows`);
  assert.equal(c.hackers ?? 0, want.length, `${label}: count = rows`);
  assert.equal(cs[id] ?? 0, want.length, `${label}: counts.json = rows`);
  assert.equal(p.stub, want.length === 0, `${label}: stub iff empty`);
  if (!p.stub) assert.equal(p.count, want.length, `${label}: page's number`);
  assert.equal(open.length, 0, `${label}: no notes left`);
  return want;
}
// Cities to play with, from the deploy's map: busy ones and empty ones, each used once.
const cs0 = await counts();
const withCount = (n) => base.places.filter((p) => cs0[p.id] === n).map((p) => p.id);
const used = new Set();
const pick = (list) => { const id = list.find((x) => !used.has(x)); assert.ok(id, "no city left to pick"); used.add(id); return id; };
const busy = () => pick([...withCount(2), ...withCount(3)]);
const empty = () => pick(base.places.filter((p) => !cs0[p.id]).map((p) => p.id));
const single = () => pick(withCount(1));

const results = [];
async function scenario(name, fn) {
  if (ONLY && !ONLY.has(name)) return;
  const t0 = Date.now();
  try {
    const out = await fn();
    results.push({ name, ok: true, s: (Date.now() - t0) / 1000, ...(out ? { out } : {}) });
  } catch (e) {
    results.push({ name, ok: false, s: (Date.now() - t0) / 1000, error: e.message });
  }
  console.log(JSON.stringify(results.at(-1)));
}

// --- the scenarios ---

await scenario("join", async () => {
  const id = busy(), u = `${RUN}-join`;
  const before = (await city(id)).hackers;
  const r = await signUp(u, id);
  assert.equal(r.success, true, JSON.stringify(r));
  assert.equal(r.kind, "added");
  assert.equal(decodeURIComponent(r.landing), `${decodeURIComponent(pagePath(id))}?me=${u}`); // live: the joiner highlighted
  assert.equal((await city(id)).hackers, before + 1);
  const m = await consistent(id, "join");
  assert.ok(m.includes(u));
  return { ms: r.ms, published: r.published?.map((p) => ({ tries: p.tries, ms: p.ms })) };
});

await scenario("limit+edit", async () => {
  const id = busy(), u = `${RUN}-edit`;
  assert.equal((await signUp(u, id)).success, true);
  const again = await signUp(u, id, "\n\nnow with more about");
  assert.equal(again.status, 429, "a second change within 10 s is refused");
  assert.match(again.message, /wait|second|try/i);
  await sleep(10_500);
  const edit = await signUp(u, id, "\n\nnow with more about");
  assert.equal(edit.success, true, JSON.stringify(edit));
  assert.equal(edit.kind, "same"); // live's name: same city, a new about
  const file = await getJson(`members/${id}.json`);
  assert.equal(file.members.at(-1).username, u, "an edit moves to the end (page order: last change)");
  await consistent(id, "edit");
});

await scenario("move+leave", async () => {
  const from = busy(), to = empty(), u = `${RUN}-move`;
  assert.equal((await page(to)).stub, true, "starts as a stub");
  assert.equal((await signUp(u, from)).success, true);
  await sleep(10_500);
  const move = await signUp(u, to);
  assert.equal(move.success, true, JSON.stringify(move));
  assert.equal(move.kind, "moved");
  await consistent(from, "move: from");
  assert.deepEqual(await consistent(to, "move: to"), [u]);
  await sleep(10_500);
  const gone = await leave(u);
  assert.equal(gone.success, true, JSON.stringify(gone));
  assert.match(gone.message, /deleted successfully/);
  assert.equal(await user(u), undefined);
  assert.deepEqual(await consistent(to, "leave"), []);
  assert.equal((await page(to)).stub, true, "emptied: the stub again");
  const tree = await s3(`city/${to}/${slug(to)}.segments/_tree.segment.rsc`, { method: "HEAD" });
  assert.equal(tree.status, 404, "emptied: no tree file left");
  return { neighbours: move.neighbours };
});

await scenario("zoom-neighbour", async () => {
  // An empty place right next to a city with members: a join there changes
  // that city's map zoom, so its page is re-rendered after the reply.
  const cs = await counts();
  let pair;
  for (const e of base.places) {
    if (cs[e.id] || used.has(e.id)) continue;
    const n = base.places.find((p) => cs[p.id] && !used.has(p.id) && p.id !== e.id && Math.abs(p.lat - e.lat) < 0.3 && Math.abs(p.lon - e.lon) < 0.3);
    if (n) { pair = [e.id, n.id]; break; }
  }
  assert.ok(pair, "no empty place next to a busy one");
  const [id, near] = pair;
  used.add(id); used.add(near);
  const g = place(id);
  const around = base.places.filter((p) => cs[p.id] && p.id !== id && Math.abs(p.lat - g.lat) < 1.2 && Math.abs(p.lon - g.lon) < 1.2).map((p) => p.id);
  const before = new Map(await Promise.all(around.map(async (x) => [x, (await page(x)).html])));
  const r = await signUp(`${RUN}-zoom`, id);
  assert.equal(r.success, true, JSON.stringify(r));
  assert.ok(r.neighbours >= 1, `neighbours: ${r.neighbours}`);
  let changed = [];
  for (let i = 0; i < 20 && changed.length < r.neighbours; i++) {
    await sleep(250);
    changed = (await Promise.all(around.map(async (x) => ((await page(x)).html !== before.get(x) ? x : null)))).filter(Boolean);
  }
  assert.equal(changed.length, r.neighbours, "each noted neighbour's page re-rendered");
  for (const x of changed) await consistent(x, "neighbour");
  await consistent(id, "zoom: joined");
  return { neighbours: r.neighbours, around: around.length };
});

await scenario("leave-neighbour", async () => {
  // A join into an empty place moves a neighbour's zoom; the leave that
  // empties it again (through /api/delete) moves it back: byte for byte.
  // Not every such join moves a zoom: try empty places until one does.
  const cs = await counts();
  const candidates = base.places.filter((p) => !cs[p.id] && !used.has(p.id) && base.places.some((q) => cs[q.id] && Math.abs(q.lat - p.lat) < 0.3 && Math.abs(q.lon - p.lon) < 0.3));
  let e, before, around, join, u;
  for (const [i, c] of candidates.slice(0, 8).entries()) {
    used.add(c.id);
    around = base.places.filter((p) => cs[p.id] && Math.abs(p.lat - c.lat) < 1.2 && Math.abs(p.lon - c.lon) < 1.2).map((p) => p.id);
    before = new Map(await Promise.all(around.map(async (x) => [x, (await page(x)).html])));
    u = `${RUN}-leaven${i}`;
    join = await signUp(u, c.id);
    assert.equal(join.success, true, JSON.stringify(join));
    if (join.neighbours >= 1) { e = c; break; }
  }
  assert.ok(e, "no join moved a neighbour's zoom");
  await sleep(10_500);
  const gone = await leave(u);
  assert.equal(gone.success, true, JSON.stringify(gone));
  assert.equal(gone.neighbours, join.neighbours, "the leave notes the same neighbours");
  let back = [];
  for (let i = 0; i < 20; i++) {
    await sleep(250);
    back = (await Promise.all(around.map(async (x) => ((await page(x)).html === before.get(x) ? null : x)))).filter(Boolean);
    if (!back.length) break;
  }
  assert.deepEqual(back, [], "every neighbour back to its page before the join");
  await consistent(e.id, "leave-neighbour");
  return { neighbours: gone.neighbours };
});

await scenario("zoom-waits", async () => {
  // A zoom note whose source city still owes its person (its counts aren't
  // on the map yet) is kept, not applied; once the source publishes, it is.
  const cs = await counts();
  const y = base.places.find((p) => !cs[p.id] && !used.has(p.id));
  const z = base.places.find((p) => cs[p.id] && !used.has(p.id));
  used.add(y.id); used.add(z.id);
  const now = Date.now(), u = `${RUN}-waits`;
  await db.send(new PutCommand({ TableName: TABLE, Item: { entityType: "MARK", entityId: `page#${y.id}#${u}`, markedAt: now, by: u, mark: { kind: "page", id: y.id, username: u } } }));
  await db.send(new PutCommand({ TableName: TABLE, Item: { entityType: "MARK", entityId: `page#${z.id}#@${y.id}`, markedAt: now, by: u, mark: { kind: "page", id: z.id, after: [y.id] } } }));
  const admin = (id) => post("/api/admin", { action: "rebuild", cityId: id }, { authorization: `Bearer ${ADMIN_SECRET}` });
  const first = await admin(z.id);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.waiting, 1, "kept while the source owes its person");
  assert.equal((await notes(z.id)).length, 1);
  const src = await admin(y.id); // no row for u: the note sets them absent
  assert.equal(src.ok, true, JSON.stringify(src));
  assert.equal((await notes(y.id)).length, 0);
  const second = await admin(z.id);
  assert.equal(second.ok, true);
  assert.equal(second.waiting, undefined);
  assert.equal((await notes(z.id)).length, 0, "applied once the source published");
});

await scenario("burst", async () => {
  const id = busy();
  const before = (await city(id)).hackers;
  const us = Array.from({ length: 5 }, (_, i) => `${RUN}-burst${i}`);
  const rs = await Promise.all(us.map((u) => signUp(u, id)));
  for (const r of rs) assert.equal(r.success, true, JSON.stringify(r));
  assert.equal((await city(id)).hackers, before + 5);
  const m = await consistent(id, "burst");
  for (const u of us) assert.ok(m.includes(u), `${u} listed`);
  return { tries: rs.map((r) => r.published?.map((p) => p.tries).join("/")), ms: rs.map((r) => r.ms) };
});

await scenario("missing-file", async () => {
  const id = busy(), u = `${RUN}-rebuild`;
  assert.equal((await s3(`members/${id}.json`, { method: "DELETE" })).status, 204);
  const r = await signUp(u, id);
  assert.equal(r.success, true, JSON.stringify(r));
  assert.equal(r.published?.find((p) => p.cityId === id)?.rebuilt, true);
  assert.ok((await consistent(id, "rebuilt")).includes(u));
});

await scenario("drift", async () => {
  const id = busy(), u = `${RUN}-drift`;
  await db.send(new UpdateCommand({ TableName: TABLE, Key: { entityType: "CITY", entityId: id }, UpdateExpression: "ADD hackers :one", ExpressionAttributeValues: { ":one": 1 } }));
  const evBefore = (await events()).length + (await sent()).length;
  const r = await signUp(u, id);
  assert.equal(r.success, true, JSON.stringify(r));
  const p = r.published?.find((x) => x.cityId === id);
  assert.equal(p?.rebuilt, true);
  assert.equal(p?.countFixed, true);
  await consistent(id, "drift");
  assert.ok((await events()).length + (await sent()).length > evBefore, "alerted");
});

await scenario("floor", async () => {
  const id = empty(), u = `${RUN}-floor`;
  assert.equal((await signUp(u, id)).success, true);
  await db.send(new UpdateCommand({ TableName: TABLE, Key: { entityType: "CITY", entityId: id }, UpdateExpression: "SET hackers = :z", ExpressionAttributeValues: { ":z": 0 } }));
  await sleep(10_500);
  const r = await leave(u);
  assert.equal(r.success, true, JSON.stringify(r));
  assert.equal((await city(id)).hackers, 0, "never negative");
  const evs = [...(await events()).map((e) => e.problem), ...(await sent()).flatMap((m) => (m.text.includes(u) ? [{ kind: "floor" }] : []))];
  assert.ok(evs.some((e) => e.kind === "floor"), "floor alerted");
  await consistent(id, "floor");
});

await scenario("crash-sweep", async () => {
  // A request that saved its change, then died before publishing: the row and
  // the count are in, the note is there (aged past STALE_MS), the files are old.
  const id = single(), u = `${RUN}-crash`, now = Date.now(), at = now - 200_000;
  await db.send(new PutCommand({ TableName: TABLE, Item: { entityType: "USER", entityId: u, username: u, cityId: id, about: link(id), createdAt: at, updatedAt: at } }));
  await db.send(new UpdateCommand({ TableName: TABLE, Key: { entityType: "CITY", entityId: id }, UpdateExpression: "ADD hackers :one", ExpressionAttributeValues: { ":one": 1 } }));
  await db.send(new PutCommand({ TableName: TABLE, Item: { entityType: "MARK", entityId: `page#${id}#${u}`, markedAt: at, by: u, mark: { kind: "page", id, username: u } } }));
  assert.ok(!(await page(id)).members.includes(u), "not on the page yet");
  // Any later request sweeps, after its reply (at most every 30 s per instance).
  await sleep(31_000);
  const other = busy();
  assert.equal((await signUp(`${RUN}-trigger`, other)).success, true);
  for (let i = 0; i < 40 && (await notes(id)).length; i++) await sleep(500);
  assert.ok((await consistent(id, "recovered")).includes(u));
  const evs = [...(await events()).map((e) => e.problem.kind), ...(await sent()).filter((m) => m.text.includes(id)).map(() => "recovered")];
  assert.ok(evs.includes("recovered"), "recovery alerted");
});

await scenario("alerts", async () => {
  // Start from a clean window: nothing sent for 16 minutes.
  await db.send(new PutCommand({ TableName: TABLE, Item: { entityType: "ALERT", entityId: "#state", lastSentAt: Date.now() - 16 * 60_000 } }));
  for (const e of await events()) await db.send(new DeleteCommand({ TableName: TABLE, Key: { entityType: "ALERT", entityId: e.entityId } }));
  const n0 = (await sent()).length;
  const drift = async (tag) => {
    const id = busy();
    await db.send(new UpdateCommand({ TableName: TABLE, Key: { entityType: "CITY", entityId: id }, UpdateExpression: "ADD hackers :one", ExpressionAttributeValues: { ":one": 1 } }));
    assert.equal((await signUp(`${RUN}-${tag}`, id)).success, true);
  };
  await drift("al1");
  assert.equal((await sent()).length, n0 + 1, "the first problem: emailed at once");
  await drift("al2");
  await drift("al3");
  assert.equal((await sent()).length, n0 + 1, "the next ones: held");
  assert.ok((await events()).length >= 4, "held as events (mismatch + countFixed each)");
  const state = (await db.send(new GetCommand({ TableName: TABLE, Key: { entityType: "ALERT", entityId: "#state" }, ConsistentRead: true }))).Item;
  assert.equal(state.alarmFor, state.lastSentAt, "one alarm set for this window");
  // Too early: the alerts route says when to come back.
  const early = await post("/api/alerts", {}, { authorization: `Bearer ${ALERTS_SECRET}` });
  assert.ok(early.retryAt > Date.now(), JSON.stringify(early));
  assert.equal((await post("/api/alerts", {}, { authorization: "Bearer wrong" }).catch(() => ({ status: 401 }))).status, 401);
  // The window's end, simulated: then the Durable Object's alarm calls the route.
  await db.send(new UpdateCommand({ TableName: TABLE, Key: { entityType: "ALERT", entityId: "#state" }, UpdateExpression: "SET lastSentAt = :t", ExpressionAttributeValues: { ":t": Date.now() - 16 * 60_000 } }));
  const alarm = await fetch(`${EDGE}/__alarm`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ at: Date.now() + 1000 }) });
  assert.equal(alarm.status, 204);
  for (let i = 0; i < 30 && (await sent()).length === n0 + 1; i++) await sleep(500);
  const all = await sent();
  assert.equal(all.length, n0 + 2, "the held ones: one summary");
  assert.equal((await events()).length, 0, "sent events deleted");
  return { subjects: all.slice(n0).map((m) => m.subject) };
});

await scenario("admin", async () => {
  const id = busy();
  const r = await post("/api/admin", { action: "rebuild", cityId: id }, { authorization: `Bearer ${ADMIN_SECRET}` });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.rebuilt, true);
  await consistent(id, "admin");
  const no = await fetch(`${API}/api/admin`, { method: "POST", body: JSON.stringify({ action: "rebuild", cityId: id }) });
  assert.equal(no.status, 401);
});

await scenario("no-notes-left", async () => {
  await sleep(3000); // the neighbours' publishes, after the replies
  const left = await notes();
  assert.equal(left.length, 0, JSON.stringify(left.map((n) => n.entityId)));
});

const failed = results.filter((r) => !r.ok);
console.log(JSON.stringify({ run: RUN, passed: results.length - failed.length, failed: failed.length }));
process.exit(failed.length ? 1 : 0);
