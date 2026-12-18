// next/image, unoptimized (next.config.js): one <img>.
import { stub, attr } from "./stub.ts";

const Image = stub("Image", ({ src, alt, width, height, className, title }) => {
  const s = typeof src === "string" ? { src } : src;
  return `<img${attr("alt", alt)}${attr("title", title)} loading="lazy"${attr("width", width ?? s.width)}${attr("height", height ?? s.height)} decoding="async" data-nimg="1"${attr("class", className)} style="color:transparent"${attr("src", s.src)}/>`;
});
export default Image;
