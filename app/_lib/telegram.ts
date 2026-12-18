import "server-only";

import { CityWithoutMetadata, UserWithoutMetadata } from "@/app/_db/schema";
import { getClientUser } from "@/app/_db/User.client";
import { cityPath } from "@/app/_lib/cityPath";

export async function sendMessage(chatId: string, message: string) {
  if (process.env.TELEGRAM_OFF === "1") return { ok: true, off: true };
  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  const url = `${process.env.TELEGRAM_API ?? `https://api.telegram.org/bot${botToken}`}/sendMessage`;

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      chat_id: chatId,
      text: message,
      parse_mode: "MarkdownV2",
    }),
  });

  if (!response.ok) {
    response.json().then(console.log);
    throw new Error("Failed to send Telegram message");
  }

  return await response.json();
}

export async function notifyUserAddition(
  user: UserWithoutMetadata,
  city: CityWithoutMetadata,
) {
  const chatId = process.env.TELEGRAM_CHAT_ID!;

  const userClient = getClientUser({ ...user, createdAt: 0, updatedAt: 0 });

  const message = [
    // A link's text is escaped like any text: Telegram refuses the whole
    // message over one bare "_", "-" or "." in a name or a place. In a link
    // target, only ")" and "\\" are escaped.
    `User: [${escapeCharsForTelegramAPI(user.username)}](https://news.ycombinator.com/user?id=${escapeLinkTarget(user.username)})`,
    `City: [${escapeCharsForTelegramAPI(`${city.name}, ${city.country}`)}](https://meet.hn${escapeLinkTarget(cityPath(city))})`,
    userClient.socials ? "Socials:" : undefined,
    ...Object.values(userClient.socials ?? {})
      .map((s) => (s.url !== undefined ? `- ${s.url}` : `- ${s.value}`))
      .map(escapeCharsForTelegramAPI),
    userClient.tags ? "Interests:" : undefined,
    userClient.tags?.length && userClient.tags?.length > 0
      ? userClient.tags.map(escapeCharsForTelegramAPI).join(", ")
      : undefined,
  ]
    .filter((line): line is string => line !== undefined)
    .join("\n");

  return await sendMessage(chatId, message);
}

export async function notifyUserDeletion(username: string) {
  const chatId = process.env.TELEGRAM_CHAT_ID!;

  return await sendMessage(
    chatId,
    escapeCharsForTelegramAPI(
      `User: ${username} deleted their account.\nhttps://news.ycombinator.com/user?id=${username}`,
    ),
  );
}

// https://core.telegram.org/bots/api#markdownv2-style ("\" too: a bare one
// would escape the character after it).
export const escapeCharsForTelegramAPI = (input: string) => {
  const specialChars = /[_*\[\]()~`>#+=\-|{}\.!\\]/g;
  return input.replace(specialChars, "\\$&");
};
const escapeLinkTarget = (url: string) => url.replace(/[)\\]/g, "\\$&");

// A new page that looks like an existing one but couldn't be proven the same:
// created as its own page, logged as SUSPECTED_DUPLICATE for review.
export async function notifySuspects(
  city: CityWithoutMetadata,
  suspects: { pageId: string; reason: string }[],
) {
  const esc = (t: string) => t.replace(/[_*\[\]()~`>#+\-=|{}.!\\]/g, "\\$&");
  const message = [
    `Suspected duplicate, not merged: ${esc(city.fullName)} \\(${esc(city.id)}\\)`,
    ...suspects.map((s) => `\\- ${esc(s.pageId)}: ${esc(s.reason)}`),
  ].join("\n");
  await sendMessage(process.env.TELEGRAM_CHAT_ID!, message);
}
