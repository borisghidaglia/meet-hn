// components/HighlightMe.tsx: reads the URL, so its Suspense (the page's) is
// left to the browser.
import { BAILOUT } from "../tree.ts";
import { stub } from "./stub.ts";

export const HighlightMe = stub("HighlightMe", () => {
  throw BAILOUT;
});
