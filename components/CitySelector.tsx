"use client";
import { MagnifyingGlassIcon } from "@radix-ui/react-icons";
import { useEffect, useRef, useState } from "react";

import { debouncedFetchCities, loadKnownPlaces, PickerResult } from "@/app/_db/City.client";
import { FormCity } from "@/app/_db/schema";
import { pickerList } from "@/app/_lib/nominatim";
import { hackersLabel, KnownPlace, searchList } from "@/app/_lib/placeSearch";
import { cn } from "@/app/_lib/utils";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { ExternalLink } from "@/components/ui/ExternalLink";
import { Input } from "@/components/ui/input";

export function CitySelector({
  initialValue,
  onSelect,
}: {
  initialValue?: string;
  onSelect: (city: FormCity) => any;
}) {
  const [value, setValue] = useState(initialValue ?? "");
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [osm, setOsm] = useState<PickerResult[]>([]);
  const [known, setKnown] = useState<KnownPlace[]>([]);
  const latestQuery = useRef("");
  const inputRef = useRef<HTMLInputElement>(null);
  const commandRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (
        commandRef.current &&
        e.target instanceof Node &&
        !commandRef.current.contains(e.target)
      ) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (["Escape", "Tab"].includes(event.key)) setIsOpen(false);
    };

    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, []);

  // The places already on meet.hn, loaded once, when the search is first used.
  const loadKnown = () => {
    loadKnownPlaces().then(setKnown);
  };

  const handleChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const q = e.target.value;
    setValue(q);
    setQuery(q);
    latestQuery.current = q;
    setIsOpen(true);
    const cities = await debouncedFetchCities(q);
    if (latestQuery.current !== q) return; // a later search is on its way
    // Several OSM objects can share a label (Paris: commune, city, district).
    // One entry per label keeps the list readable; whichever object is picked,
    // the server resolves it to the existing page (app/_lib/resolvePlace.ts).
    setOsm(cities ? pickerList(cities) : []);
  };

  // Places on meet.hn first (with their count), then new ones. Everything
  // OSM returns stays pickable.
  const list = searchList(query, known, osm);
  const pick = (city: FormCity, label: string) => {
    onSelect(city);
    setIsOpen(false);
    setValue(label);
    inputRef.current?.blur();
  };

  return (
    <Command
      ref={commandRef}
      className="relative overflow-visible bg-transparent"
    >
      <div className="grid">
        <Input
          ref={inputRef}
          placeholder="Search location"
          className={cn(
            "border-[#99999a] pr-8 [grid-area:1/1] focus-visible:ring-0",
            isOpen ? "rounded-b-none border-b-0" : "",
          )}
          onFocus={() => {
            setIsOpen(true);
            loadKnown();
          }}
          value={value}
          onChange={handleChange}
        />
        <MagnifyingGlassIcon className="mr-2 h-4 w-4 shrink-0 self-center justify-self-end opacity-50 [grid-area:1/1]" />
      </div>
      <CommandList
        className={cn(
          "absolute top-full z-50 w-full rounded-b-md rounded-t-none border border-t-0 border-[#99999a] bg-[#f6f6ef]",
          isOpen ? "block" : "hidden",
        )}
      >
        <CommandEmpty>
          Built with{" "}
          <ExternalLink
            className="font-semibold"
            href="https://nominatim.openstreetmap.org/ui/search.html"
          >
            nominatim.openstreetmap.org
          </ExternalLink>
        </CommandEmpty>
        {list.known.length ? (
          <CommandGroup heading="On meet.hn">
            {list.known.map((place, idx) => (
              <CommandItem
                key={place.id}
                value={`known-${place.id}`}
                data-testid={`city-selector-res-${idx}`}
                onSelect={() =>
                  pick(
                    {
                      id: place.id,
                      pickId: place.id,
                      name: place.name,
                      fullName: place.fullName,
                      country: place.country ?? "",
                      countryCode: place.countryCode ?? "",
                      hackers: place.hackers,
                    },
                    place.fullName,
                  )
                }
              >
                <PlaceRow fullName={place.fullName} type={place.placeType}>
                  <span className="whitespace-nowrap font-semibold">
                    {hackersLabel(place.hackers)}
                  </span>
                </PlaceRow>
              </CommandItem>
            ))}
          </CommandGroup>
        ) : null}
        {list.fresh.length ? (
          <CommandGroup heading={list.known.length ? "New places, no one yet" : "New places"}>
            {list.fresh.map((city, idx) => (
              <CommandItem
                key={city.id}
                value={`new-${city.id}`}
                data-testid={`city-selector-res-${list.known.length + idx}`}
                onSelect={() => {
                  // We don't want to propagate addresstype further
                  const { addresstype, wikidata, ...bareCity } = city;
                  pick(bareCity, city.fullName);
                }}
              >
                <PlaceRow fullName={city.fullName} type={city.addresstype}>
                  <span className="rounded border border-[#99999a] px-1.5 text-xs uppercase tracking-wide opacity-70">
                    New
                  </span>
                </PlaceRow>
              </CommandItem>
            ))}
          </CommandGroup>
        ) : null}
      </CommandList>
    </Command>
  );
}

// One entry: OSM's label and its own word for the place (city, province, …),
// with the count or the "new" mark on the right.
function PlaceRow({
  fullName,
  type,
  children,
}: {
  fullName: string;
  type?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="grid w-full grid-cols-[1fr,auto] items-center gap-x-3">
      {/* min-w-0 + break-words: a label with one very long word wraps
          instead of pushing the count off the row. */}
      <div className="min-w-0 break-words">
        <p>{fullName}</p>
        {type ? <p className="text-xs opacity-50">{type}</p> : null}
      </div>
      {children}
    </div>
  );
}
