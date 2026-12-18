import "server-only";

// Notes: what a change still owes, saved in the same all-or-nothing write as
// the change itself, so it is never forgotten (MARK items, as before).
//   - a page note per (city, person): that person's entry on that city's page
//     must be set from their row (they joined, left, moved or edited); with
//     no person, the page only needs rendering again (its map zoom changed);
//   - a one-off for a redirect, a Telegram message or a suspects alert.
// A page note's key is the city and the person, so a newer change by them
// replaces it, and a publish reads all of a city's notes in one query and
// applies them in one write. A note is deleted once applied, on condition it
// is still the one applied (a newer one stays).
//
// Every note carries markedAt, the time of its change: the sparse index
// entityType-markedAt-index (only notes have markedAt) lets the sweep find
// notes older than a request can live, in one small query.

import { DeleteCommand, GetCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";

import { docClient } from "@/app/_db/Client";

const TABLE = () => process.env.DYNAMODB_TABLE!;
export const NOTES_INDEX = "entityType-markedAt-index";

export type Mark =
  // A city to publish: with a person to set from their row, or (a zoom note)
  // only re-rendered for its map zoom, once the cities in `after` (whose
  // change moves it) have published their counts.
  | { kind: "page"; id: string; username?: string; after?: string[] }
  | { kind: "redirect"; from: string; to: string }
  | { kind: "notify"; username: string; cityId: string }
  | { kind: "notifyDelete"; username: string }
  | { kind: "suspects"; cityId: string; suspects: { pageId: string; reason: string }[] };
export type MarkItem = {
  entityType: "MARK"; entityId: string; markedAt: number; by: string; mark: Mark;
  claimedUntil?: number; attempts?: number;
};

export const pageNoteId = (cityId: string, username = "") => `page#${cityId}#${username}`;
// One page note per (city, person), and per (city, change it follows): "@"
// can't be in an HN username.
export const noteId = (mark: Mark, now: number, seq: number, by: string) =>
  mark.kind !== "page" ? `${mark.kind}#${now}#${by}#${seq}` : pageNoteId(mark.id, mark.username ?? (mark.after?.length ? `@${mark.after[0]}` : ""));

// A city whose publish is still owed for a person: its counts on the map may
// not be written yet.
export const owesPeople = async (cityId: string) => (await cityNotes(cityId)).some((n) => n.mark.kind === "page" && !!n.mark.username);
export const noteItem = (mark: Mark, now: number, seq: number, by: string): MarkItem => ({
  entityType: "MARK", entityId: noteId(mark, now, seq, by), markedAt: now, by, mark,
});

// A city's open page notes, as they are now (strongly consistent).
export async function cityNotes(cityId: string): Promise<MarkItem[]> {
  const out: MarkItem[] = [];
  let start: Record<string, unknown> | undefined;
  do {
    const r = await docClient.send(new QueryCommand({
      TableName: TABLE(), ConsistentRead: true, ExclusiveStartKey: start,
      KeyConditionExpression: "entityType = :m AND begins_with(entityId, :p)",
      ExpressionAttributeValues: { ":m": "MARK", ":p": pageNoteId(cityId) },
    }));
    out.push(...((r.Items ?? []) as MarkItem[]));
    start = r.LastEvaluatedKey;
  } while (start);
  return out;
}
export type OpenNote = MarkItem & { stuckAt?: number };
export const sameNotes = (a: OpenNote[], b: OpenNote[]) =>
  a.length === b.length && a.every((n, i) => n.entityId === b[i]!.entityId && n.markedAt === b[i]!.markedAt && n.stuckAt === b[i]!.stuckAt);

// (A note set aside has no markedAt: it is deleted on its stuckAt instead.)
export const deleteNote = (item: Pick<MarkItem, "entityId" | "markedAt"> & { stuckAt?: number }) =>
  docClient
    .send(new DeleteCommand({
      TableName: TABLE(), Key: { entityType: "MARK", entityId: item.entityId },
      ...(item.markedAt !== undefined
        ? { ConditionExpression: "markedAt = :t", ExpressionAttributeValues: { ":t": item.markedAt } }
        : { ConditionExpression: "attribute_not_exists(markedAt) AND stuckAt = :s", ExpressionAttributeValues: { ":s": item.stuckAt } }),
    }))
    .catch((e) => { if (e?.name !== "ConditionalCheckFailedException") throw e; });

// --- the sweep's side ---

// Notes older than `cut`, oldest first, from the sparse index (keys only).
export async function oldNotes(cut: number, limit: number) {
  const r = await docClient.send(new QueryCommand({
    TableName: TABLE(), IndexName: NOTES_INDEX, Limit: limit,
    KeyConditionExpression: "entityType = :m AND markedAt < :cut",
    ExpressionAttributeValues: { ":m": "MARK", ":cut": cut },
  }));
  return (r.Items ?? []) as { entityId: string; markedAt: number }[];
}

// Takes a note for `ms` so two sweeps don't both work on it, and counts the
// attempt. The condition is also the strongly consistent check that the note
// is still there as the index showed it (the index lags a deletion): the
// note as it is now, or null when it is gone, changed or taken.
export async function claimNote(n: { entityId: string; markedAt: number }, now: number, ms: number): Promise<MarkItem | null> {
  try {
    const r = await docClient.send(new UpdateCommand({
      TableName: TABLE(), Key: { entityType: "MARK", entityId: n.entityId },
      UpdateExpression: "SET claimedUntil = :until ADD attempts :one",
      ConditionExpression: "markedAt = :t AND (attribute_not_exists(claimedUntil) OR claimedUntil < :now)",
      ExpressionAttributeValues: { ":until": now + ms, ":t": n.markedAt, ":now": now, ":one": 1 },
      ReturnValues: "ALL_NEW",
    }));
    return r.Attributes as MarkItem;
  } catch (e) {
    if ((e as { name?: string })?.name === "ConditionalCheckFailedException") return null;
    throw e;
  }
}

// A note that failed every attempt: out of the index (no markedAt), so the
// sweep stops meeting it; it stays in the table, and a page note is still
// applied by its city's next publish (which reads the table, not the index).
export const setAside = (n: MarkItem, now: number) =>
  docClient
    .send(new UpdateCommand({
      TableName: TABLE(), Key: { entityType: "MARK", entityId: n.entityId },
      UpdateExpression: "REMOVE markedAt SET stuckAt = :now, stuckFrom = :t",
      ConditionExpression: "markedAt = :t", ExpressionAttributeValues: { ":t": n.markedAt, ":now": now },
    }))
    .catch((e) => { if (e?.name !== "ConditionalCheckFailedException") throw e; });

export async function getNote(entityId: string) {
  const r = await docClient.send(new GetCommand({ TableName: TABLE(), Key: { entityType: "MARK", entityId }, ConsistentRead: true }));
  return r.Item as MarkItem | undefined;
}
