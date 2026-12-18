// Two Workers in one file.
// The writer (WRITER_ONLY: wrangler.writer.prod.toml, and the test target's
// wrangler.writer.toml) serves only the endpoints listed below, for the API
// and the deploy.
// Locally (wrangler.edge.toml), it is also the site: a stand-in for the R2
// bucket on its custom domain behind the zone's rules (hosting/cf-rules.sh).
// No Worker runs in front of the real site; this one only does what the
// rules would:
//   - keyFor: the URL rewrites (a page's HTML, its navigation or one of its
//     prefetch segments, by the router's request headers);
//   - the object as R2 serves it (its stored content type, cache control, ETag);
//   - the not-found page for a missing key (meant as a Custom Error Rule;
//     not set on the live zone yet, hosting/README.md);
//   - three Response Header Transform Rules, by the request's headers: VARY on
//     pages, and the two the router reads (a per-segment prefetch answer is
//     marked x-nextjs-postponed: 2, a navigation carries its stale time), as
//     Next sends them.
// And, for the sign-up function, with its token:
//   /__s3/<key>  R2's S3 API as the sign-up uses it (GET, HEAD, PUT with
//                If-Match / If-None-Match: *, DELETE), on the binding;
//   /__list      ?prefix=&cursor=&delimiter=/ : one page of the bucket's
//                listing, each key with its ETag, size, content type and
//                cache control (the deploy's one read of what is there,
//                hosting/deploy.ts, in place of a HEAD per file);
//   /__batch     several GETs and PUTs in one request, each PUT with its own
//                condition and each with its own answer (hosting/deploy.ts);
//   /__alarm     {at}: the end of an alert window (app/_hybrid/alerts.ts),
//                a one-off Durable Object alarm that then calls ALERTS_URL;
//   /__email     {subject, text}: the admin's alert email (send_email, to the
//                verified address in the ALERT_TO secret); locally, without
//                the binding, the message is kept on R2 under _alerts/.
import { DurableObject } from "cloudflare:workers";

type Env = {
  PAGES: R2Bucket; SHIM_TOKEN: string; WRITER_ONLY?: string;
  ALARM?: DurableObjectNamespace<AlertAlarm>; ALERTS_URL?: string; ALERTS_SECRET?: string;
  EMAIL?: SendEmail; ALERT_FROM?: string; ALERT_TO?: string;
};

const STATIC: Record<string, string> = { "/": "index", "/feedback": "feedback", "/delete": "delete" };
const VARY = "rsc, next-router-state-tree, next-router-prefetch, next-router-segment-prefetch";

const decode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};
export function keyFor(pathname: string, headers: Headers) {
  // A city page by its id alone: /city/<id> and /city/<id>/<any name> are
  // one page (app/_hybrid/pages.ts pageKeys; the zone's rules cut the
  // path as sent, then R2 decodes the key).
  const city = pathname.match(/^\/city\/([^/]*)\//);
  const path = city ? `/city/${decode(city[1]!)}` : decode(pathname).replace(/(.)\/$/, "$1");
  const page = STATIC[path] ?? (path.startsWith("/city/") ? path.slice(1) : null);
  if (page === null) return path.slice(1); // the build's files, the map files
  if (headers.get("rsc") !== "1") return `${page}.html`;
  const segment = headers.get("next-router-segment-prefetch");
  return segment ? `${page}.segments${segment}.segment.rsc` : `${page}.rsc`;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/__s3/") || url.pathname === "/__alarm" || url.pathname === "/__email" || url.pathname === "/__list" || url.pathname === "/__batch") {
      if (!env.SHIM_TOKEN || (env.WRITER_ONLY === "1" && env.SHIM_TOKEN.length < 32) || request.headers.get("authorization") !== `Bearer ${env.SHIM_TOKEN}`)
        return new Response("Unauthorized", { status: 401 });
      if (url.pathname === "/__alarm") return alarm(request, env);
      if (url.pathname === "/__email") return email(request, env);
      if (url.pathname === "/__list") return list(request, env, url.searchParams);
      if (url.pathname === "/__batch") return batch(request, env);
      return s3(request, env, decodeURIComponent(url.pathname.slice(6)));
    }
    if (env.WRITER_ONLY === "1") return new Response("Not found", { status: 404 });
    if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405 });
    // The old app's /?city=<id> (a Single Redirect rule): the page at that id.
    const city = url.pathname === "/" ? url.searchParams.get("city") : null;
    if (city) return new Response(null, { status: 301, headers: { location: `/city/${encodeURIComponent(city).replaceAll("%2C", ",")}` } });
    const key = keyFor(url.pathname, request.headers);
    const obj = await env.PAGES.get(key);
    if (!obj) {
      const nf = await env.PAGES.get("_not-found.html");
      return new Response(request.method === "HEAD" ? null : nf?.body, { status: 404, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=60", vary: VARY } });
    }
    const headers = new Headers();
    obj.writeHttpMetadata(headers);
    headers.set("etag", obj.httpEtag);
    if (key.endsWith(".rsc") || key.endsWith(".html")) headers.set("vary", VARY);
    if (request.headers.get("rsc") === "1") {
      // A city page is complete in its tree answer (app/_hybrid/pages.ts
      // pageKeys): not marked postponed, so the router asks for no other segment.
      const segment = request.headers.get("next-router-segment-prefetch");
      if (segment && !(segment === "/_tree" && key.startsWith("city/"))) headers.set("x-nextjs-postponed", "2");
      else headers.set("x-nextjs-stale-time", "300");
    }
    if (request.headers.get("if-none-match") === obj.httpEtag) return new Response(null, { status: 304, headers });
    return new Response(request.method === "HEAD" ? null : obj.body, { headers });
  },
};

async function s3(request: Request, env: Env, key: string): Promise<Response> {
  const ifMatch = request.headers.get("if-match");
  switch (request.method) {
    case "GET":
    case "HEAD": {
      const obj = request.method === "GET" ? await env.PAGES.get(key) : await env.PAGES.head(key);
      if (!obj) return new Response(null, { status: 404 });
      return new Response(request.method === "GET" ? (obj as R2ObjectBody).body : null, { headers: { etag: obj.httpEtag } });
    }
    case "PUT": {
      const obj = await put(env, key, await request.arrayBuffer(), {
        ifMatch, ifNoneMatch: request.headers.get("if-none-match") === "*",
        contentType: request.headers.get("content-type") ?? undefined, cacheControl: request.headers.get("x-cache-control") ?? undefined,
      });
      if (obj === null) return new Response(null, { status: 412 });
      return new Response(null, { headers: { etag: obj.httpEtag } });
    }
    case "DELETE": {
      // The binding's delete has no condition: the check and the delete can
      // interleave with a write here (unconfirmed whether R2's S3 DeleteObject
      // honours If-Match). Only an emptied city's page is deleted, after its
      // HTML, written on condition, has taken the lock (app/_hybrid/publish.ts).
      const cur = await env.PAGES.head(key);
      if (!cur) return new Response(null, { status: 404 });
      if (ifMatch !== null && cur.httpEtag !== ifMatch) return new Response(null, { status: 412 });
      await env.PAGES.delete(key);
      return new Response(null, { status: 204 });
    }
  }
  return new Response("Method not allowed", { status: 405 });
}

// R2's own conditional write: the check and the write are one step, so two
// sign-ups writing a key can't both pass on the same ETag. null: refused.
type PutOptions = { ifMatch?: string | null; ifNoneMatch?: boolean; contentType?: string; cacheControl?: string };
function put(env: Env, key: string, body: ArrayBuffer | ArrayBufferView, o: PutOptions) {
  const cond = new Headers();
  if (o.ifNoneMatch) cond.set("if-none-match", "*");
  else if (o.ifMatch != null) cond.set("if-match", o.ifMatch);
  return env.PAGES.put(key, body, { onlyIf: cond, httpMetadata: { contentType: o.contentType, cacheControl: o.cacheControl } });
}

// --- the deploy's listing and batches ---

// One page of the listing: the caller follows `cursor` until there is none.
// 100 keys a page: a page costs about 0.02 ms of CPU a key (measured on the
// test writer: 2 ms for 100, 5 to 7 for 250, 9 to 11 for 500), and the free
// plan gives an invocation 10 ms.
const LIST_PAGE = 100;
async function list(request: Request, env: Env, q: URLSearchParams): Promise<Response> {
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405 });
  const r = await env.PAGES.list({
    prefix: q.get("prefix") ?? undefined, cursor: q.get("cursor") ?? undefined, delimiter: q.get("delimiter") ?? undefined,
    limit: LIST_PAGE, include: ["httpMetadata"],
  });
  return Response.json({
    objects: r.objects.map((o) => ({ key: o.key, etag: o.httpEtag, size: o.size, contentType: o.httpMetadata?.contentType, cacheControl: o.httpMetadata?.cacheControl })),
    ...(r.truncated ? { cursor: r.cursor } : {}),
  });
}

// Several files in one request. Both ways the body is: 4 bytes (the length
// of the JSON that follows, big-endian), the JSON, then the files' bytes one
// after the other, in the JSON's order.
//   request:  {ops: [{op: "get", key} | {op: "put", key, size, contentType?,
//             cacheControl?, ifMatch?, ifNoneMatch?}]}, then each put's bytes;
//   response: {results: [{status, etag?, size?, error?}]}, then each found
//             get's bytes. A put answers as /__s3's PUT does (200 with the new
//             ETag, 412 refused); a failure is that file's own (500), the
//             others' answers stand.
// Each operation is one R2 call, as it would be alone: a batch is not one
// step, and its caller relies on each file's own condition only.
// The limits here keep a batch inside one invocation's subrequests (50 on
// the free plan) and memory (128 MB; the request and the answer are both
// held). CPU is the caller's to keep to: a file costs about 0.3 ms whatever
// its size (measured on the test writer: 8 files 2 to 6 ms, 16 files 3 to
// 10, 32 files 7 to 17), so the deploy sends 6 a batch for the free plan's
// 10 ms. A batch over the CPU limit is answered with an error by the
// platform, with some of its files written and some not: the caller then
// sends each file alone, where a write that had landed answers 412.
const BATCH_MAX_OPS = 40;
const BATCH_MAX_BYTES = 24 * 1024 * 1024;
type BatchOp = { op: "get"; key: string } | ({ op: "put"; key: string; size: number } & PutOptions);
type BatchResult = { status: number; etag?: string; size?: number; error?: string };

async function batch(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
  if (Number(request.headers.get("content-length") ?? 0) > BATCH_MAX_BYTES) return new Response("Batch too large", { status: 413 });
  const buf = await request.arrayBuffer();
  if (buf.byteLength > BATCH_MAX_BYTES) return new Response("Batch too large", { status: 413 });
  let ops: BatchOp[];
  let at: number;
  try {
    const n = new DataView(buf).getUint32(0);
    ops = (JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, n))) as { ops: BatchOp[] }).ops;
    at = 4 + n;
    if (!Array.isArray(ops) || ops.length > BATCH_MAX_OPS) throw new Error("ops");
    let end = at;
    for (const o of ops) {
      if (typeof o.key !== "string" || !o.key || (o.op !== "get" && o.op !== "put")) throw new Error("op");
      if (o.op === "put") {
        if (!Number.isInteger(o.size) || o.size < 0) throw new Error("size");
        end += o.size;
      }
    }
    if (end !== buf.byteLength) throw new Error("length");
  } catch {
    return new Response("Bad request", { status: 400 });
  }
  const bodies: (ArrayBuffer | null)[] = ops.map(() => null);
  let held = 0; // the found files' bytes kept for the answer
  const starts: number[] = [];
  for (const o of ops) {
    starts.push(at);
    if (o.op === "put") at += o.size;
  }
  const results = await Promise.all(ops.map(async (o, i): Promise<BatchResult> => {
    try {
      if (o.op === "put") {
        const obj = await put(env, o.key, new Uint8Array(buf, starts[i], o.size), o);
        return obj === null ? { status: 412 } : { status: 200, etag: obj.httpEtag };
      }
      const obj = await env.PAGES.get(o.key);
      if (!obj) return { status: 404 };
      if (held + obj.size > BATCH_MAX_BYTES) {
        // Not in this answer: the caller asks for it alone.
        await obj.body.cancel();
        return { status: 413 };
      }
      held += obj.size;
      bodies[i] = await obj.arrayBuffer();
      return { status: 200, etag: obj.httpEtag, size: obj.size };
    } catch (e) {
      return { status: 500, error: String((e as Error)?.message ?? e).slice(0, 200) };
    }
  }));
  const head = new TextEncoder().encode(JSON.stringify({ results }));
  const out = new Uint8Array(4 + head.byteLength + bodies.reduce((n, b) => n + (b?.byteLength ?? 0), 0));
  new DataView(out.buffer).setUint32(0, head.byteLength);
  out.set(head, 4);
  let to = 4 + head.byteLength;
  for (const b of bodies) {
    if (!b) continue;
    out.set(new Uint8Array(b), to);
    to += b.byteLength;
  }
  return new Response(out, { headers: { "content-type": "application/octet-stream" } });
}

// --- the alert window's alarm ---

async function alarm(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST" || !env.ALARM) return new Response("Not found", { status: 404 });
  const { at } = (await request.json().catch(() => ({}))) as { at?: unknown };
  if (typeof at !== "number" || !Number.isFinite(at)) return new Response("Bad request", { status: 400 });
  return env.ALARM.get(env.ALARM.idFromName("alerts")).setFor(at).then(() => new Response(null, { status: 204 }));
}

// One object for the site: its single alarm is the earliest window end asked for.
export class AlertAlarm extends DurableObject<Env> {
  async setFor(at: number) {
    const cur = await this.ctx.storage.getAlarm();
    if (cur === null || cur > at) await this.ctx.storage.setAlarm(at);
  }
  // A throw here is retried by the platform (with backoff); a later window
  // end is set again from the answer.
  async alarm() {
    if (!this.env.ALERTS_URL || !this.env.ALERTS_SECRET) throw new Error("ALERTS_URL / ALERTS_SECRET not set");
    const r = await fetch(this.env.ALERTS_URL, { method: "POST", headers: { authorization: `Bearer ${this.env.ALERTS_SECRET}` } });
    if (!r.ok) throw new Error(`alerts: ${r.status}`);
    const out = (await r.json()) as { retryAt?: number };
    if (typeof out.retryAt === "number") await this.setFor(out.retryAt);
  }
}

// --- the admin's email ---

const b64 = (s: string) => {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
};
export function mime(from: string, to: string, subject: string, text: string, now = new Date()) {
  const body = b64(text).replace(/.{76}/g, "$&\r\n");
  return [
    `From: meet.hn alerts <${from}>`, `To: <${to}>`, `Subject: =?UTF-8?B?${b64(subject)}?=`, `Date: ${now.toUTCString()}`,
    `Message-ID: <${now.getTime()}.${Math.random().toString(36).slice(2)}@${from.split("@")[1]}>`,
    "MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64", "", body,
  ].join("\r\n");
}

async function email(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const { subject, text } = (await request.json().catch(() => ({}))) as { subject?: unknown; text?: unknown };
  if (typeof subject !== "string" || typeof text !== "string" || subject.length > 200 || text.length > 200_000) return new Response("Bad request", { status: 400 });
  if (!env.EMAIL) {
    if (env.WRITER_ONLY === "1") return new Response("No email binding", { status: 500 });
    // Local: kept for the tests (hosting/test/scenarios-e2e.mjs reads _alerts/sent.json).
    const sent = (await (await env.PAGES.get("_alerts/sent.json"))?.json<{ at: number; subject: string; text: string }[]>()) ?? [];
    sent.push({ at: Date.now(), subject, text });
    await env.PAGES.put("_alerts/sent.json", JSON.stringify(sent));
    return new Response(null, { status: 204 });
  }
  if (!env.ALERT_FROM || !env.ALERT_TO) return new Response("ALERT_FROM / ALERT_TO not set", { status: 500 });
  const { EmailMessage } = await import("cloudflare:email");
  await env.EMAIL.send(new EmailMessage(env.ALERT_FROM, env.ALERT_TO, mime(env.ALERT_FROM, env.ALERT_TO, subject, text)));
  return new Response(null, { status: 204 });
}
