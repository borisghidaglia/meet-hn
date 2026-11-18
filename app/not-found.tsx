import { RedirectHome } from "@/components/RedirectHome";

// Unknown URLs land on the map. Next renders this file with every page, not
// only on a miss, so the redirect lives in a Client Component that runs only
// when it is shown: calling redirect() here, on the server, failed on every
// render, and React's dev timing then threw "Failed to execute 'measure' on
// 'Performance': 'NotFound' cannot have a negative time stamp".
export default function NotFound() {
  return <RedirectHome />;
}
