// The HN user, as HN's API has it: null when HN has no such user (yet), and
// no "about" when theirs is empty.
export async function getHnUser(
  username: string,
): Promise<null | { about?: string }> {
  return fetch(
    `https://hacker-news.firebaseio.com/v0/user/${username}.json`,
  ).then((res) => res.json());
}

export async function getHnUserAboutSection(username: string) {
  return (await getHnUser(username))?.about;
}
