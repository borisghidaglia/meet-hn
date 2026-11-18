"use client";

import {
  icon,
  LatLngBounds,
  map as leafletMap,
  Map as LeafletMapClass,
  marker,
  Marker,
  tileLayer,
} from "leaflet";
import "leaflet/dist/leaflet.css";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useEffectEvent, useMemo, useRef } from "react";

import { markMapReady } from "@/app/_lib/mapReady";
import {
  CITY_ZOOM,
  getCoordinatesFromRegion,
  MAP_PREVIEW_ID,
  MAX_PLACE_ZOOM,
  parseAtParam,
  placeZoom,
  REGION_ZOOM,
  TILE_URL,
  WORLD_BOUNDS,
} from "@/app/_lib/mapView";
import { cityGeo } from "@/app/_lib/geo";

import iconSrc from "@/public/logo.svg";

import { MapCity, mapPlaces } from "@/app/_lib/mapCity";
import { cityPath } from "@/app/_lib/cityPath";
import { useGoToCity, usePendingCity } from "@/components/PendingCity";
import { usePickedPlace } from "@/components/PickedPlace";

// Long enough to skip markers the mouse only crosses.
const HOVER_PREFETCH_MS = 100;

const maxMarkerSize = 40;
// The grey pin of a sign-up pick with no page yet: the size of a page with a
// few hackers, at the zoom the map flies to.
const NEW_PLACE_PIN_SIZE = 24;

type CityMarker = Marker & { hackers: number; city: MapCity };
export default function MapContainer({
  cities,
  className,
}: {
  cities: MapCity[];
  className: string;
}) {
  const mapRef = useRef<HTMLDivElement>(null);
  const mapContainerRef = useRef<LeafletMapClass | undefined>(undefined);
  const router = useRouter();
  const { id } = useParams<{ id?: string }>();
  const selectedCityId = id ? decodeURIComponent(id) : undefined;
  const selectedCity = cities.find((city) => city.id === selectedCityId);
  const goToCity = useGoToCity();
  const pendingCity = usePendingCity();
  const picked = usePickedPlace();
  const markersRef = useRef<CityMarker[]>([]);
  // Where the markers are, for the zoom a place is shown at (placeZoom: the
  // page's preview uses the same list).
  const places = useMemo(() => mapPlaces(cities), [cities]);
  // An Effect Event: a new city list (after a sign-up) does not move the map.
  const centerOnPlace = useEffectEvent((coords: [number, number]) => {
    if (mapContainerRef.current)
      centerOn(mapContainerRef.current, coords, places);
  });
  // /?at=lat,lon: where an empty place's page sends its visitors. The map is
  // client-only, so reading it here keeps the home page static.
  const atParam = useSearchParams().get("at");
  // Answer a marker click at once: move the map and show what the marker
  // knows while the page loads (components/PendingCity.tsx). An Effect Event,
  // so the markers, bound once per city list, see the current selection.
  // A click goes to the city unless it is already the one shown, or the one
  // on its way: comparing with the address bar alone would ignore a click
  // back on this page's city while another loads, and that one would land.
  // Navigating supersedes the other navigation (Next drops its result).
  const onMarkerClick = useEffectEvent(
    (city: MapCity, coords: [number, number]) => {
      centerOnPlace(coords);
      if (city.id !== (pendingCity?.id ?? selectedCityId)) goToCity(city);
    },
  );

  useEffect(() => {
    if (
      typeof window === "undefined" ||
      !mapRef.current ||
      mapContainerRef.current !== undefined
    )
      return;

    // On a city page, open the map on that city right away (the effect below
    // would move it there anyway). Starting on the region first made Leaflet
    // fetch a screenful of zoom-3 tiles that were thrown away a moment later,
    // in front of the tile that is the page's LCP on mobile.
    // The same view as the preview's (app/_lib/mapView.ts): the city, else
    // ?at=, else the visitor's region.
    const userCoord = getCoordinatesFromRegion();
    const at = parseAtParam(atParam);
    const cityCoords = selectedCity && getCityCoords(selectedCity);
    const [center, zoom]: [[number, number], number] = cityCoords
      ? [cityCoords, placeZoom({ lat: cityCoords[0], lon: cityCoords[1] }, places)]
      : at
        ? [[at.lat, at.lon], CITY_ZOOM]
        : [[userCoord.lat, userCoord.lon], REGION_ZOOM];
    const mapContainer = leafletMap(mapRef.current, {
      maxBounds: new LatLngBounds(WORLD_BOUNDS),
      // Animate zooms of any depth (Leaflet's default is 4 levels) so moving
      // to a city from a world view is animated too (see centerOn).
      zoomAnimationThreshold: MAX_PLACE_ZOOM,
    }).setView(center, zoom);

    mapContainerRef.current = mapContainer;

    // The static preview (components/MapPreview.tsx) already shows these
    // tiles: let it show through until Leaflet's own copies have loaded, so
    // the markers appear on top of it right away, then hide it.
    const preview = document.getElementById(MAP_PREVIEW_ID);
    const container = mapContainer.getContainer();
    if (preview?.querySelector("img")) {
      container.style.background = "transparent";
      preview.querySelector("[data-attribution]")?.remove();
    }

    tileLayer(TILE_URL, {
      noWrap: true,
      maxZoom: 19,
      // Request the tiles a pan uncovers every 50 ms instead of every 200, so
      // centerOn's pan fills in sooner. Only tiles in view are ever fetched:
      // OSM's tile policy forbids fetching tiles the user isn't viewing.
      updateInterval: 50,
      attribution:
        '&copy; <a href="http://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    })
      .once("load", () => {
        if (preview) preview.style.display = "none";
        container.style.background = "";
        markMapReady();
      })
      .addTo(mapContainer);

    return () => {
      mapContainer.remove();
      mapContainerRef.current = undefined;
    };
    // Creates the map once; later city changes are handled by the next effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!selectedCity) return;

    const selectedCityCoords = getCityCoords(selectedCity);
    if (!selectedCityCoords) return;

    centerOnPlace(selectedCityCoords);
  }, [selectedCity]);

  // A later ?at= (an empty page reached by a link in the site, redirected
  // here) moves the map too. On mount this repeats the initial view: no-op.
  useEffect(() => {
    const at = parseAtParam(atParam);
    if (!at || selectedCity || !mapContainerRef.current) return;
    centerOn(mapContainerRef.current, [at.lat, at.lon]);
  }, [atParam, selectedCity]);

  useEffect(() => {
    if (!mapContainerRef.current) return;

    const markers: CityMarker[] = [];
    const cityHackers = cities.map((c) => c.hackers);
    const [min, max] = [Math.min(...cityHackers), Math.max(...cityHackers)];
    for (const city of cities) {
      const cityCoords = getCityCoords(city);
      if (!cityCoords) continue;

      // Compute icon sizes
      const initialZoom = mapContainerRef.current.getZoom();
      const minMarkerSize = getMinMarkerSize(initialZoom);
      const iconSize =
        minMarkerSize +
        (Math.log((city.hackers - min) * 0.1 + 1) /
          Math.log(2) /
          Math.log(max - min + 1)) *
          (maxMarkerSize - minMarkerSize);
      const MarkerIcon = icon({
        iconUrl: iconSrc.src,
        iconSize: [iconSize, iconSize],
      });

      const cityMarker = marker(cityCoords, { icon: MarkerIcon });
      cityMarker
        .bindTooltip(
          `${city.name}, ${city.hackers} ${
            city.hackers > 1 ? "hackers" : "hacker"
          }`,
        )
        .openTooltip();
      cityMarker.on("click", () => onMarkerClick(city, cityCoords));
      cityMarker.addTo(mapContainerRef.current);
      markers.push(Object.assign(cityMarker, { hackers: city.hackers, city }));
    }
    markersRef.current = markers;

    // Prefetch a city's page as its marker is pointed at, so the click finds
    // it ready (a page this CDN region hasn't served yet takes ~400 ms to
    // fetch from iad1). Mouse: after a short hover, not while sweeping across
    // markers. Touch: on touch-down, ahead of the click. Native pointer events
    // on the container, since Leaflet replaces marker icons on zoom and only
    // sees touches as (late) compatibility mouse events.
    const container = mapContainerRef.current.getContainer();
    const cityAt = (target: EventTarget | null) =>
      target instanceof Element &&
      target.classList.contains("leaflet-marker-icon")
        ? markers.find((m) => m.getElement() === target)?.city
        : undefined;
    let hoverTimer: ReturnType<typeof setTimeout> | undefined;
    const onPointerOver = (e: PointerEvent) => {
      const city = cityAt(e.target);
      if (!city || e.pointerType !== "mouse") return;
      clearTimeout(hoverTimer);
      hoverTimer = setTimeout(
        () => router.prefetch(cityPath(city)),
        HOVER_PREFETCH_MS,
      );
    };
    const onPointerOut = () => clearTimeout(hoverTimer);
    const onPointerDown = (e: PointerEvent) => {
      // A mouse click's prefetch is already done or under way from the hover.
      if (e.pointerType === "mouse") return;
      const city = cityAt(e.target);
      if (city) router.prefetch(cityPath(city));
    };
    container.addEventListener("pointerover", onPointerOver);
    container.addEventListener("pointerout", onPointerOut);
    container.addEventListener("pointerdown", onPointerDown);

    const map = mapContainerRef.current;
    const onZoom = () => {
      for (const marker of markers) {
        // Compute icon sizes
        const zoomLevel = map.getZoom();
        const minMarkerSize = getMinMarkerSize(zoomLevel);
        const iconSize =
          minMarkerSize +
          (Math.log((marker.hackers - min) * 0.1 + 1) /
            Math.log(2) /
            Math.log(max - min + 1)) *
            (maxMarkerSize - minMarkerSize);
        const MarkerIcon = icon({
          iconUrl: iconSrc.src,
          iconSize: [iconSize, iconSize],
        });
        marker.setIcon(MarkerIcon);
      }
    };
    map.on("zoom", onZoom);
    return () => {
      map.off("zoom", onZoom);
      clearTimeout(hoverTimer);
      container.removeEventListener("pointerover", onPointerOver);
      container.removeEventListener("pointerout", onPointerOut);
      container.removeEventListener("pointerdown", onPointerDown);
      for (const marker of markers) {
        map.removeLayer(marker);
      }
      markersRef.current = [];
    };
  }, [cities, router]);

  // The sign-up form's pick (components/PickedPlace.tsx): fly there, and
  // point at the page's marker, or drop a grey pin where no page is yet.
  // After the markers' effect, so a new city list is re-pointed at.
  useEffect(() => {
    const map = mapContainerRef.current;
    if (!map || !picked) return;
    const existing = markersRef.current.find((m) => m.city.id === picked.id);
    if (existing) {
      const { lat, lng } = existing.getLatLng();
      centerOnPlace([lat, lng]);
      existing.openTooltip();
      return () => {
        existing.closeTooltip();
      };
    }
    const { lat, lon } = picked;
    if (lat === undefined || lon === undefined) return;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
    centerOnPlace([lat, lon]);
    const pin = marker([lat, lon], {
      icon: icon({
        iconUrl: iconSrc.src,
        iconSize: [NEW_PLACE_PIN_SIZE, NEW_PLACE_PIN_SIZE],
        className: "new-place-pin", // app/globals.css
      }),
      // Not a page yet: nothing to open, and above the other markers.
      interactive: false,
      keyboard: false,
      zIndexOffset: 1000,
    })
      .bindTooltip(`${picked.name || "This place"}: new on meet.hn`, {
        permanent: true,
        direction: "top",
        offset: [0, -NEW_PLACE_PIN_SIZE / 2],
      })
      .addTo(map);
    return () => {
      pin.remove();
    };
  }, [picked, cities]);

  return <div ref={mapRef} className={className} />;
}

// Center the map on a city, close enough that it stands apart from its
// neighbours (placeZoom), or on a spot (?at=) at CITY_ZOOM. Never zooms out (the old tiles would be dropped
// before the new ones load: the whole map went grey for ~400 ms), and always
// animates (Leaflet otherwise resets the view, also grey, when the city is
// more than a screen away or more than zoomAnimationThreshold levels deep).
function centerOn(
  map: LeafletMapClass,
  coords: [number, number],
  places?: { lat: number; lon: number }[],
) {
  const zoom = places
    ? placeZoom({ lat: coords[0], lon: coords[1] }, places)
    : CITY_ZOOM;
  map.setView(coords, Math.max(map.getZoom(), zoom), { animate: true });
}

// OSM-keyed pages (R71525) store lat/lon as fields; legacy ids are "lat,lon".
function getCityCoords(city: MapCity): [number, number] | undefined {
  const g = cityGeo(city);
  if (!g || !Number.isFinite(g.lat) || !Number.isFinite(g.lon)) return;
  return [g.lat, g.lon];
}

const getMinMarkerSize = (zoom: number) => {
  return Math.max(7.5, maxMarkerSize / Math.max((14 - zoom) / 2, 1.5));
};
