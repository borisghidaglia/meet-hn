import "server-only";

// Nominatim allows 1 request a second from the whole site, and the site is
// many function instances. Before each server-side call (the live
// app/_db/Place.ts lookupOsm and containingCity, patched by hosting/build.sh)
// an instance takes the turn: one conditional write on a single item, which
// passes only when the last turn is at least SPACING_MS old. A taker that
// loses waits for the next slot. After WAIT_MS it gives up with OsmBusy, and
// the sign-up answers "try again" instead of queueing without end.
// The picker's search runs in each visitor's browser, so it is that visitor's
// IP, not the site's. Results stay cached 24 h (Place.ts).

import { UpdateCommand } from "@aws-sdk/lib-dynamodb";

import { docClient } from "@/app/_db/Client";

const TABLE = () => process.env.DYNAMODB_TABLE!;
const KEY = { entityType: "LIMIT", entityId: "#nominatim" }; // no HN username starts with "#"
export const SPACING_MS = 1100; // a margin over 1 s for clocks that differ between instances
const WAIT_MS = 5000;

export class OsmBusy extends Error {
  name = "OsmBusy";
}
export const isOsmBusy = (e: unknown) => (e as { name?: string })?.name === "OsmBusy";
export const OSM_BUSY_MESSAGE = "Many people are signing up right now: please try again in a minute.";

export async function osmTurn() {
  const start = Date.now();
  for (;;) {
    const now = Date.now();
    try {
      await docClient.send(new UpdateCommand({
        TableName: TABLE(), Key: KEY, UpdateExpression: "SET lastAt = :now",
        ConditionExpression: "attribute_not_exists(lastAt) OR lastAt <= :free",
        ExpressionAttributeValues: { ":now": now, ":free": now - SPACING_MS },
        ReturnValuesOnConditionCheckFailure: "ALL_OLD",
      }));
      return;
    } catch (e) {
      if ((e as { name?: string })?.name !== "ConditionalCheckFailedException") throw e;
      const last = Number((e as { Item?: { lastAt?: { N?: string } } }).Item?.lastAt?.N ?? now);
      const wait = Math.max(50, last + SPACING_MS - now) + Math.random() * 200;
      if (now + wait - start > WAIT_MS) throw new OsmBusy("Nominatim: no turn within 5 s");
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}
