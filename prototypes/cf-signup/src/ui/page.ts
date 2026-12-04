// The prototype Worker's renderer: src/ui/render.ts with the template of the
// last scripts/build-ui.sh (src/ui/generated/template.json).
// @ts-ignore: JSON import
import template from "./generated/template.json";
import { createRenderer, type Template } from "./render.ts";

export { flightOf, parseAbout, type PageCity, type PageUser, type StoredSocial } from "./render.ts";
export const { renderCityPage, routeTree } = createRenderer(template as Template);
