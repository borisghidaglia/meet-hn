// HN usernames are letters, digits, "-" and "_". Anything else is refused:
// "x/../pg" would make the API URL below read pg's profile, and list a fake
// user on pg's page. Tabs and newlines are dropped first, as the URL parser
// always did (a username pasted with a tab still finds its profile).
const hnApiId = (username: string) => {
  const id = username.replace(/[\t\n\r]/g, "");
  return /^[A-Za-z0-9_-]+$/.test(id) ? id : null;
};

// HN's API didn't answer clearly (an error status, a body that isn't a
// profile or null, or no answer at all). Never read as "no such user":
// sign-up and delete refuse, with a "try again" message, rather than act on
// a profile they couldn't see.
export class HnUnavailable extends Error {
  constructor(cause: string) {
    super(`HN's API: ${cause}`);
    this.name = "HnUnavailable";
  }
}
export const HN_UNAVAILABLE_MESSAGE = "Hacker News's API isn't answering right now, so your HN profile couldn't be checked. Please try again in a few minutes.";

// The HN user, as HN's API has it: null when HN has no such user (yet), and
// no "about" when theirs is empty. Rows are keyed by the returned `id`, never
// by what was typed: a row's name and its about then always come from the
// same profile, whatever string reached the URL. Throws HnUnavailable unless
// the answer is a clear success: a 200 holding either a profile or null.
export async function getHnUser(
  username: string,
): Promise<null | { id: string; about?: string }> {
  const id = hnApiId(username);
  if (id === null) return null;
  let res: Response;
  try {
    res = await fetch(`${process.env.HN_API ?? "https://hacker-news.firebaseio.com"}/v0/user/${id}.json`);
  } catch (e) {
    throw new HnUnavailable(`no answer (${(e as Error)?.message})`);
  }
  if (res.status !== 200) throw new HnUnavailable(`HTTP ${res.status}`);
  let user: unknown;
  try {
    user = await res.json();
  } catch {
    throw new HnUnavailable("not JSON");
  }
  if (user === null) return null;
  if (typeof user === "object" && typeof (user as { id?: unknown }).id === "string") return user as { id: string; about?: string };
  throw new HnUnavailable("not a profile");
}
