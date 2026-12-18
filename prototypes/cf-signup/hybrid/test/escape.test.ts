// The flight inside a page's <script> (src/ui/escape.ts), escaped exactly as
// Next escapes it: Next's own htmlEscapeJsonString applied to
// JSON.stringify([1, chunk]), on every UTF-16 code unit alone, hostile
// strings and random mixes of them.
// Run: npx vitest run prototypes/cf-signup/hybrid/test (repo root).
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

import { flightScript, scriptJson } from "../../src/ui/escape";

const { htmlEscapeJsonString } = createRequire(import.meta.url)("next/dist/shared/lib/htmlescape.js") as { htmlEscapeJsonString: (s: string) => string };
const next = (s: string) => htmlEscapeJsonString(JSON.stringify([1, s]));
const ours = (s: string) => `[1,${scriptJson(s)}]`;

const HOSTILE = [
  "</script><script>alert(1)</script>", "</SCRIPT >", "<!--", "<!-- <script>", "-->", "<![CDATA[", "]]>", "\u2028", "\u2029",
  "&amp;&lt;&gt;", "&", ">", "<", '"', "'", "\\", "\\u003c", "$", "$$", "\n\r\t\b\f\v\0", "\ud800", "\udfff", "😀",
  "</script\u2028>", "<\u2029/script>", "a<b>c&d\u2028e\u2029f",
];

describe("scriptJson", () => {
  it("equals Next's escaping for every UTF-16 code unit", () => {
    const differ: number[] = [];
    for (let c = 0; c <= 0xffff; c++) if (ours(String.fromCharCode(c)) !== next(String.fromCharCode(c))) differ.push(c);
    expect(differ).toEqual([]);
  });

  it("equals Next's escaping for hostile strings and random mixes", () => {
    const pool = [...HOSTILE, "a", "é", "日", " ", "\u2028<&>", String.fromCharCode(0x7f)];
    let seed = 42;
    const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed % n);
    const strings = [...HOSTILE];
    for (let i = 0; i < 20000; i++) { let s = ""; for (let k = rand(12); k >= 0; k--) s += pool[rand(pool.length)]; strings.push(s); }
    expect(strings.filter((s) => ours(s) !== next(s))).toEqual([]);
  });

  it("leaves nothing that can end or alter the script", () => {
    for (const s of HOSTILE) expect(flightScript(s).slice(8, -9)).not.toMatch(/<|>|&|\u2028|\u2029/);
  });
});
