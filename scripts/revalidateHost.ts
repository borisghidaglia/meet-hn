// The server scripts/revalidateTags.ts posts to: REVALIDATE_HOST when set
// (local-area/env.sh sets the local one), localhost:3000 in development, else
// the live site. The local setup (LOCAL_ONLY) never reaches the live site:
// one run without env.sh loaded once revalidated meet.hn from a local copy.
export function revalidateHost(env: {
  REVALIDATE_HOST?: string;
  NODE_ENV?: string;
  LOCAL_ONLY?: string;
}) {
  const host =
    env.REVALIDATE_HOST ??
    (env.NODE_ENV === "development" ? "http://localhost:3000" : "https://meet.hn");
  if (env.LOCAL_ONLY && !/^http:\/\/localhost[:/]/.test(host))
    throw new Error(`LOCAL_ONLY is set: refusing to revalidate ${host}`);
  return host;
}
