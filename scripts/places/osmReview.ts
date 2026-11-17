// What scripts/places/osmCheck.ts concludes from OSM's own answers (the OSM
// API, never Nominatim), as a pure function so the rules are tested offline.
// It only proposes: every fix goes through scripts/places/cleanup.ts (dry run
// first, journaled, rollback) once Boris has approved it (docs/adr/0002
// decision 15).

import type { Item } from "../cityOps";
import { checkInvariants, OSM_ID, Rekey, Rename } from "./plan";

// One OSM object as the OSM API reports it.
export type OsmState =
  | { status: "live"; version: number; timestamp: string; changeset?: number; tags: Record<string, string> }
  // Deleted: when, and the tags of its last visible version.
  | { status: "deleted"; deletedAt: string; lastTags: Record<string, string> }
  | { status: "never-existed" }
  | { status: "error"; detail: string };

// Live OSM objects carrying a deleted page's Wikidata item (Overpass).
export type Candidate = { id: string; tags: Record<string, string> };

export type Finding = { id: string; name: string; hackers: number; kind: Kind; detail: string };
export type Kind =
  | "deleted" // a successor is proposed
  | "deleted-recent" // deleted less than WAIT_DAYS ago: may be reverted, wait
  | "deleted-no-successor" // none, or several: a person decides
  | "never-existed"
  | "no-name" // live but nameless: vandalism, or an object that never had one
  | "name-differs" // OSM's names no longer include the page's
  | "error";

export const WAIT_DAYS = 7;
const PAGE_KEYS = new Set(["entityType", "entityId", "id", "hackers", "createdAt"]);
const fold = (s: string) => s.replace(/ß/g, "ss").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/[\s-]+/g, " ").trim();
const NAME_KEYS = /^(name|official_name|alt_name|short_name|old_name|int_name|loc_name)(:.+)?$/;
const namesOf = (tags: Record<string, string>) =>
  Object.entries(tags).filter(([k]) => NAME_KEYS.test(k)).flatMap(([, v]) => v.split(";")).map(fold);

export function reviewOsm(items: Item[], osm: Map<string, OsmState>, candidates: Map<string, Candidate[]>, now = Date.now()) {
  const pages = items.filter((i) => i.entityType === "CITY" && OSM_ID.test(i.entityId));
  const findings: Finding[] = [];
  const renames: Rename[] = [];
  const rekeys: Rekey[] = [];
  const add = (p: Item, kind: Kind, detail: string) =>
    findings.push({ id: p.entityId, name: String(p.name ?? ""), hackers: Number(p.hackers ?? 0), kind, detail });

  for (const p of pages) {
    const s = osm.get(p.entityId);
    if (!s) { add(p, "error", "not checked"); continue; }
    if (s.status === "error") { add(p, "error", s.detail); continue; }
    if (s.status === "never-existed") { add(p, "never-existed", "the OSM API has no such object"); continue; }
    if (s.status === "deleted") {
      const days = (now - Date.parse(s.deletedAt)) / 864e5;
      const qid = (p.wikidata as string | undefined) ?? s.lastTags.wikidata;
      const found = qid ? (candidates.get(p.entityId) ?? []) : [];
      if (days < WAIT_DAYS) add(p, "deleted-recent", `deleted ${s.deletedAt.slice(0, 10)}, under ${WAIT_DAYS} days ago: check again later`);
      else if (found.length !== 1)
        add(p, "deleted-no-successor", !qid ? "deleted; no Wikidata item to find its successor" : `deleted; ${found.length} live objects carry ${qid}: ${found.map((c) => c.id).join(", ") || "none"}`);
      else {
        const to = found[0]!.id;
        add(p, "deleted", `deleted ${s.deletedAt.slice(0, 10)}; ${to} is the one live object with ${qid}`);
        // Same name and spot as the page today; the planner adds id, count, date.
        const create = Object.fromEntries(Object.entries(p).filter(([k]) => !PAGE_KEYS.has(k)));
        rekeys.push({ from: p.entityId, to, create, why: `${p.entityId} deleted in OSM; ${to} carries the same Wikidata ${qid}` });
      }
      continue;
    }
    const names = namesOf(s.tags);
    if (!s.tags.name) {
      add(p, "no-name", `live, no name tag (v${s.version}, ${s.timestamp.slice(0, 10)}${s.changeset ? `, changeset ${s.changeset}` : ""}): if tags were just wiped, it is vandalism; wait for the revert`);
      continue;
    }
    // Fine when the page's name is one of OSM's, or whole words of one
    // ("Nelson" in "Nelson City", "Semarang" in "Kota Semarang").
    const own = fold(String(p.name ?? ""));
    if (!names.some((n) => n === own || ` ${n} `.includes(` ${own} `))) {
      const name = s.tags["name:en"] ?? s.tags.name;
      add(p, "name-differs", `OSM name "${s.tags.name}"${s.tags["name:en"] ? `, English "${s.tags["name:en"]}"` : ""}`);
      const full = String(p.fullName ?? "");
      renames.push({
        id: p.entityId, from: String(p.name), name,
        fullName: full.includes(",") ? `${name}${full.slice(full.indexOf(","))}` : name,
        why: `OSM's name for ${p.entityId} is now "${s.tags.name}" (proposed; review before use)`,
      });
    }
  }

  const inv = checkInvariants(items);
  const counts = {
    pages: pages.length,
    live: [...osm.values()].filter((s) => s.status === "live").length,
    ...Object.fromEntries(
      (["deleted", "deleted-recent", "deleted-no-successor", "never-existed", "no-name", "name-differs", "error"] as Kind[]).map((k) => [k, findings.filter((f) => f.kind === k).length]),
    ),
    redirects: items.filter((i) => i.entityType === "REDIRECT").length,
    redirectsNotOneHop: inv.redirectsNotOneHop.length,
    redirectsShadowed: inv.redirectsShadowed.length,
    nonOsmPages: inv.nonOsmPages.length,
  };
  return { counts, findings, redirectProblems: { notOneHop: inv.redirectsNotOneHop, shadowed: inv.redirectsShadowed }, proposals: { renames, rekeys } };
}
