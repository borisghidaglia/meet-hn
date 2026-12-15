# Later

## Serve the API at meet.hn/api (same origin) instead of api.meet.hn

A later improvement, not urgent. The forms would call `/api/*` on the site's
own origin:

- no CORS, so a sign-up skips its preflight round trip, and the 429 needs no
  CORS rule;
- one hostname; cookies possible later if ever needed;
- ad blockers: a small gain at most (they rarely block an `api.` subdomain).

How, on the free plans (to check before building):

- a Worker route on `meet.hn/api/*` that forwards to the Vercel API and adds the
  edge header itself (the header's secret as a Worker secret). An origin rule
  likely can't do it: it would have to change the Host header (Enterprise);
- the rate-limit rule (one on the free plan) extended to `meet.hn/api/*`; it
  runs before the Worker;
- the site rebuilt with the API at `/api`, and `api.meet.hn` kept for a while
  for pages still open in browsers;
- cost: every API call goes through the Worker: free up to 100,000 a day, then
  Workers Paid (about $5/month).
