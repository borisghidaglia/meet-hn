// Local stand-in for the two outside services the Worker calls:
//   GET  /v0/user/<name>.json   the HN API (abouts registered via POST /__hn)
//   POST /purge                 Cloudflare's purge API (counts the URLs)
// Their wait time is network, not the Worker's CPU, so a mock is enough.

import http from "node:http";

const abouts = new Map<string, string>();
let purged = 0;

http
  .createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const send = (code: number, data: unknown) => (res.writeHead(code, { "content-type": "application/json" }), res.end(JSON.stringify(data)));
    const user = req.url?.match(/^\/v0\/user\/(.+)\.json$/);
    if (req.method === "GET" && user) return send(200, abouts.has(decodeURIComponent(user[1])) ? { about: abouts.get(decodeURIComponent(user[1])) } : null);
    if (req.method === "POST" && req.url === "/__hn") {
      const { username, about } = JSON.parse(body);
      abouts.set(username, about);
      return send(200, { ok: true });
    }
    if (req.method === "POST" && req.url === "/purge") {
      purged += (JSON.parse(body).files ?? []).length;
      return send(200, { success: true });
    }
    if (req.url === "/__stats") return send(200, { purged });
    send(404, null);
  })
  .listen(8788, "127.0.0.1", () => console.log("mock on http://127.0.0.1:8788"));
