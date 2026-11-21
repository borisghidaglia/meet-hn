// HN usernames are letters, digits, "-" and "_". Anything else is refused:
// "x/../pg" would make the API URL below read pg's profile, and list a fake
// user on pg's page. Tabs and newlines are dropped first, as the URL parser
// always did (a username pasted with a tab still finds its profile).
const hnApiId = (username: string) => {
  const id = username.replace(/[\t\n\r]/g, "");
  return /^[A-Za-z0-9_-]+$/.test(id) ? id : null;
};

// The HN user, as HN's API has it: null when HN has no such user (yet), and
// no "about" when theirs is empty.
export async function getHnUser(
  username: string,
): Promise<null | { about?: string }> {
  const id = hnApiId(username);
  if (id === null) return null;
  return fetch(`https://hacker-news.firebaseio.com/v0/user/${id}.json`).then(
    (res) => res.json(),
  );
}

export async function getHnUserAboutSection(username: string) {
  return (await getHnUser(username))?.about;
}
