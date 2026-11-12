// A city page's one URL: /city/<id>/<Name>, the form users paste into their
// HN profiles (components/SignUpForm.tsx). Only this form is prerendered; the
// page redirects every other form here (a bare id, an old or misspelled name,
// a merged id).

// Spaces become dashes; nothing else changes, so the links people have
// already pasted keep landing on the prerendered page.
export const citySlug = (name: string) => name.split(" ").join("-");

// Percent-encoded as browsers encode a typed or pasted URL (é → %C3%A9, the
// commas of "lat,lon" ids kept), so redirects and router links point to the
// very URL that was prerendered.
const segment = (s: string) => encodeURIComponent(s).replaceAll("%2C", ",");

// (A page without a name, which none has, would be the bare /city/<id>.)
export const cityPath = (city: { id: string; name: string }) => {
  const slug = citySlug(city.name);
  return `/city/${segment(city.id)}${slug ? `/${segment(slug)}` : ""}`;
};
