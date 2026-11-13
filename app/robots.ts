import type { MetadataRoute } from "next";

import { SITE_URL } from "@/app/_lib/site";

// meet.hn/robots.txt: everything may be crawled; the sitemap lists the pages.
export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: "*", allow: "/" },
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
