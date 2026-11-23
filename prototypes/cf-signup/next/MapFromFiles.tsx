"use client";

import { useEffect, useState } from "react";

import type { MapCity } from "@/app/_lib/mapCity";
import MapContainerClient from "./MapContainerClient";
import MapError from "./MapError";

// Prototype only: the live map's city list (app/_lib/mapCity.ts toMapCity,
// places with members only), built from map/base.json and map/counts.json.
type MapBase = { id: string; name: string; lat: number; lon: number; country?: string; countryCode?: string; links?: number };
type Counts = { counts: Record<string, number>; added: MapBase[] };

const load = async (): Promise<MapCity[]> => {
  const [base, counts] = (await Promise.all(
    ["/map/base.json", "/map/counts.json"].map(async (url) => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
      return res.json();
    }),
  )) as [{ places: MapBase[] }, Counts];
  return [...base.places, ...counts.added].flatMap(({ id, name, lat, lon, country, countryCode, links }) => {
    const hackers = counts.counts[id] ?? 0;
    return hackers > 0
      ? [{ id, name, hackers, lat, lon, ...(country === undefined ? {} : { country }), ...(countryCode === undefined ? {} : { countryCode }), ...(links ? { links } : {}) }]
      : [];
  });
};
// Started as soon as this module runs in the browser, like the map's chunk.
const cities = typeof window === "undefined" ? null : load();

export default function MapFromFiles({ className }: { className: string }) {
  const [list, setList] = useState<MapCity[] | "error" | null>(null);
  useEffect(() => {
    cities?.then(setList, () => setList("error"));
  }, []);
  if (list === null) return null; // the preview shows, as while the live map's chunk loads
  return (
    <>
      <MapContainerClient cities={list === "error" ? [] : list} className={className} />
      {list === "error" ? <MapError /> : null}
    </>
  );
}
