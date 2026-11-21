// DynamoDB writes for city re-keying, with a journal and a rollback. Shared by
// scripts/migrateCityIdentity.ts (the OSM migration) and
// scripts/fixPlaceLabels.ts (pages created from addresses or postcodes).

import { DeleteCommand, PutCommand, QueryCommand, ScanCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { readFileSync, writeFileSync } from "fs";

import { docClient } from "./common";

export type Item = Record<string, any> & { entityType: string; entityId: string };
export type Ops = {
  cityPuts: { item: Item; before: Item | null; why: string }[];
  redirectPuts: { item: Item; before: Item | null }[];
  userMoves: { username: string; from: string; to: string }[];
  cityDeletes: { before: Item }[];
  // Users removed outright (a deleted HN account, on Boris's decision); their
  // page's count is recomputed after.
  userDeletes?: { before: Item }[];
};

export function tableOps(TABLE: string, MODE: "dry-run" | "apply" | "rollback") {
  // The only door to DynamoDB. In a dry run anything but a read throws.
  const READS = new Set([ScanCommand.name, QueryCommand.name]);
  async function send(cmd: any): Promise<any> {
    if (MODE === "dry-run" && !READS.has(cmd.constructor.name)) throw new Error(`dry run: refusing ${cmd.constructor.name}`);
    return docClient.send(cmd);
  }

  async function scanAll(): Promise<Item[]> {
    const items: Item[] = [];
    let ExclusiveStartKey: Record<string, any> | undefined;
    do {
      const r = await send(new ScanCommand({ TableName: TABLE, ExclusiveStartKey }));
      items.push(...(r.Items ?? []));
      ExclusiveStartKey = r.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return items;
  }
  // Users per page, read from the user rows themselves with a strongly
  // consistent read of the base table: the cityId index lags the writes just
  // made, and a count taken through it can miss them (and stay wrong, since a
  // second run plans nothing).
  async function userCounts(): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    let ExclusiveStartKey: Record<string, any> | undefined;
    do {
      const r = await send(new QueryCommand({
        TableName: TABLE, ConsistentRead: true, ProjectionExpression: "cityId",
        KeyConditionExpression: "entityType = :u", ExpressionAttributeValues: { ":u": "USER" }, ExclusiveStartKey,
      }));
      for (const u of r.Items ?? []) if (typeof u.cityId === "string") counts.set(u.cityId, (counts.get(u.cityId) ?? 0) + 1);
      ExclusiveStartKey = r.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return counts;
  }
  const usersOn = async (cityId: string): Promise<number> => (await userCounts()).get(cityId) ?? 0;
  // Every page a run touched gets the count its user rows give, once all user
  // writes are done (sign-ups may land during the run). A page gone meanwhile
  // is left alone, never created.
  async function recount(ids: Iterable<string>) {
    const counts = await userCounts();
    for (const id of new Set(ids))
      await send(new UpdateCommand({
        TableName: TABLE, Key: { entityType: "CITY", entityId: id }, UpdateExpression: "SET hackers = :n",
        ConditionExpression: "attribute_exists(entityId)", ExpressionAttributeValues: { ":n": counts.get(id) ?? 0 },
      })).catch((e) => { if (e?.name !== "ConditionalCheckFailedException") throw e; });
    return counts;
  }
  const touched = (ops: Ops) => [
    ...ops.cityPuts.map((c) => c.item.entityId),
    ...ops.cityDeletes.map((d) => d.before.entityId),
    ...ops.userMoves.flatMap((m) => [m.from, m.to]),
    ...(ops.userDeletes ?? []).map((d) => d.before.cityId as string),
  ];

  async function apply(ops: Ops, journalPath: string) {
    // Journal first: every original item, and every key we create.
    writeFileSync(journalPath, JSON.stringify({ table: TABLE, at: new Date().toISOString(), ops }, null, 1));
    console.log(`journal → ${journalPath}`);
    for (const c of ops.cityPuts)
      await send(new PutCommand({ TableName: TABLE, Item: c.item, ...(c.before ? {} : { ConditionExpression: "attribute_not_exists(entityId)" }) }))
        .catch((e) => { if (e?.name !== "ConditionalCheckFailedException") throw e; });
    for (const r of ops.redirectPuts) await send(new PutCommand({ TableName: TABLE, Item: r.item }));
    let moved = 0;
    for (const m of ops.userMoves)
      await send(new UpdateCommand({
        TableName: TABLE, Key: { entityType: "USER", entityId: m.username },
        UpdateExpression: "SET cityId = :to", ConditionExpression: "cityId = :from",
        ExpressionAttributeValues: { ":to": m.to, ":from": m.from },
      })).then(() => moved++, (e) => { if (e?.name !== "ConditionalCheckFailedException") throw e; });
    let removed = 0;
    for (const d of ops.userDeletes ?? [])
      await send(new DeleteCommand({
        TableName: TABLE, Key: { entityType: "USER", entityId: d.before.entityId },
        ConditionExpression: "attribute_exists(entityId)",
      })).then(() => removed++, (e) => { if (e?.name !== "ConditionalCheckFailedException") throw e; });
    const counts = await recount(touched(ops));
    const kept: string[] = [];
    for (const d of ops.cityDeletes) {
      if ((counts.get(d.before.entityId) ?? 0) > 0) { kept.push(d.before.entityId); continue; } // someone still there: keep
      await send(new DeleteCommand({ TableName: TABLE, Key: { entityType: "CITY", entityId: d.before.entityId } }));
    }
    console.log(`applied: ${ops.cityPuts.length} city puts, ${ops.redirectPuts.length} redirects, ${moved} users moved, ${removed} users removed, ${ops.cityDeletes.length - kept.length} cities retired${kept.length ? `, kept (still has users): ${kept.join(", ")}` : ""}`);
  }

  async function rollback(journalPath: string) {
    const { table, ops } = JSON.parse(readFileSync(journalPath, "utf8")) as { table: string; ops: Ops };
    if (table !== TABLE) throw new Error(`journal is for ${table}, not ${TABLE}`);
    const skipped: string[] = [];
    for (const d of ops.userDeletes ?? [])
      await send(new PutCommand({ TableName: TABLE, Item: d.before, ConditionExpression: "attribute_not_exists(entityId)" }))
        .catch((e) => { if (e?.name === "ConditionalCheckFailedException") skipped.push(`user ${d.before.entityId} signed up again since: kept`); else throw e; });
    for (const m of ops.userMoves)
      await send(new UpdateCommand({
        TableName: TABLE, Key: { entityType: "USER", entityId: m.username },
        UpdateExpression: "SET cityId = :from", ConditionExpression: "cityId = :to",
        ExpressionAttributeValues: { ":to": m.to, ":from": m.from },
      })).catch((e) => { if (e?.name === "ConditionalCheckFailedException") skipped.push(`user ${m.username} moved since`); else throw e; });
    for (const d of ops.cityDeletes) await send(new PutCommand({ TableName: TABLE, Item: d.before }));
    for (const r of ops.redirectPuts)
      await send(r.before ? new PutCommand({ TableName: TABLE, Item: r.before }) : new DeleteCommand({ TableName: TABLE, Key: { entityType: "REDIRECT", entityId: r.item.entityId } }));
    // Pages as they were, then their counts from the user rows as they are now
    // (the journal's counts predate anyone who joined or moved since).
    for (const c of ops.cityPuts) if (c.before) await send(new PutCommand({ TableName: TABLE, Item: c.before }));
    const counts = await recount(touched(ops));
    for (const c of ops.cityPuts) {
      if (c.before) continue;
      if ((counts.get(c.item.entityId) ?? 0) > 0) { skipped.push(`city ${c.item.entityId} has users that signed up since: kept`); continue; }
      await send(new DeleteCommand({ TableName: TABLE, Key: { entityType: "CITY", entityId: c.item.entityId } }));
    }
    console.log(`rolled back ${journalPath}${skipped.length ? `\n  skipped:\n    ${skipped.join("\n    ")}` : ""}`);
  }

  return { send, scanAll, usersOn, apply, rollback };
}
