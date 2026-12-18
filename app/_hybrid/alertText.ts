// The alert email's problems and its text (alerts.ts sends it). Plain
// TypeScript, no imports: alertText.test.ts runs it.

export type Problem =
  // a publish gave up in its own request (the change is saved; its note waits for the sweep)
  | { kind: "failed"; cityId: string; page?: string; usernames: string[]; reason: string }
  // the sweep published a city whose note a request had left
  | { kind: "recovered"; cityId: string; page?: string; usernames: string[] }
  // a page's data file and its count disagreed: rebuilt from the table
  | { kind: "mismatch"; cityId: string; page?: string; listed: number; count: number }
  // a city's count differed from its rows: set to the rows' number
  | { kind: "countFixed"; cityId: string; page?: string; from: number; to: number }
  // someone left a city whose count was already 0 (the change went through, the count stayed 0)
  | { kind: "floor"; cityId: string; username: string }
  // a note failed every attempt and was set aside
  | { kind: "stuck"; cityId?: string; note: string; reason: string };

// The message: problems by city, the first 20 cities in full; the counts
// fixed on their own; how many notes still wait. Pure.
const SHOWN = 20;
const PER_CITY = 10;
export function summary(problems: (Problem & { at: number })[], waiting: number, now: number) {
  const time = (t: number) => new Date(t).toISOString().replace("T", " ").slice(0, 19) + " UTC";
  const fixed = problems.filter((p) => p.kind === "countFixed" || p.kind === "recovered");
  const open = problems.filter((p) => !(p.kind === "countFixed" || p.kind === "recovered"));
  const byCity = new Map<string, (Problem & { at: number })[]>();
  for (const p of open) {
    const k = ("cityId" in p && p.cityId) || "(no city)";
    byCity.set(k, [...(byCity.get(k) ?? []), p]);
  }
  const line = (p: Problem & { at: number }) => {
    switch (p.kind) {
      case "failed": return `${time(p.at)} page not updated (${p.reason}); waiting: ${p.usernames.join(", ") || "-"}${p.page ? ` ${p.page}` : ""}`;
      case "mismatch": return `${time(p.at)} page listed ${p.listed} but the count was ${p.count}: rebuilt from the table${p.page ? ` ${p.page}` : ""}`;
      case "floor": return `${time(p.at)} ${p.username} left while the count was already 0 (kept at 0)`;
      case "stuck": return `${time(p.at)} note ${p.note} failed every attempt (${p.reason}): set aside`;
      default: return `${time(p.at)} ${p.kind}`;
    }
  };
  const lines: string[] = [];
  const cities = [...byCity];
  for (const [city, ps] of cities.slice(0, SHOWN)) {
    lines.push(`City ${city}:`);
    for (const p of ps.slice(0, PER_CITY)) lines.push(`  - ${line(p)}`);
    if (ps.length > PER_CITY) lines.push(`  …and ${ps.length - PER_CITY} more.`);
  }
  if (cities.length > SHOWN) lines.push(`…and ${cities.length - SHOWN} more cities (${cities.slice(SHOWN).reduce((n, [, ps]) => n + ps.length, 0)} problems).`);
  if (fixed.length) {
    lines.push("", "Fixed on their own:");
    for (const p of fixed.slice(0, SHOWN))
      lines.push(p.kind === "countFixed" ? `  - ${time(p.at)} city ${p.cityId}: count ${p.from} → ${p.to} (from its rows)` : `  - ${time(p.at)} city ${p.cityId}: page updated by a later request (${("usernames" in p && p.usernames.join(", ")) || "re-render"})`);
    if (fixed.length > SHOWN) lines.push(`  …and ${fixed.length - SHOWN} more.`);
  }
  lines.push("", `Notes still waiting now: ${waiting}.`, `Sent ${time(now)}.`);
  const subject = open.length ? `meet.hn: ${open.length} problem${open.length > 1 ? "s" : ""}${fixed.length ? `, ${fixed.length} fixed` : ""}` : `meet.hn: ${fixed.length} fixed on their own`;
  return { subject, text: lines.map((l) => (l.length > 500 ? `${l.slice(0, 500)}…` : l)).join("\n") };
}
