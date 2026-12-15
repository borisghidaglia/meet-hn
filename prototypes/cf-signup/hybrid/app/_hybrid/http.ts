import "server-only";

// The API's requests and replies. The static site (another origin) calls it
// with "simple" CORS requests: a POST of text/plain needs no preflight, so
// each call is one invocation, not two. CORS only binds browsers: the bill
// protections are the rate-limit rule, the HN check, the per-profile limits
// (limits.ts) and the provisioned table (hybrid/DESIGN.md).

export const MAX_BODY = 4096;

const headers = () => ({
  "access-control-allow-origin": process.env.SITE_ORIGIN!,
  vary: "origin",
  "cache-control": "no-store",
  "x-robots-tag": "noindex",
});

export const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: headers() });

export async function readJson<T>(req: Request, max = MAX_BODY): Promise<T | null> {
  const text = await req.text();
  if (text.length > max) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}
