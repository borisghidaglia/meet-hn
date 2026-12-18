// A reader for React's RSC ("flight") payload, as Next writes it in a page's
// .rsc file and in its HTML's self.__next_f scripts: rows parsed, references
// resolved into one tree (hosting/renderer/ui-assets.ts reads the template with it).
export type Rows = { rows: Map<string, unknown>; hints: string[]; raw: Map<string, string> };

export function parseFlight(text: string): Rows {
  const buf = Buffer.from(text, "utf8");
  const rows = new Map<string, unknown>(), raw = new Map<string, string>(), hints: string[] = [];
  let i = 0;
  while (i < buf.length) {
    const colon = buf.indexOf(0x3a, i); // ':'
    if (colon < 0) break;
    const id = buf.toString("utf8", i, colon);
    const tag = String.fromCharCode(buf[colon + 1]);
    if (tag === "T") {
      const comma = buf.indexOf(0x2c, colon); // ','
      const len = parseInt(buf.toString("utf8", colon + 2, comma), 16);
      const s = buf.toString("utf8", comma + 1, comma + 1 + len);
      rows.set(id, s); raw.set(id, `T${s}`);
      i = comma + 1 + len;
      continue;
    }
    const nl = buf.indexOf(0x0a, colon);
    const end = nl < 0 ? buf.length : nl;
    const body = buf.toString("utf8", colon + 1, end);
    i = end + 1;
    if (id === "") { hints.push(body); continue; }
    raw.set(id, body);
    if (tag === "I") rows.set(id, { $client: JSON.parse(body.slice(1)) });
    else if (/^[XCE]/.test(body) && !body.startsWith("{")) rows.set(id, { $tag: body });
    else rows.set(id, JSON.parse(body));
  }
  return { rows, hints, raw };
}

// The tree with every "$<id>", "$L<id>" and "$<id>:path" replaced by what it
// points at; client references become {$client: [module, chunks, name]} with
// the chunk list dropped (it names build files), symbols stay "$S…".
export function resolve(f: Rows, value: unknown, seen = new Set<string>()): unknown {
  if (typeof value === "string") {
    if (!value.startsWith("$")) return value;
    if (value.startsWith("$$")) return value.slice(1);
    const m = /^\$(L|@|Q)?([0-9a-f]+)((?::[^:]+)*)$/.exec(value);
    if (!m) return value;
    const [, , id, path] = m;
    if (!f.rows.has(id)) return value;
    let v: unknown = f.rows.get(id);
    if (seen.has(id)) {
      // A reference into a row being resolved (React's dedupe of an object
      // already sent in it): follow the path on the row as sent.
      if (!path) return `<cycle ${id}>`;
      for (const k of path.split(":").slice(1)) v = step(typeof v === "string" && v.startsWith("$") ? resolve(f, v, seen) : v, k);
      return resolve(f, v, seen);
    }
    if (v && typeof v === "object" && "$client" in (v as object)) {
      const [mod, , n] = (v as { $client: unknown[] }).$client;
      const name = typeof n === "string" && n.startsWith("$") ? f.rows.get(n.slice(1)) : n; // the name can be a string row
      return { $client: `${mod}#${name}` };
    }
    if (typeof v === "string" && v.startsWith("$S")) return v;
    const s2 = new Set(seen).add(id);
    v = resolve(f, v, s2);
    for (const k of path.split(":").slice(1)) v = step(v, k);
    return v;
  }
  if (Array.isArray(value)) return value.map((x) => resolve(f, x, seen));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, x]) => [k, resolve(f, x, seen)]));
  return value;
}
// A path step: elements are ["$", type, key, props] seen as {type, key, props}.
function step(v: any, k: string) {
  if (Array.isArray(v) && v[0] === "$") return k === "type" ? v[1] : k === "key" ? v[2] : k === "props" ? v[3] : undefined;
  return v?.[k];
}

// The flight in a page's HTML: the strings pushed to self.__next_f.
export function flightFromHtml(html: string): string {
  let out = "";
  for (const m of html.matchAll(/<script>self\.__next_f\.push\((\[[\s\S]*?\])\)<\/script>/g)) {
    const [kind, s] = JSON.parse(m[1]);
    if (kind === 1) out += s;
  }
  return out;
}
