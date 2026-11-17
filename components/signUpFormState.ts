// The sign-up form saves what was typed in localStorage under this key
// (components/SignUpForm.tsx). City pages read its username to tell whether
// to offer "Live here? Join" (components/PlaceSignUp.tsx).
export const SIGN_UP_FORM_KEY = "signUpFormState";

// The saved username, or "" (none saved, unreadable, or storage blocked).
export function savedUsername(): string {
  try {
    const saved: unknown = JSON.parse(
      localStorage.getItem(SIGN_UP_FORM_KEY) ?? "null",
    );
    const username =
      saved && typeof saved === "object" && "username" in saved
        ? saved.username
        : undefined;
    return typeof username === "string" ? username : "";
  } catch {
    return "";
  }
}

// Where the form opens with a place picked: /?place=<page id>, and for a user
// listed on another page &from=<that page>, so the form says what moves them.
export const signUpHref = (placeId: string, fromId?: string) =>
  `/?${new URLSearchParams({ place: placeId, ...(fromId ? { from: fromId } : {}) })}`;
