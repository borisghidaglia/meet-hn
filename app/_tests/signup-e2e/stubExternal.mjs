// Preloaded into the dev server by playwright.signup.config.ts (NODE_OPTIONS
// --import). It stands in for the two outside services a sign-up touches:
//
// - Hacker News: a test "pastes" the generated text into the profile by
//   writing E2E_HN_DIR/<username>.html; the server reads it back as the HN
//   about section. Other usernames get no profile, so a test user never
//   reaches the real HN API.
// - Telegram: notifications are written to E2E_HN_DIR/telegram.log instead
//   of being sent.
//
// Everything else (OpenStreetMap, the local DynamoDB) goes through untouched.

import fs from "node:fs";
import path from "node:path";

const dir = process.env.E2E_HN_DIR;
if (!dir) throw new Error("stubExternal.mjs needs E2E_HN_DIR");
fs.mkdirSync(dir, { recursive: true });

const realFetch = globalThis.fetch;
const json = (body) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);

  if (url.hostname === "hacker-news.firebaseio.com") {
    const username = url.pathname.match(/^\/v0\/user\/([^/]+)\.json$/)?.[1];
    const file = username && path.join(dir, `${path.basename(decodeURIComponent(username))}.html`);
    if (!file || !fs.existsSync(file)) return json(null); // HN answers null for unknown users
    return json({ id: username, about: fs.readFileSync(file, "utf8") });
  }

  if (url.hostname === "api.telegram.org") {
    fs.appendFileSync(path.join(dir, "telegram.log"), `${init?.body ?? ""}\n`);
    return json({ ok: true, result: {} });
  }

  return realFetch(input, init);
};
