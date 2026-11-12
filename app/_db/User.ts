import "server-only";

import {
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
} from "@aws-sdk/lib-dynamodb";
import { unstable_cache } from "next/cache";
import { cache } from "react";

import { docClient } from "@/app/_db/Client";
import { DbUser } from "@/app/_db/schema";
import { getClientUser } from "@/app/_db/User.client";

export const getUser = cache((username: string) =>
  unstable_cache(
    async (username: string) => {
      if (username === "") return;
      const getCommand = new GetCommand({
        TableName: process.env.DYNAMODB_TABLE!,
        Key: {
          entityType: "USER",
          entityId: username,
        },
      });

      const response = await docClient.send(getCommand);
      const user = response.Item as DbUser | undefined;
      return user;
    },
    [encodeURIComponent(username)],
    { tags: [encodeURIComponent(username), "users"] }, // "users": one tag for a bulk refresh (migration)
  )(username),
);

export const saveUser = async (
  user: Omit<DbUser, "createdAt"> & { createdAt?: number },
) => {
  const command = new PutCommand({
    TableName: process.env.DYNAMODB_TABLE!,
    Item: {
      entityType: "USER",
      entityId: user.username,
      ...user,
    },
  });

  const response = await docClient.send(command);
  return response;
};

export const deleteUser = async (user: DbUser) => {
  const command = new DeleteCommand({
    TableName: process.env.DYNAMODB_TABLE!,
    Key: {
      entityType: "USER",
      entityId: user.username,
    },
  });

  const response = await docClient.send(command);
  return response;
};

export const getUsers = cache((cityId: string) =>
  unstable_cache(
    async (cityId: string) => {
      const command = new QueryCommand({
        TableName: process.env.DYNAMODB_TABLE!,
        IndexName: "cityId-updatedAt-index",
        KeyConditionExpression: "cityId = :cityId",
        ExpressionAttributeValues: { ":cityId": cityId },
      });
      const response = await docClient.send(command);
      // TODO: find how to give type param to some func above instead of doing this?
      return response.Items as DbUser[];
    },
    [`${encodeURIComponent(cityId)}-users`],
    { tags: [`${encodeURIComponent(cityId)}-users`, "users"] },
  )(cityId),
);

// Per city id, how many of its users list interests, for the city page's
// placeholder (the map's marker data): it shows the Interests bar only where
// the page will. One read of all users, refreshed with the city list
// ("cities", marked stale by sign-ups, moves and deletions); an edit of
// one's interests shows on the next refresh.
export const getInterestCounts = cache(
  unstable_cache(
    async () => {
      const counts: Record<string, number> = {};
      let next: Record<string, unknown> | undefined;
      do {
        const response = await docClient.send(
          new QueryCommand({
            TableName: process.env.DYNAMODB_TABLE!,
            KeyConditionExpression: "entityType = :entityType",
            ExpressionAttributeValues: { ":entityType": "USER" },
            ProjectionExpression: "cityId, about",
            ExclusiveStartKey: next,
          }),
        );
        for (const user of (response.Items ?? []) as DbUser[]) {
          if (getClientUser(user).tags?.length) {
            counts[user.cityId] = (counts[user.cityId] ?? 0) + 1;
          }
        }
        next = response.LastEvaluatedKey;
      } while (next);
      return counts;
    },
    ["interest-counts"],
    { tags: ["cities", "users"] },
  ),
);
