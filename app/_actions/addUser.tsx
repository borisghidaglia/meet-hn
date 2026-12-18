"use server";

import { decode } from "he";
import { updateTag } from "next/cache";
import { redirect } from "next/navigation";

import { getHnUser } from "@/app/_actions/common/hn";
import { citiesChanged, getCity, saveCity } from "@/app/_db/City";
import { saveSignUp } from "@/app/_db/Membership";
import { logSuspect, writeRedirect } from "@/app/_db/Place";
import { CityWithoutMetadata, FormCity, UserWithoutMetadata } from "@/app/_db/schema";
import { planSignUp, SignUpPlan } from "@/app/_db/signUpPlan";
import { cityPath } from "@/app/_lib/cityPath";
import { landingPath } from "@/app/_lib/landing";
import {
  noHnProfileMessage,
  noMeetHnLinkMessage,
  profileMismatchMessage,
} from "@/app/_lib/profileLink";
import { landsOn } from "@/app/_lib/resolvePlace";
import { notifySuspects, notifyUserAddition } from "@/app/_lib/telegram";
import { ExternalLink } from "@/components/ui/ExternalLink";

export const addUser = async (
  formCity: FormCity | undefined,
  prevState: unknown,
  formData: FormData,
) => {
  const { username } = Object.fromEntries(formData);

  if (typeof username !== "string" || username === "")
    return {
      success: false,
      message: "Username field is missing.",
    };
  if (!formCity) return { success: false, message: "City not found." };

  // No cooldown: the message says what is missing, and that HN can lag.
  const hnUser = await getHnUser(username);
  if (!hnUser) return { success: false, message: noHnProfileMessage(username) };
  const about = hnUser.about;
  if (!about?.trim())
    return { success: false, message: noMeetHnLinkMessage(username, "empty") };

  const decodedAbout = decode(about);

  const fullMeetHnData = decodedAbout.match(
    /meet\.hn\/city\/(\S+)<p>([\s\S]*?)---/,
  );
  const cityOnlyMeetHnData = decodedAbout.match(
    /meet\.hn\/city\/([^\n]+)\s*\n?/,
  );

  if (!fullMeetHnData && !cityOnlyMeetHnData)
    return { success: false, message: noMeetHnLinkMessage(username, "no link") };

  const userCityParams = decodedAbout.match(/meet\.hn\/city\/([^<\s]+)/);
  if (!userCityParams || userCityParams.length < 2)
    return {
      success: false,
      message:
        "City info couldn't be parsed from the meet.hn link found in the user HN about section.",
    };
  const userCityParts = userCityParams[1]?.split("/");
  if (userCityParts === undefined)
    return {
      success: false,
      message:
        "City info couldn't be parsed from the meet.hn link found in the user HN about section.",
    };
  // Can there be a "/" in a city name?
  // Throwing this just in case
  if (userCityParts.length > 2)
    return {
      success: false,
      message: (
        <p>
          More than one &apos;/&apos; was found in the meet.hn link from the
          user HN about section. Please send your city and username through
          the{" "}
          <a href="/feedback" className="font-medium underline">
            feedback form
          </a>
          , by email at <span className="font-medium">hi@meet.hn</span>, or to{" "}
          <ExternalLink
            href="https://x.com/borisfyi"
            target="_blank"
            className="font-medium"
          >
            @borisfyi
          </ExternalLink>{" "}
          on Twitter.
        </p>
      ),
    };

  // Resolve the pick again, server-side and authoritatively: never trust the
  // page id the browser sent (see app/_lib/resolvePlace.ts).
  const plan = await planSignUp(formCity.pickId ?? formCity.id);
  if (!plan)
    return {
      success: false,
      message: "This place couldn't be verified on OpenStreetMap. Please search for it again.",
    };
  const city = plan.city;

  // The pasted link may be the page id, the picked OSM id, or any old id that
  // redirects to the page (profiles pasted before a merge or a re-key).
  const userCityId = userCityParts[0];
  const accepted = new Set([plan.pageId, plan.pickId, plan.matchedPageId].filter(Boolean));
  if (userCityId === undefined || !accepted.has(landsOn(userCityId, plan.dir)))
    return {
      success: false,
      message: profileMismatchMessage(userCityId ?? "no place", { id: plan.pageId, name: city.name }, plan.dir),
    };

  const user: UserWithoutMetadata = {
    username: hnUser.id, // the profile that was read, not what was typed (common/hn.ts)
    cityId: plan.pageId,
    about,
  };

  // Saves data to db
  await applyPlan(plan, user.username);
  await saveUserAndCity(user, city);
  // Ideally we would want something not blocking like waitUntil
  // https://vercel.com/changelog/waituntil-is-now-available-for-vercel-functions
  try {
    await notifyUserAddition(user, city);
  } catch {}

  // Fresh data (saveUserAndCity's updateTag), scrolled to their row.
  redirect(landingPath(cityPath(city), user.username));
};

// Writes that make the pick land on its page, before the user is saved.
async function applyPlan(plan: SignUpPlan, username: string) {
  if (plan.redirect) await writeRedirect(plan.redirect.from, plan.redirect.to, plan.redirect.reason, plan.dir.redirectMap);
  if (plan.create) {
    await saveCity(plan.city).catch((e) => {
      if (e?.name !== "ConditionalCheckFailedException") throw e; // created meanwhile
    });
    citiesChanged();
    if (plan.suspects.length > 0) {
      for (const s of plan.suspects) await logSuspect(plan.pickId, s.pageId, s.reason, username);
      try {
        await notifySuspects(plan.city, plan.suspects);
      } catch {}
    }
  }
}

// The user and both counts in one all-or-nothing write, from the user row as
// the table holds it now (never a cached read): see app/_db/Membership.ts.
async function saveUserAndCity(user: UserWithoutMetadata, city: CityWithoutMetadata) {
  const existingCity = await getCity(city.id);
  if (!existingCity) {
    await saveCity({ ...city, createdAt: Date.now() }).catch((e) => {
      // Already created by applyPlan (getCity may still serve a cached miss).
      if (e?.name !== "ConditionalCheckFailedException") throw e;
    });
  }

  const { kind, from } = await saveSignUp(user);
  updateTag(encodeURIComponent(user.username));
  updateTag(`${encodeURIComponent(city.id)}-users`);
  if (kind === "same") return;
  citiesChanged(); // the hacker counts
  updateTag(encodeURIComponent(city.id));
  if (from) {
    updateTag(encodeURIComponent(from));
    updateTag(`${encodeURIComponent(from)}-users`);
  }
}
