// Client components, seen from the prototype's server render: a reference to
// the module in the Next build (template.json) and the HTML its server render
// gives for a prerendered page (as in Next's own output: scripts/check-ui.ts).
import { CLIENT, escapeHtml, type ClientStub, type Renderer } from "../tree.ts";

export const stub = (name: string, html: (props: any, r: Renderer) => string): any => ({ [CLIENT]: name, html }) satisfies ClientStub;

// Attributes a client component passes on to its element, as React writes them.
export const attr = (name: string, v: unknown) => (v == null || v === false ? "" : ` ${name}="${escapeHtml(String(v))}"`);

// Adds attributes to the opening tag of an element's HTML (Radix's asChild).
export const withAttrs = (html: string, extra: string) => {
  const end = html.indexOf(">");
  return html[end - 1] === "/" ? `${html.slice(0, end - 1)}${extra}${html.slice(end - 1)}` : `${html.slice(0, end)}${extra}${html.slice(end)}`;
};
