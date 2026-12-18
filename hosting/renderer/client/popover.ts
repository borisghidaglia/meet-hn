// components/ui/popover.tsx (Radix), closed: the trigger's own element with
// Radix's attributes; the content is in a portal, so not in the HTML.
import { stub, withAttrs } from "./stub.ts";

export const Popover = stub("Popover", ({ children }, r) => r.html(children));
export const PopoverTrigger = stub("PopoverTrigger", ({ children }, r) => {
  const h = r.html(children);
  const open = h.slice(0, h.indexOf(">"));
  return withAttrs(h, `${/ type="/.test(open) ? "" : ' type="button"'} aria-haspopup="dialog" aria-expanded="false" data-state="closed"`);
});
export const PopoverContent = stub("PopoverContent", () => "");
export const PopoverAnchor = stub("PopoverAnchor", ({ children }, r) => r.html(children));
