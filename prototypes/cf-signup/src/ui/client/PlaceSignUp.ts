// components/PlaceSignUp.tsx: its Suspense reads the URL, so a prerendered
// page leaves it to the browser.
import { stub } from "./stub.ts";

export const PlaceSignUp = stub("PlaceSignUp", () => '<!--$!--><template data-dgst=""></template><!--/$-->');
