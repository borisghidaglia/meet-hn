import "server-only";

// The city page's renderer in this function: the bundle (render.generated.js)
// with this build's template, which hosting/deploy.ts put on R2 next to the
// build's scripts (the pages it renders load those). Read once per instance.
import { BUILD } from "./build.generated";
import * as lib from "./render.generated.js";
import * as store from "./store";

export { lib };
export const templateKey = (build: string) => `_hybrid/template-${build}.json`;

let renderer: Promise<ReturnType<typeof lib.createRenderer>> | null = null;
export function getRenderer() {
  renderer ??= store.get(templateKey(BUILD)).then((f) => {
    if (!f) throw new Error(`no ${templateKey(BUILD)} on R2: deploy this build's files first`);
    return lib.createRenderer(JSON.parse(f.text));
  });
  renderer.catch(() => (renderer = null)); // a failed read is tried again by the next publish
  return renderer;
}
