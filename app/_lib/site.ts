import type { Metadata } from "next";

// The site's address. Canonical URLs, the sitemap and shared links name it,
// also when served from a preview deployment.
export const SITE_URL = "https://meet.hn";

// The share card of every page. Next merges a page's metadata into its
// layout's one key at a time: a page that sets openGraph (for its own url)
// replaces the layout's whole block, so it spreads this one.
export const siteOpenGraph = {
  siteName: "meet.hn",
  title: "meet.hn",
  description: "Meet the Hacker News community in your city",
  images: [{ url: "og-800-600.png", width: 800, height: 600 }],
} satisfies Metadata["openGraph"];
