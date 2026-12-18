/** @type {import('next').NextConfig} */

const nextConfig = {
  // Dev only: Next 16 blocks dev assets (HMR, client chunks such as the map)
  // for origins other than localhost. Add more hosts, e.g. a Tailscale name
  // for testing on a phone, with DEV_ORIGINS=host1,host2.
  allowedDevOrigins: [
    "127.0.0.1",
    ...(process.env.DEV_ORIGINS?.split(",") ?? []),
  ],
  // The only raster images are two ~2 KB social icons: serve them as they are
  // instead of through (billed) Image Optimization. Logos are SVG, already
  // served as is.
  images: { unoptimized: true },
  // Off for now: with it on, prefetching a link that redirects (a city's old
  // id or name, still shown by a stale page or an open tab) repeats forever,
  // ~20 requests/s. It gave no measurable speed here. Turn it back on once a
  // Next release fixes https://github.com/vercel/next.js/issues/100431 (its
  // test: https://github.com/vercel/next.js/pull/101693).
  experimental: { optimisticRouting: false },
  logging: {
    fetches: {
      fullUrl: true,
    },
  },
};

module.exports = nextConfig;
