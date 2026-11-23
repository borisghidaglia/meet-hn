// Local stand-in for the two outside services the Worker calls:
//   GET  /v0/user/<name>.json   the HN API (abouts registered via POST /__hn)
//   POST /purge                 Cloudflare's purge API (counts the URLs)
//   GET  /nominatim/lookup, /nominatim/reverse   Nominatim (results registered
//                               via POST /__osm {key, result} and /__reverse {lat, lon, result})
//   POST /telegram/sendMessage  the Telegram bot API
//   POST /lists                 Cloudflare's Bulk Redirects list items API
// Their wait time is network, not the Worker's CPU, so a mock is enough.

import http from "node:http";

const abouts = new Map<string, string>();
const osm = new Map<string, unknown>();
const reverse = new Map<string, unknown>();
let telegram = 0;
let listItems = 0;
let purged = 0;

http
  .createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const send = (code: number, data: unknown) => (res.writeHead(code, { "content-type": "application/json" }), res.end(JSON.stringify(data)));
    const user = req.url?.match(/^\/v0\/user\/(.+)\.json$/);
    if (req.method === "GET" && user) return send(200, abouts.has(decodeURIComponent(user[1])) ? { id: decodeURIComponent(user[1]), about: abouts.get(decodeURIComponent(user[1])) } : null);
    if (req.method === "POST" && req.url === "/__hn") {
      const { username, about } = JSON.parse(body);
      abouts.set(username, about);
      return send(200, { ok: true });
    }
    if (req.method === "POST" && req.url === "/purge") {
      purged += (JSON.parse(body).files ?? []).length;
      return send(200, { success: true });
    }
    const url = new URL(req.url ?? "/", "http://mock");
    if (req.method === "POST" && url.pathname === "/__osm") {
      const { key, result } = JSON.parse(body);
      osm.set(key, result);
      return send(200, { ok: true });
    }
    if (req.method === "POST" && url.pathname === "/__reverse") {
      const { lat, lon, result } = JSON.parse(body);
      reverse.set(`${lat},${lon}`, result);
      return send(200, { ok: true });
    }
    if (url.pathname === "/nominatim/lookup") return send(200, osm.has(url.searchParams.get("osm_ids")!) ? [osm.get(url.searchParams.get("osm_ids")!)] : []);
    if (url.pathname === "/nominatim/reverse") return send(200, reverse.get(`${url.searchParams.get("lat")},${url.searchParams.get("lon")}`) ?? { error: "Unable to geocode" });
    if (req.method === "POST" && url.pathname === "/telegram/sendMessage") return (telegram++, send(200, { ok: true }));
    if (req.method === "POST" && url.pathname === "/lists") return ((listItems += JSON.parse(body).length), send(200, { success: true }));
    if (req.url === "/__stats") return send(200, { purged, telegram, listItems });
    send(404, null);
  })
  .listen(8788, "127.0.0.1", () => console.log("mock on http://127.0.0.1:8788"));
