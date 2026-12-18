import "server-only";

// Alerts to the admin, batched: the first problem is emailed at once; the
// ones after it, within WINDOW of the last email, wait and go out together in
// one summary when the window ends. No cron: the state is one DynamoDB item,
// claimed with a conditional write (one sender per window, whatever the
// number of instances), and the window's end is a one-off alarm in the
// writer Worker's Durable Object (hosting/writer/edge.ts), which calls /api/alerts.
//   ALERT #state           lastSentAt, alarmFor (the window an alarm is set for)
//   ALERT ev#<at>#<rand>   one problem, until it is sent
// The email goes through the writer Worker (Cloudflare's send_email, to the
// verified address it holds as a secret); Telegram if that fails.

import { BatchWriteCommand, PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";

import { docClient } from "@/app/_db/Client";
import { escapeCharsForTelegramAPI, sendMessage } from "@/app/_lib/telegram";

import { type Problem, summary } from "./alertText";
import { NOTES_INDEX } from "./notes";

export type { Problem };

const TABLE = () => process.env.DYNAMODB_TABLE!;
export const WINDOW_MS = 15 * 60_000;
const STATE = { entityType: "ALERT", entityId: "#state" };

type Event = { entityType: "ALERT"; entityId: string; at: number; problem: Problem };

// Never throws: an alert that can't be saved is logged, and the change it is
// about still goes through.
export async function alert(problem: Problem) {
  const now = Date.now();
  console.error("alert", JSON.stringify(problem));
  try {
    await docClient.send(new PutCommand({
      TableName: TABLE(),
      Item: { entityType: "ALERT", entityId: `ev#${now}#${Math.random().toString(36).slice(2, 10)}`, at: now, problem } satisfies Event,
    }));
    await flushOrWait(now);
  } catch (e) {
    console.error("alert: not saved or sent", e);
  }
}

// Sends now if the window is over (or nothing was ever sent); otherwise makes
// sure one alarm is set for the window's end. Returns when to try again.
export async function flushOrWait(now = Date.now()): Promise<{ sent: number } | { retryAt: number }> {
  let before: number | undefined;
  try {
    const r = await docClient.send(new UpdateCommand({
      TableName: TABLE(), Key: STATE, UpdateExpression: "SET lastSentAt = :now",
      ConditionExpression: "attribute_not_exists(lastSentAt) OR lastSentAt <= :free",
      ExpressionAttributeValues: { ":now": now, ":free": now - WINDOW_MS },
      ReturnValues: "UPDATED_OLD", ReturnValuesOnConditionCheckFailure: "ALL_OLD",
    }));
    before = r.Attributes?.lastSentAt as number | undefined;
  } catch (e) {
    if ((e as { name?: string })?.name !== "ConditionalCheckFailedException") throw e;
    // The item as the refusal found it (DynamoDB's own format, as osm.ts reads it).
    const last = Number((e as { Item?: { lastSentAt?: { N?: string } } }).Item?.lastSentAt?.N ?? now);
    const retryAt = last + WINDOW_MS + 5_000;
    // One alarm per window: only the first problem to wait sets it.
    try {
      await docClient.send(new UpdateCommand({
        TableName: TABLE(), Key: STATE, UpdateExpression: "SET alarmFor = :last",
        ConditionExpression: "lastSentAt = :last AND (attribute_not_exists(alarmFor) OR alarmFor <> :last)",
        ExpressionAttributeValues: { ":last": last },
      }));
      try {
        await setAlarm(retryAt);
      } catch (e3) {
        // No alarm after all: let the next problem in this window set it.
        await docClient.send(new UpdateCommand({
          TableName: TABLE(), Key: STATE, UpdateExpression: "REMOVE alarmFor", ConditionExpression: "alarmFor = :last", ExpressionAttributeValues: { ":last": last },
        })).catch(() => {});
        throw e3;
      }
    } catch (e2) {
      if ((e2 as { name?: string })?.name !== "ConditionalCheckFailedException") throw e2;
    }
    return { retryAt };
  }
  const sent = await send(now);
  if (sent) return { sent };
  // Nothing was waiting (another sender got it): the window goes back to how
  // it was, so the next problem is still sent at once. One that came in while
  // this claim held the window (and so set no alarm) is sent now.
  const reverted = await docClient.send(new UpdateCommand({
    TableName: TABLE(), Key: STATE, ConditionExpression: "lastSentAt = :now", ExpressionAttributeValues: { ":now": now, ...(before === undefined ? {} : { ":b": before }) },
    UpdateExpression: before === undefined ? "REMOVE lastSentAt" : "SET lastSentAt = :b",
  })).then(() => true, () => false);
  if (reverted && (await events()).length) return flushOrWait();
  return { sent: 0 };
}

async function setAlarm(at: number) {
  if (!process.env.WRITER_URL) return; // no writer (unit tests): the next problem or call sends it
  const r = await fetch(`${process.env.WRITER_URL}/__alarm`, {
    method: "POST", cache: "no-store",
    headers: { authorization: `Bearer ${process.env.R2_SHIM_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ at }),
  });
  if (!r.ok) throw new Error(`alarm: ${r.status}`);
}

async function events() {
  const out: Event[] = [];
  let start: Record<string, unknown> | undefined;
  do {
    const r = await docClient.send(new QueryCommand({
      TableName: TABLE(), ConsistentRead: true, ExclusiveStartKey: start,
      KeyConditionExpression: "entityType = :a AND begins_with(entityId, :e)", ExpressionAttributeValues: { ":a": "ALERT", ":e": "ev#" },
    }));
    out.push(...((r.Items ?? []) as Event[]));
    start = r.LastEvaluatedKey;
  } while (start);
  return out;
}

// Everything waiting, in one message; the events sent are then deleted.
async function send(now: number) {
  const evs = await events();
  if (!evs.length) return 0;
  const waiting = await openNotes();
  const { subject, text } = summary(evs.map((e) => ({ at: e.at, ...e.problem })), waiting, now);
  try {
    await email(subject, text);
  } catch (e) {
    console.error("alert email failed, Telegram instead", e);
    await sendMessage(process.env.TELEGRAM_CHAT_ID!, escapeCharsForTelegramAPI(`${subject}\n\n${text}`.slice(0, 3900)));
  }
  for (let i = 0; i < evs.length; i += 25) {
    let req: Record<string, unknown[]> | undefined = { [TABLE()]: evs.slice(i, i + 25).map((e) => ({ DeleteRequest: { Key: { entityType: "ALERT", entityId: e.entityId } } })) };
    for (let tries = 0; req && Object.keys(req).length; tries++) {
      if (tries) await new Promise((r) => setTimeout(r, Math.min(100 * 2 ** tries, 2000)));
      if (tries > 8) throw new Error("alert events: not deleted"); // sent again next time
      const r = await docClient.send(new BatchWriteCommand({ RequestItems: req as never }));
      req = r.UnprocessedItems as typeof req;
    }
  }
  return evs.length;
}

async function email(subject: string, text: string) {
  if (!process.env.WRITER_URL) throw new Error("no writer");
  const r = await fetch(`${process.env.WRITER_URL}/__email`, {
    method: "POST", cache: "no-store",
    headers: { authorization: `Bearer ${process.env.R2_SHIM_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ subject, text }),
  });
  if (!r.ok) throw new Error(`email: ${r.status} ${await r.text()}`);
}

// Notes still open (any age), from the notes index: keys only, so a count is cheap.
async function openNotes() {
  let n = 0;
  let start: Record<string, unknown> | undefined;
  do {
    const r = await docClient.send(new QueryCommand({
      TableName: TABLE(), IndexName: NOTES_INDEX, Select: "COUNT", ExclusiveStartKey: start,
      KeyConditionExpression: "entityType = :m", ExpressionAttributeValues: { ":m": "MARK" },
    }));
    n += r.Count ?? 0;
    start = r.LastEvaluatedKey;
  } while (start);
  return n;
}
