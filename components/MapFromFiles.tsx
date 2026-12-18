"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

import type { MapCity } from "@/app/_lib/mapCity";
import { keepUnchanged, toCities, type Counts, type MapBase } from "./mapList";
import MapContainerClient from "./MapContainerClient";
import MapError from "./MapError";

// The map's markers, from map/base.json and map/counts.json (./mapList.ts).
// The counts change with every sign-up, and the map stays mounted across
// navigations: read once, its hover numbers would be the ones of the tab's
// first page for as long as the tab stays open. So they are read again on
// each navigation and when the tab is shown again, at most every REFRESH_MS
// (the file is cached at the edge and purged on change; unchanged, the
// browser's revalidation is a 304).
const REFRESH_MS = 30_000;

const getJson = async (url: string) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json();
};
// base.json changes only with a deploy: read once (again after a failure).
let base: Promise<{ places: MapBase[] }> | null = null;
const readBase = () =>
  (base ??= getJson("/map/base.json").catch((e) => {
    base = null;
    throw e;
  }));
const load = async (): Promise<MapCity[]> => {
  const [b, counts] = (await Promise.all([readBase(), getJson("/map/counts.json")])) as [{ places: MapBase[] }, Counts];
  return toCities(b, counts);
};
// Started as soon as this module runs in the browser, like the map's chunk.
const first = typeof window === "undefined" ? null : load();
let readAt = Date.now();

export default function MapFromFiles({ className }: { className: string }) {
  const [list, setList] = useState<MapCity[] | "error" | null>(null);
  const pathname = usePathname();
  useEffect(() => {
    // A refresh that landed first is newer: keep it.
    first?.then(
      (l) => setList((shown) => (Array.isArray(shown) ? shown : l)),
      () => setList((shown) => (Array.isArray(shown) ? shown : "error")),
    );
  }, []);
  useEffect(() => {
    const refresh = () => {
      if (Date.now() - readAt < REFRESH_MS) return;
      readAt = Date.now();
      load().then(
        (next) => setList((shown) => (Array.isArray(shown) ? keepUnchanged(shown, next) : next)),
        () => {}, // the list shown stays; tried again on the next navigation
      );
    };
    refresh(); // this effect runs again on each navigation
    const onShow = () => {
      if (document.visibilityState === "visible") refresh();
    };
    document.addEventListener("visibilitychange", onShow);
    return () => document.removeEventListener("visibilitychange", onShow);
  }, [pathname]);
  if (list === null) return null; // the preview shows, as while the live map's chunk loads
  return (
    <>
      <MapContainerClient cities={list === "error" ? [] : list} className={className} />
      {list === "error" ? <MapError /> : null}
    </>
  );
}
