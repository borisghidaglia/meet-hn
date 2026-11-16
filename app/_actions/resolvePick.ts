"use server";

import { FormCity } from "@/app/_db/schema";
import { planSignUp } from "@/app/_db/signUpPlan";
import { cityGeo } from "@/app/_lib/nearby";

// Dry run for the form: which page will this pick land on? Writes nothing.
// Its spot is for the map, which shows where the pick lands.
export async function resolvePick(pickId: string): Promise<FormCity | null> {
  const plan = await planSignUp(pickId);
  if (!plan) return null;
  const { name, fullName, country, countryCode, hackers } = plan.city;
  const geo = cityGeo(plan.city);
  return {
    id: plan.pageId, name, fullName, country, countryCode, hackers, pickId,
    ...(geo && Number.isFinite(geo.lat) && Number.isFinite(geo.lon) ? { lat: geo.lat, lon: geo.lon } : {}),
  };
}
