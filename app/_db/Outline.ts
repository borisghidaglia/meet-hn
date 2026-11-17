import "server-only";

// OUTLINE items: a page's simplified OSM outline (app/_lib/outline.ts), kept
// apart from its CITY item so the map's markers never carry it.
//   entityType "OUTLINE", entityId = the page id
//   outline: the coordinates as a JSON string, or absent with none: true
//            when OSM has no area for it (a pin-only place)
// A page without an OUTLINE item is measured from its pin until
// scripts/places/outlines.ts fills it in.

import { GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import { unstable_cache, updateTag } from "next/cache";
import { cache } from "react";

import { docClient } from "@/app/_db/Client";
import { OUTLINE_KEY, outlineLookupUrl } from "@/app/_lib/nominatim";
import { decodeOutline, encodeOutline, forStorage, Outline, outlineOf } from "@/app/_lib/outline";

const TABLE = () => process.env.DYNAMODB_TABLE!;
const UA = "meet.hn (https://meet.hn)";
export const outlineTag = (id: string) => `outline-${encodeURIComponent(id)}`;

export const getOutline = cache((id: string) =>
  OUTLINE_KEY.test(id)
    ? unstable_cache(
        async (id: string): Promise<string | null> => {
          const r = await docClient.send(new GetCommand({ TableName: TABLE(), Key: { entityType: "OUTLINE", entityId: id } }));
          return typeof r.Item?.outline === "string" ? r.Item.outline : null;
        },
        ["outline", encodeURIComponent(id)],
        { tags: ["outlines", outlineTag(id)] },
      )(id).then(decodeOutline)
    : Promise.resolve(null),
);

export async function getOutlines(ids: string[]): Promise<Map<string, Outline>> {
  const out = new Map<string, Outline>();
  await Promise.all(
    ids.map(async (id) => {
      const o = await getOutline(id);
      if (o) out.set(id, o);
    }),
  );
  return out;
}

// A new page's outline, at sign-up. A failure leaves the page on its pin
// rather than failing the sign-up; scripts/places/outlines.ts fills it later.
export async function storeOutline(id: string) {
  if (!OUTLINE_KEY.test(id)) return;
  try {
    const res = await fetch(outlineLookupUrl([id]), { headers: { "User-Agent": UA } });
    if (!res.ok) return;
    const [r] = (await res.json()) as { geojson?: unknown }[];
    if (!r) return;
    const raw = outlineOf(r.geojson);
    const o = raw && forStorage(raw);
    await docClient.send(
      new PutCommand({
        TableName: TABLE(),
        Item: { entityType: "OUTLINE", entityId: id, ...(o ? { outline: encodeOutline(o) } : { none: true }), fetchedAt: Date.now() },
      }),
    );
    updateTag(outlineTag(id));
  } catch {}
}
