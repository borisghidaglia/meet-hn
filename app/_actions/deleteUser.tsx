"use server";

import { decode } from "he";
import { updateTag } from "next/cache";

import { getHnUser } from "@/app/_actions/common/hn";
import { citiesChanged } from "@/app/_db/City";
import { removeSignUp } from "@/app/_db/Membership";
import { notifyUserDeletion } from "@/app/_lib/telegram";

export const deleteUser = async (
  prevState: unknown,
  formData: FormData,
): Promise<{
  success: boolean;
  message: React.JSX.Element | string;
  wait?: boolean;
}> => {
  const { username: typed } = Object.fromEntries(formData);

  if (typeof typed !== "string" || typed === "")
    return {
      success: false,
      message:
        "Can't remove your account if you don't give me your username 😢",
    };

  // With an HN profile, only that profile's row (its about is checked below).
  // Without one, the exact name typed: the only way to remove a row whose
  // name no HN profile has.
  const hnUser = await getHnUser(typed);
  const username = hnUser?.id ?? typed;
  const about = hnUser?.about;

  if (!about) {
    const deleteUserAndUpdateCityPromise = deleteUserAndUpdateCity(username);
    // Ideally we would want something not blocking like waitUntil
    // https://vercel.com/changelog/waituntil-is-now-available-for-vercel-functions
    try {
      await notifyUserDeletion(username);
    } catch {}

    return await deleteUserAndUpdateCityPromise;
  }

  const decodedAbout = decode(about);

  const fullMeetHnData = decodedAbout.match(
    /meet\.hn\/city\/(\S+)<p>([\s\S]*?)---/,
  );
  const cityOnlyMeetHnData = decodedAbout.match(
    /meet\.hn\/city\/([^\n]+)\s*\n?/,
  );

  if (fullMeetHnData !== null || cityOnlyMeetHnData !== null)
    return {
      success: false,
      message: (
        <p>
          Some meet.hn data still exists in the user HN description.{" "}
          <b>Waiting a minute to let HN API update.</b>
        </p>
      ),
      wait: true,
    };

  const deletionPromise = deleteUserAndUpdateCity(username);

  // Ideally we would want something not blocking like waitUntil
  // https://vercel.com/changelog/waituntil-is-now-available-for-vercel-functions
  try {
    await notifyUserDeletion(username);
  } catch {}

  return await deletionPromise;
};

const deleteUserAndUpdateCity = async (username: string) => {
  // The user row and its page's count go together, all or nothing, and the
  // count never below 0 (app/_db/Membership.ts).
  const user = await removeSignUp(username);
  if (!user)
    return {
      success: false,
      message: (
        <p>
          <b>{username}</b> isn&apos;t registered on meet.hn
        </p>
      ),
    };

  // Revalidates data
  citiesChanged(); // just for the hacker count...
  updateTag(encodeURIComponent(user.cityId));
  updateTag(`${encodeURIComponent(user.cityId)}-users`);
  updateTag(encodeURIComponent(user.username));

  return {
    success: true,
    message: (
      <p>
        <b>{username}</b> has been deleted successfully ✅
      </p>
    ),
  };
};
