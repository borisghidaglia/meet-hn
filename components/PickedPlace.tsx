"use client";

import { createContext, use, useState } from "react";

// Where the sign-up form's pick lands, shown on the map (docs/adr/0002
// decision 2): the map flies there, and either points at the existing page's
// marker or, for a place with no page yet, drops a grey pin. The id is the
// page's once the server has resolved the pick (app/_actions/resolvePick.ts),
// the OSM object's before; lat/lon place the grey pin.
export type PickedPlace = {
  id: string;
  name: string;
  lat?: number;
  lon?: number;
};

const PickedContext = createContext<PickedPlace | null>(null);
const SetPickedContext = createContext<(place: PickedPlace | null) => void>(
  () => {},
);

// Around the page column (the form) and the map, in the root layout.
export function PickedPlaceProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const [picked, setPicked] = useState<PickedPlace | null>(null);
  return (
    <SetPickedContext value={setPicked}>
      <PickedContext value={picked}>{children}</PickedContext>
    </SetPickedContext>
  );
}

export const usePickedPlace = () => use(PickedContext);
export const useSetPickedPlace = () => use(SetPickedContext);
