// next/image's static imports as one build hashes them (/_next/static/media/
// <name>.<hash>.<ext>, with its size and blur). components/Socials imports
// them once, at load, so each is one object filled in when a template is
// read (hosting/renderer/render.ts createRenderer): the renderer is bundled once and
// works with any build's template.
export type MediaImport = { src: string; width: number; height: number; blurDataURL?: string; blurWidth?: number; blurHeight?: number };

const blank = (): MediaImport => ({ src: "", width: 0, height: 0 });
export const media: Record<string, MediaImport> = { "at.hn.png": blank(), "cal.com-twitter-pp.jpg": blank() };

export function setMedia(m: Record<string, MediaImport>) {
  for (const [name, obj] of Object.entries(media)) {
    const v = m[name];
    if (!v) throw new Error(`template: no image ${name}`);
    for (const k of Object.keys(obj)) delete (obj as Record<string, unknown>)[k];
    Object.assign(obj, v);
  }
}
