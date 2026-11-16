import "server-only";

// Who is on which page, and the counts that follow from it (docs/adr/0002,
// decision 8). A page's hacker count can never go negative:
// - a sign-up reads the user straight from the table, never from a cache;
// - it saves the user row and both counts in ONE all-or-nothing transaction;
// - the user row is written on condition it is still what was read, so a
//   double click or two tabs can't count anyone twice (the loser re-reads);
// - the old page is decremented only if it exists and its count is above 0,
//   and the decrement itself is conditional on both, so nothing ever creates
//   a page row or takes a count below 0.

import { GetCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";

import { docClient } from "@/app/_db/Client";
import { City, DbUser, UserWithoutMetadata } from "@/app/_db/schema";

const TABLE = () => process.env.DYNAMODB_TABLE!;
const cityKey = (id: string) => ({ entityType: "CITY", entityId: id });

export async function getUserFromDb(username: string): Promise<DbUser | undefined> {
  if (username === "") return undefined;
  const r = await docClient.send(
    new GetCommand({ TableName: TABLE(), Key: { entityType: "USER", entityId: username }, ConsistentRead: true }),
  );
  return r.Item as DbUser | undefined;
}

export async function getCityFromDb(id: string): Promise<City | undefined> {
  const r = await docClient.send(new GetCommand({ TableName: TABLE(), Key: cityKey(id), ConsistentRead: true }));
  return r.Item as City | undefined;
}

export type SignUpResult = { kind: "added" | "moved" | "same"; from?: string };
type TransactItems = NonNullable<ConstructorParameters<typeof TransactWriteCommand>[0]["TransactItems"]>;

// The transaction for one sign-up, from what the table holds now. Pure, so
// its rules are unit-tested (Membership.test.ts).
export function signUpWrites(
  table: string,
  user: UserWithoutMetadata,
  existing: DbUser | undefined,
  oldPage: Pick<City, "hackers"> | undefined, // the page `existing` is on, read now
  now: number,
): { items: TransactItems; result: SignUpResult } {
  const from = existing?.cityId;
  const items: TransactItems = [
    {
      Put: {
        TableName: table,
        Item: { entityType: "USER", entityId: user.username, ...user, createdAt: existing?.createdAt ?? now, updatedAt: now },
        ...(existing
          ? { ConditionExpression: "cityId = :from", ExpressionAttributeValues: { ":from": from } }
          : { ConditionExpression: "attribute_not_exists(entityId)" }),
      },
    },
  ];
  if (from === user.cityId) return { items, result: { kind: "same", from } };
  items.push({
    Update: {
      TableName: table, Key: cityKey(user.cityId), UpdateExpression: "ADD hackers :one",
      ConditionExpression: "attribute_exists(entityId)", ExpressionAttributeValues: { ":one": 1 },
    },
  });
  if (from !== undefined && oldPage && (oldPage.hackers ?? 0) > 0)
    items.push({
      Update: {
        TableName: table, Key: cityKey(from), UpdateExpression: "ADD hackers :minus",
        ConditionExpression: "attribute_exists(entityId) AND hackers > :zero",
        ExpressionAttributeValues: { ":minus": -1, ":zero": 0 },
      },
    });
  return { items, result: { kind: existing ? "moved" : "added", ...(from ? { from } : {}) } };
}

// Retries when the transaction lost a race (the user row or a count changed
// between the read and the write): it then re-reads and decides again.
async function transact<T>(build: () => Promise<{ items: TransactItems; result: T } | null>): Promise<T | null> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const plan = await build();
    if (!plan) return null;
    try {
      await docClient.send(new TransactWriteCommand({ TransactItems: plan.items }));
      return plan.result;
    } catch (e) {
      if ((e as { name?: string })?.name !== "TransactionCanceledException") throw e;
    }
  }
  throw new Error("The data kept changing while saving: please try again.");
}

// Adds the user to `user.cityId` (its page must exist), or moves them there
// from the page they are on. Never lists anyone twice: one USER row per name.
export async function saveSignUp(user: UserWithoutMetadata): Promise<SignUpResult> {
  return (await transact(async () => {
    const existing = await getUserFromDb(user.username);
    const oldPage = existing && existing.cityId !== user.cityId ? await getCityFromDb(existing.cityId) : undefined;
    return signUpWrites(TABLE(), user, existing, oldPage, Date.now());
  }))!;
}

export function removalWrites(table: string, user: DbUser, page: Pick<City, "hackers"> | undefined): TransactItems {
  const items: TransactItems = [
    {
      Delete: {
        TableName: table, Key: { entityType: "USER", entityId: user.username },
        ConditionExpression: "cityId = :c", ExpressionAttributeValues: { ":c": user.cityId },
      },
    },
  ];
  if (page && (page.hackers ?? 0) > 0)
    items.push({
      Update: {
        TableName: table, Key: cityKey(user.cityId), UpdateExpression: "ADD hackers :minus",
        ConditionExpression: "attribute_exists(entityId) AND hackers > :zero",
        ExpressionAttributeValues: { ":minus": -1, ":zero": 0 },
      },
    });
  return items;
}

// Removes the user and takes them off their page's count, all or nothing.
// Returns the removed user, or null when there is no such user.
export async function removeSignUp(username: string): Promise<DbUser | null> {
  return transact(async () => {
    const user = await getUserFromDb(username);
    if (!user) return null;
    return { items: removalWrites(TABLE(), user, await getCityFromDb(user.cityId)), result: user };
  });
}
