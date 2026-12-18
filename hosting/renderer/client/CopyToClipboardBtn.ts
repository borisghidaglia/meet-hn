// components/CopyToClipboardBtn.tsx: Radix's tooltip trigger on a span (closed).
import { stub } from "./stub.ts";

export const CopyToClipboardBtn = stub("CopyToClipboardBtn", ({ children }, r) =>
  `<span class="cursor-pointer" data-state="closed">${r.html(children)}</span>`);
