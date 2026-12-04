// The hybrid's static site, LOCAL ONLY (wrangler.edge.toml): a stand-in for
// an R2 bucket on a custom domain behind Cloudflare's rules. No Worker runs
// there; this one only does what those would:
//   - keyFor: the URL Rewrite Rules (a page's HTML, its navigation or one of
//     its prefetch segments, by the router's request headers: hybrid/DESIGN.md
//     lists them as rules);
//   - the object as R2 serves it (its stored content type, cache control, ETag);
//   - the not-found page for a missing key (a Custom Error Rule);
//   - three Response Header Transform Rules, by the request's headers: VARY on
//     pages, and the two the router reads (a per-segment prefetch answer is
//     marked x-nextjs-postponed: 2, a navigation carries its stale time), as
//     Next sends them.
// And, for the sign-up function, with its token:
//   /__s3/<key>  R2's S3 API as the sign-up uses it (GET, HEAD, PUT with
//                If-Match / If-None-Match: *, DELETE), on the binding;
//   /__alarm     {at}: the end of an alert window (hybrid/app/_hybrid/alerts.ts),
//                a one-off Durable Object alarm that then calls ALERTS_URL;
//   /__email     {subject, text}: the admin's alert email (send_email, to the
//                verified address in the ALERT_TO secret); locally, without
//                the binding, the message is kept on R2 under _alerts/.
// Dev, and the test's writer (wrangler.writer.toml, WRITER_ONLY: nothing but
// these; the site itself is the bucket on its domain, behind the real rules).
import { DurableObject } from "cloudflare:workers";

type Env = {
  PAGES: R2Bucket; SHIM_TOKEN: string; WRITER_ONLY?: string;
  ALARM?: DurableObjectNamespace<AlertAlarm>; ALERTS_URL?: string; ALERTS_SECRET?: string;
  EMAIL?: SendEmail; ALERT_FROM?: string; ALERT_TO?: string;
};

const STATIC: Record<string, string> = { "/": "index", "/feedback": "feedback", "/delete": "delete" };
const VARY = "rsc, next-router-state-tree, next-router-prefetch, next-router-segment-prefetch";

export function keyFor(pathname: string, headers: Headers) {
  let path: string;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    path = pathname;
  }
  path = path.replace(/(.)\/$/, "$1");
  const page = STATIC[path] ?? (path.startsWith("/city/") ? path.slice(1) : null);
  if (page === null) return path.slice(1); // the build's files, the map files
  if (headers.get("rsc") !== "1") return `${page}.html`;
  const segment = headers.get("next-router-segment-prefetch");
  return segment ? `${page}.segments${segment}.segment.rsc` : `${page}.rsc`;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/__s3/") || url.pathname === "/__alarm" || url.pathname === "/__email") {
      if (!env.SHIM_TOKEN || (env.WRITER_ONLY === "1" && env.SHIM_TOKEN.length < 32) || request.headers.get("authorization") !== `Bearer ${env.SHIM_TOKEN}`)
        return new Response("Unauthorized", { status: 401 });
      if (url.pathname === "/__alarm") return alarm(request, env);
      if (url.pathname === "/__email") return email(request, env);
      return s3(request, env, decodeURIComponent(url.pathname.slice(6)));
    }
    if (env.WRITER_ONLY === "1") return new Response("Not found", { status: 404 });
    if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405 });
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
      // A city page is complete in its tree answer (hybrid/app/_hybrid/pages.ts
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
      // R2's own conditional write: the check and the write are one step, so
      // two sign-ups writing a key can't both pass on the same ETag.
      const cond = new Headers();
      if (request.headers.get("if-none-match") === "*") cond.set("if-none-match", "*");
      else if (ifMatch !== null) cond.set("if-match", ifMatch);
      const obj = await env.PAGES.put(key, await request.arrayBuffer(), {
        onlyIf: cond,
        httpMetadata: { contentType: request.headers.get("content-type") ?? undefined, cacheControl: request.headers.get("x-cache-control") ?? undefined },
      });
      if (obj === null) return new Response(null, { status: 412 });
      return new Response(null, { headers: { etag: obj.httpEtag } });
    }
    case "DELETE": {
      // The binding's delete has no condition: the check and the delete can
      // interleave with a write here (dev only; S3 DeleteObject If-Match on R2
      // is unconfirmed, hybrid/DESIGN.md).
      const cur = await env.PAGES.head(key);
      if (!cur) return new Response(null, { status: 404 });
      if (ifMatch !== null && cur.httpEtag !== ifMatch) return new Response(null, { status: 412 });
      await env.PAGES.delete(key);
      return new Response(null, { status: 204 });
    }
  }
  return new Response("Method not allowed", { status: 405 });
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
    // Local: kept for the tests (hybrid/scenarios-e2e.mjs reads _alerts/sent.json).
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
