import "server-only";

// Per-profile limits on real changes (a join, a move, a new about): a few
// seconds between two, and a daily budget, so one HN account swapping places
// can't buy thousands of renders, purges and messages a day. Read here,
// written by the sign-up's transaction (limitWrite), on condition nobody
// wrote it since: two tabs can't both pass.

import { GetCommand } from "@aws-sdk/lib-dynamodb";

import { docClient } from "@/app/_db/Client";

const TABLE = () => process.env.DYNAMODB_TABLE!;
export const COOLDOWN_MS = 10_000;
export const PER_DAY = 10;

type Limit = { entityType: "LIMIT"; entityId: string; lastAt: number; day: string; n: number };
const today = (now: number) => new Date(now).toISOString().slice(0, 10);

export async function readLimit(username: string): Promise<Limit | undefined> {
  const r = await docClient.send(new GetCommand({ TableName: TABLE(), Key: { entityType: "LIMIT", entityId: username }, ConsistentRead: true }));
  return r.Item as Limit | undefined;
}

export function limitMessage(l: Limit | undefined, now: number): string | null {
  if (!l) return null;
  if (now - l.lastAt < COOLDOWN_MS) return "You just changed your listing: wait a few seconds, then try again.";
  if (l.day === today(now) && l.n >= PER_DAY) return "This profile changed its listing too many times today: try again tomorrow.";
  return null;
}

export function limitWrite(username: string, read: Limit | undefined, now: number) {
  const day = today(now);
  return {
    Put: {
      TableName: TABLE(),
      Item: { entityType: "LIMIT", entityId: username, lastAt: now, day, n: read?.day === day ? read.n + 1 : 1 },
      ...(read
        ? { ConditionExpression: "lastAt = :last", ExpressionAttributeValues: { ":last": read.lastAt } }
        : { ConditionExpression: "attribute_not_exists(entityId)" }),
    },
  };
}
