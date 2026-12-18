// next/link: <a {...rest} href>.
import { stub, attr } from "./stub.ts";

const Link = stub("Link", ({ href, children, className, prefetch, replace, scroll, ...rest }, r) =>
  `<a${attr("class", className)}${Object.entries(rest).map(([k, v]) => attr(k, v)).join("")}${attr("href", href)}>${r.html(children)}</a>`);
export default Link;
