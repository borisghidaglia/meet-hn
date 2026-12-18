// Renders a React element tree the way Next's prerender does for the server
// part of a page: React's RSC payload ("flight", which the browser's Next
// router reads) and the HTML React's server renderer writes from it. Server
// components (plain functions) are called; client components are the stubs in
// hosting/renderer/client/, each a reference to the build's module plus the HTML its
// server render gives (equal to Next's own output for every page: see
// hosting/renderer/render.ts).

export const CLIENT = Symbol.for("meet-hn.proto.client");
export type ClientStub = {
  [CLIENT]: string; // its name in template.json's client list
  html: (props: any, r: Renderer) => string;
};
// Thrown by a stub whose server render suspends for good (it reads the URL):
// the nearest Suspense writes React's "rendered on the client" marker.
export const BAILOUT = { bailout: true };
const BAILOUT_HTML = '<!--$!--><template data-dgst=""></template><!--/$-->';

const ELEMENT = Symbol.for("react.transitional.element");
const LEGACY_ELEMENT = Symbol.for("react.element");
const FRAGMENT = Symbol.for("react.fragment");
const SUSPENSE = Symbol.for("react.suspense");
const FORWARD_REF = Symbol.for("react.forward_ref");
const MEMO = Symbol.for("react.memo");

type El = { $$typeof: symbol; type: any; key: string | null; props: Record<string, any> };
const isElement = (v: any): v is El => v !== null && typeof v === "object" && (v.$$typeof === ELEMENT || v.$$typeof === LEGACY_ELEMENT);

// react-dom's attribute aliases (shared/getAttributeAlias.js).
const ALIASES: Record<string, string> = Object.fromEntries([
  ["className", "class"], ["htmlFor", "for"], ["httpEquiv", "http-equiv"], ["acceptCharset", "accept-charset"], ["crossOrigin", "crossorigin"],
  ...["accentHeight", "alignmentBaseline", "arabicForm", "baselineShift", "capHeight", "clipPath", "clipRule", "colorInterpolation",
    "colorInterpolationFilters", "colorProfile", "colorRendering", "dominantBaseline", "enableBackground", "fillOpacity", "fillRule",
    "floodColor", "floodOpacity", "fontFamily", "fontSize", "fontSizeAdjust", "fontStretch", "fontStyle", "fontVariant", "fontWeight",
    "glyphName", "glyphOrientationHorizontal", "glyphOrientationVertical", "horizAdvX", "horizOriginX", "imageRendering", "letterSpacing",
    "lightingColor", "markerEnd", "markerMid", "markerStart", "overlinePosition", "overlineThickness", "paintOrder", "pointerEvents",
    "renderingIntent", "shapeRendering", "stopColor", "stopOpacity", "strikethroughPosition", "strikethroughThickness", "strokeDasharray",
    "strokeDashoffset", "strokeLinecap", "strokeLinejoin", "strokeMiterlimit", "strokeOpacity", "strokeWidth", "textAnchor", "textDecoration",
    "textRendering", "transformOrigin", "underlinePosition", "underlineThickness", "unicodeBidi", "unicodeRange", "unitsPerEm", "vAlphabetic",
    "vHanging", "vIdeographic", "vMathematical", "vectorEffect", "vertAdvY", "vertOriginX", "vertOriginY", "wordSpacing", "writingMode", "xHeight",
  ].map((k) => [k, k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)]),
  ["panose1", "panose-1"], ["xmlnsXlink", "xmlns:xlink"],
  ...["Actuate", "Arcrole", "Href", "Role", "Show", "Title", "Type"].map((k) => [`xlink${k}`, `xlink:${k.toLowerCase()}`]),
  ["xmlBase", "xml:base"], ["xmlLang", "xml:lang"], ["xmlSpace", "xml:space"],
]);
const BOOLEAN = new Set(["allowFullScreen", "async", "autoPlay", "controls", "default", "defer", "disabled", "disablePictureInPicture",
  "disableRemotePlayback", "formNoValidate", "hidden", "inert", "loop", "noModule", "noValidate", "open", "playsInline", "readOnly",
  "required", "reversed", "scoped", "seamless", "itemScope"]);
const BOOLEANISH = new Set(["contentEditable", "draggable", "spellCheck", "value", "autoReverse", "externalResourcesRequired", "focusable", "preserveAlpha"]);
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "keygen", "link", "meta", "param", "source", "track", "wbr"]);
const SKIP = new Set(["children", "dangerouslySetInnerHTML", "suppressHydrationWarning", "suppressContentEditableWarning", "ref", "key"]);
const UNITLESS = new Set(["animationIterationCount", "aspectRatio", "flex", "flexGrow", "flexShrink", "fontWeight", "gridColumn", "gridRow", "lineHeight", "opacity", "order", "orphans", "scale", "tabSize", "widows", "zIndex", "zoom", "fillOpacity", "floodOpacity", "stopOpacity", "strokeOpacity", "strokeWidth"]);

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#x27;" };
export const escapeHtml = (s: string) => (/[&<>"']/.test(s) ? s.replace(/[&<>"']/g, (c) => ESC[c]) : s);
const styleText = (s: Record<string, unknown>) =>
  Object.entries(s)
    .filter(([, v]) => v != null && typeof v !== "boolean" && v !== "")
    .map(([k, v]) => `${k.startsWith("--") ? k : k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`).replace(/^ms-/, "-ms-")}:${typeof v === "number" && v !== 0 && !UNITLESS.has(k) ? `${v}px` : String(v).trim()}`)
    .join(";");

function attrs(props: Record<string, any>) {
  let s = "";
  for (const k in props) {
    const v = props[k];
    if (SKIP.has(k) || v == null || typeof v === "function" || typeof v === "symbol") continue;
    if (k === "style") { if (typeof v === "object") { const t = styleText(v); if (t) s += ` style="${escapeHtml(t)}"`; } continue; }
    const name = ALIASES[k] ?? k;
    if (BOOLEAN.has(k)) { if (v) s += ` ${name}=""`; continue; }
    if (typeof v === "boolean") {
      if (BOOLEANISH.has(k) || k.startsWith("data-") || k.startsWith("aria-")) s += ` ${name}="${v}"`;
      continue;
    }
    s += ` ${name}="${escapeHtml(String(v))}"`;
  }
  return s;
}

const jsonString = (s: string) => JSON.stringify(s[0] === "$" ? `$${s}` : s);

// A subtree every page may show many times (a social's logo): sent once per
// page as its own row, and referenced ("$<id>") where it appears, as React
// does for an object it has already sent.
export type Shared = { id: string; f: string; h: string; used: string[] };
type Ids = { fragment: string; suspense: string; client: (name: string) => string };

// One render: the flight for a tree and its HTML, the client modules it uses
// (each with a fixed row id) and the shared rows it references.
export class Renderer {
  used = new Set<string>();
  rows = new Set<Shared>();
  private lastText = false; // React's server renderer puts <!-- --> between two text nodes
  constructor(
    private ids: Ids,
    private shared: Map<object, Shared>,
  ) {}

  // A subtree as a shared row (rendered once, by a renderer of its own).
  static share(el: object, id: string, ids: Ids): Shared {
    const r = new Renderer(ids, new Map());
    const n = r.node(el, true);
    return { id, f: n.f, h: n.h, used: [...r.used] };
  }

  // Flight (JSON text) for any value React can pass from the server.
  value(v: any): string {
    if (v === undefined) return '"$undefined"';
    if (v === null || typeof v === "boolean" || typeof v === "number") return JSON.stringify(v);
    if (typeof v === "string") return jsonString(v);
    if (Array.isArray(v)) return `[${v.map((x) => this.value(x)).join(",")}]`;
    if (isElement(v)) return this.node(v, false).f;
    if (typeof v === "object") {
      let s = "", first = true;
      for (const k in v) { s += `${first ? "" : ","}${JSON.stringify(k)}:${this.value(v[k])}`; first = false; }
      return `{${s}}`;
    }
    throw new Error(`can't send ${typeof v} to the client`);
  }

  // A child: its flight, and (when `html`) its HTML.
  node(v: any, html = true): { f: string; h: string } {
    if (v === null || v === undefined || typeof v === "boolean") return { f: v === undefined ? '"$undefined"' : JSON.stringify(v), h: "" };
    if (typeof v === "string" || typeof v === "number") {
      const s = String(v);
      if (!html || s === "") return { f: typeof v === "number" ? JSON.stringify(v) : jsonString(s), h: "" };
      const h = (this.lastText ? "<!-- -->" : "") + escapeHtml(s);
      this.lastText = true;
      return { f: typeof v === "number" ? JSON.stringify(v) : jsonString(s), h };
    }
    if (Array.isArray(v)) {
      let f = "", h = "";
      for (let i = 0; i < v.length; i++) { const n = this.node(v[i], html); f += (i ? "," : "") + n.f; h += n.h; }
      return { f: `[${f}]`, h };
    }
    if (!isElement(v)) throw new Error(`not a React node: ${typeof v}`);
    const s = this.shared.get(v);
    if (s) {
      this.rows.add(s);
      for (const u of s.used) this.used.add(u);
      this.lastText = false;
      return { f: `"$${s.id}"`, h: html ? s.h : "" };
    }
    return this.element(v, html);
  }

  html(v: any) { return this.node(v, true).h; }

  private element(el: El, html: boolean, key = el.key): { f: string; h: string } {
    const { type, props } = el;
    const k = key === null ? "null" : JSON.stringify(key);
    if (typeof type === "string") {
      let p = "", first = true;
      for (const name in props) {
        if (name === "children") continue;
        p += `${first ? "" : ","}${JSON.stringify(name)}:${this.value(props[name])}`;
        first = false;
      }
      let h = "";
      if (html) { h = `<${type}${attrs(props)}${VOID.has(type) ? "/>" : ">"}`; this.lastText = false; }
      if (props.children !== undefined) {
        const c = this.node(props.children, html);
        p += `${first ? "" : ","}"children":${c.f}`;
        h += c.h;
      } else if (html && props.dangerouslySetInnerHTML) h += props.dangerouslySetInnerHTML.__html ?? "";
      if (html && !VOID.has(type)) { h += `</${type}>`; this.lastText = false; }
      return { f: `["$",${JSON.stringify(type)},${k},{${p}}]`, h };
    }
    if (type === FRAGMENT) {
      if (key === null) return this.node(props.children, html);
      const c = this.node(props.children, html);
      return { f: `["$","$${this.ids.fragment}",${k},{"children":${c.f}}]`, h: c.h };
    }
    if (type === SUSPENSE) {
      const fallback = this.value(props.fallback ?? null);
      const lastText = this.lastText;
      let c: { f: string; h: string };
      let h: string;
      try {
        this.lastText = false;
        c = this.node(props.children, html);
        h = `<!--$-->${c.h}<!--/$-->`;
      } catch (e) {
        if (e !== BAILOUT) throw e;
        this.lastText = lastText;
        c = { f: this.value(props.children), h: "" };
        h = BAILOUT_HTML;
      }
      this.lastText = false;
      return { f: `["$","$${this.ids.suspense}",${k},{"fallback":${fallback},"children":${c.f}}]`, h: html ? h : "" };
    }
    if (type && typeof type === "object" && CLIENT in type) {
      const stub = type as ClientStub;
      this.used.add(stub[CLIENT]);
      const f = `["$","$L${this.ids.client(stub[CLIENT])}",${k},${this.value(props)}]`;
      if (!html) return { f, h: "" };
      const h = stub.html(props, this);
      this.lastText = false;
      return { f, h };
    }
    // Server components: called; a key on one goes to what it returns.
    if (type?.$$typeof === MEMO) return this.element({ ...el, type: type.type }, html, key);
    let out: unknown;
    if (typeof type === "function") out = type(props);
    else if (type?.$$typeof === FORWARD_REF) out = type.render(props, undefined);
    else throw new Error(`unknown element type ${String(type)}`);
    if (out instanceof Promise) throw new Error("async server components aren't supported here");
    if (key !== null) {
      if (isElement(out) && out.key === null) return this.element(out, html, key);
      const c = this.node(out, html);
      return { f: `["$","$${this.ids.fragment}",${k},{"children":${c.f}}]`, h: c.h };
    }
    return this.node(out, html);
  }
}
