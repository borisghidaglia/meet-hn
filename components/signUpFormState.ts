import type { FormCity } from "@/app/_db/schema";

// The sign-up form saves what was typed in localStorage under this key
// (components/SignUpForm.tsx). City pages read its username to tell whether
// to offer "Live here? Join", and save where a sign-up or a move landed
// (components/PlaceSignUp.tsx).
export const SIGN_UP_FORM_KEY = "signUpFormState";

// What the form saves, in its order (the form compares saved strings).
export type SavedSignUpForm = {
  username: string;
  city: FormCity | undefined; // the page the pick resolved to (+ pickId)
  selectedSocialsNamesToValue?: { [name: string]: string | undefined };
  selectedTags: string[];
};

// Saves the form as a user now listed on `place` would fill it: that place,
// and their socials and interests as listed, so the text it shows is the one
// in their HN profile. An open form (another tab) takes it up (storage event;
// one is sent to this tab too, as @uidotdev/usehooks does).
export function saveListedSignUpForm(
  username: string,
  place: FormCity,
  socials: [name: string, value: string][],
  tags: string[],
) {
  const state: SavedSignUpForm = {
    username,
    city: place,
    selectedSocialsNamesToValue: socials.length
      ? Object.fromEntries(socials)
      : undefined,
    selectedTags: tags,
  };
  try {
    const newValue = JSON.stringify(state);
    localStorage.setItem(SIGN_UP_FORM_KEY, newValue);
    window.dispatchEvent(
      new StorageEvent("storage", { key: SIGN_UP_FORM_KEY, newValue }),
    );
  } catch {
    // Storage blocked: nothing was saved, nothing to correct.
  }
}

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

// Calls `onChange` when the saved form changes (another tab, or this one:
// saveListedSignUpForm), for useSyncExternalStore with savedUsername.
export function subscribeToSavedForm(onChange: () => void) {
  window.addEventListener("storage", onChange);
  return () => window.removeEventListener("storage", onChange);
}

// Where the form opens with a place picked: /?place=<page id>.
export const signUpHref = (placeId: string) =>
  `/?${new URLSearchParams({ place: placeId })}`;
