// A country's flag from its two-letter code (regional indicator letters), or a
// globe for a place without one.
export function getFlagEmoji(countryCode?: string) {
  if (countryCode === undefined) return "🌍";
  const codePoints = countryCode
    .toUpperCase()
    .split("")
    .map((char) => 127397 + char.charCodeAt(0));
  return String.fromCodePoint(...codePoints);
}
