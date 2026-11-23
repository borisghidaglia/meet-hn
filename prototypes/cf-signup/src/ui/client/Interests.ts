// components/Interests.tsx: the switch, off (as prerendered).
import { stub } from "./stub.ts";

export const InterestsSwitch = stub("InterestsSwitch", () =>
  '<button type="button" role="switch" aria-checked="false" class="-mr-1 flex min-h-11 shrink-0 items-center gap-2 rounded-md px-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#ff6600]">Interests<span aria-hidden="true" class="relative h-6 w-10 rounded-full transition-colors motion-reduce:transition-none bg-gray-400"><span class="absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform motion-reduce:transition-none "></span></span></button>');
export const InterestsProvider = stub("InterestsProvider", ({ children }, r) => `<div data-interests="off" class="contents">${r.html(children)}</div>`);
