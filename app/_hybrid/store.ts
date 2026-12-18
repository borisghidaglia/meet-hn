import "server-only";

// The site's files on R2, keyed by their URL path (decoded, no leading slash).
// Every write is conditional on the ETag read before the render it holds
// (If-Match; If-None-Match: * for a new file): a write that lost a race to a
// newer one is refused (412), and its caller redoes the file from fresh data.
//
// Locally, R2 is the edge Worker's dev-only /__s3 (hosting/writer/edge.ts), which keeps
// these semantics on the R2 binding. Deployed, the same calls go to R2's S3
// API (PutObject with If-Match / If-None-Match), signed with an R2 token
// scoped to the one bucket: not built here.
const BASE = () => process.env.R2_SHIM_URL!;
const auth = () => ({ authorization: `Bearer ${process.env.R2_SHIM_TOKEN}` });
const url = (key: string) => `${BASE()}/__s3/${encodeURIComponent(key)}`;

export type FileMeta = { contentType: string; cacheControl: string };

export async function head(key: string): Promise<string | null> {
  const r = await fetch(url(key), { method: "HEAD", headers: auth(), cache: "no-store" });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`R2 HEAD ${key}: ${r.status}`);
  return r.headers.get("etag");
}

export async function get(key: string): Promise<{ text: string; etag: string } | null> {
  const r = await fetch(url(key), { headers: auth(), cache: "no-store" });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`R2 GET ${key}: ${r.status}`);
  return { text: await r.text(), etag: r.headers.get("etag")! };
}

// The new ETag; false when the file changed since `etag` was read (null: since
// it was missing), or R2 refused a second write to the key within a second
// (429): either way the caller redoes it from fresh data.
export async function put(key: string, body: string, meta: FileMeta, etag: string | null): Promise<string | false> {
  const r = await fetch(url(key), {
    method: "PUT",
    headers: { ...auth(), "content-type": meta.contentType, "x-cache-control": meta.cacheControl, ...(etag ? { "if-match": etag } : { "if-none-match": "*" }) },
    body,
    cache: "no-store",
  });
  if (r.status === 412 || r.status === 429) return false;
  if (!r.ok) throw new Error(`R2 PUT ${key}: ${r.status}`);
  return r.headers.get("etag") || "written"; // never falsy: false is the refusal
}

// Unconditional: R2's DeleteObject documents no If-Match. A caller writes a
// conditional file first (the emptied page's HTML) and deletes after it.
export async function del(key: string): Promise<void> {
  const r = await fetch(url(key), { method: "DELETE", headers: auth(), cache: "no-store" });
  if (!r.ok && r.status !== 404) throw new Error(`R2 DELETE ${key}: ${r.status}`);
}
