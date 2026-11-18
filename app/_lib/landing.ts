// Where a sign-up or a move lands: the place page with ?me=<username>, which
// scrolls to that user's row and highlights it (components/HighlightMe.tsx),
// then drops the parameter. A plain module, so the server action can read it.
export const ME_PARAM = "me";

export const landingPath = (placePath: string, username: string) =>
  `${placePath}?${new URLSearchParams({ [ME_PARAM]: username })}`;
