// HN usernames are letters, digits, "-" and "_". Anything else is refused:
// "x/../pg" would make the API URL below read pg's profile, and list a fake
// user on pg's page. Tabs and newlines are dropped first, as the URL parser
// always did (a username pasted with a tab still finds its profile).
const hnApiId = (username: string) => {
  const id = username.replace(/[\t\n\r]/g, "");
  return /^[A-Za-z0-9_-]+$/.test(id) ? id : null;
};

// The HN user, as HN's API has it: null when HN has no such user (yet), and
// no "about" when theirs is empty. Rows are keyed by the returned `id`, never
// by what was typed: a row's name and its about then always come from the
// same profile, whatever string reached the URL.
export async function getHnUser(
  username: string,
): Promise<null | { id: string; about?: string }> {
  const id = hnApiId(username);
  if (id === null) return null;
  const user = await fetch(`${process.env.HN_API ?? "https://hacker-news.firebaseio.com"}/v0/user/${id}.json`).then(
    (res) => res.json(),
  );
  return typeof user?.id === "string" ? user : null;
}
