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
// And /__s3/<key>: R2's S3 API as the sign-up uses it (GET, HEAD, PUT with
// If-Match / If-None-Match: *, DELETE), on the binding. Dev, and the test's
// writer (wrangler.writer.toml, WRITER_ONLY: nothing but /__s3; the site
// itself is the bucket on its domain, behind the real rules).

type Env = { PAGES: R2Bucket; SHIM_TOKEN: string; WRITER_ONLY?: string };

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
    if (url.pathname.startsWith("/__s3/")) return s3(request, env, decodeURIComponent(url.pathname.slice(6)));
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
      if (request.headers.get("next-router-segment-prefetch")) headers.set("x-nextjs-postponed", "2");
      else headers.set("x-nextjs-stale-time", "300");
    }
    if (request.headers.get("if-none-match") === obj.httpEtag) return new Response(null, { status: 304, headers });
    return new Response(request.method === "HEAD" ? null : obj.body, { headers });
  },
};

async function s3(request: Request, env: Env, key: string): Promise<Response> {
  if (!env.SHIM_TOKEN || (env.WRITER_ONLY === "1" && env.SHIM_TOKEN.length < 32) || request.headers.get("authorization") !== `Bearer ${env.SHIM_TOKEN}`)
    return new Response("Unauthorized", { status: 401 });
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
