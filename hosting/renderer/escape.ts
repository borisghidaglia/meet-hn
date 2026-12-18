// The flight inside a <script>, escaped exactly as Next does it
// (next/dist/shared/lib/htmlescape.js htmlEscapeJsonString, applied to
// JSON.stringify([1, chunk]) in app-render/use-flight-response.js): the JSON
// string with each of & > < U+2028 U+2029 written as its \uXXXX escape, so
// no "</script", "<!--" or line separator can end or alter the script.
// One replaceAll per character instead of Next's regex with a callback: the
// same output (each replacement is ASCII without any of the five), faster.
// hosting/test/escape.test.ts checks it against Next's own function.
const ESC: [string, string][] = [["&", "\\u0026"], [">", "\\u003e"], ["<", "\\u003c"], ["\u2028", "\\u2028"], ["\u2029", "\\u2029"]];

export function scriptJson(s: string): string {
  let j = JSON.stringify(s);
  for (const [c, e] of ESC) if (j.includes(c)) j = j.replaceAll(c, e);
  return j;
}

// The whole <script> Next writes for one flight chunk.
export const flightScript = (flight: string) => `<script>self.__next_f.push([1,${scriptJson(flight)}])</script>`;
