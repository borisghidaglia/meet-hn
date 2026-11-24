// GET /api/redo: the daily backstop (vercel.json cron, with Vercel's
// CRON_SECRET), for marks no later API call has picked up. Also redoes
// map/counts.json for every page with members, to correct any drift.

import { QueryCommand } from "@aws-sdk/lib-dynamodb";

import { docClient } from "@/app/_db/Client";
import { City } from "@/app/_db/schema";
import { redoCounts, redoStale } from "@/app/_hybrid/redo";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: Request) {
  if (!process.env.CRON_SECRET || req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`)
    return new Response("Unauthorized", { status: 401 });
  const stale = await redoStale(5 * 60_000, 50);
  let pages = 0;
  const counts = await redoCounts(async () => {
    const all: City[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const r = await docClient.send(new QueryCommand({
        TableName: process.env.DYNAMODB_TABLE!, KeyConditionExpression: "entityType = :c", ExpressionAttributeValues: { ":c": "CITY" }, ExclusiveStartKey: start,
      }));
      all.push(...((r.Items ?? []) as City[]));
      start = r.LastEvaluatedKey;
    } while (start);
    pages = all.length;
    return all;
  });
  return Response.json({ stale, counts, pages });
}
