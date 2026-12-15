// POST /api/feedback {feedback, website}: the contact form (the live
// app/_actions/sendFeedback.tsx, as a Route Handler the static site calls),
// with the same checks and messages. The feedback goes to the feedback chat.
// Live also asks Vercel BotID; BotID's challenge runs on the page's own origin
// (Vercel), and the page is now a file on R2, so here the guards are: the
// honeypot, the 4 KB body cap (http.ts), the Cloudflare per-IP rate limit and
// the edge header (only through Cloudflare), as for sign-ups.

import { HONEYPOT_FIELD } from "@/app/_lib/feedback";
import { escapeCharsForTelegramAPI, sendMessage } from "@/app/_lib/telegram";
import { readJson, reply } from "@/app/_hybrid/http";

export const dynamic = "force-dynamic";

// Telegram rejects messages over 4096 characters; escaping adds some.
const MAX_FEEDBACK_LENGTH = 3000;
const THANKS = "Thanks a lot for sharing 🙏";
// The body as JSON: each character at most 6 ("\u0001"), plus the honeypot and keys.
const MAX_BODY = MAX_FEEDBACK_LENGTH * 6 + 1024;

export async function POST(req: Request) {
  const body = await readJson<Record<string, unknown>>(req, MAX_BODY);
  if (!body) return reply({ success: false, message: `That's a bit long, please keep it under ${MAX_FEEDBACK_LENGTH} characters (or email feedback@meet.hn).` }, 400);
  const honeypot = body[HONEYPOT_FIELD];
  // Pretend it worked so the bot has nothing to adapt to.
  if (typeof honeypot === "string" && honeypot !== "") {
    console.log("Feedback dropped: honeypot filled");
    return reply({ success: true, message: THANKS });
  }
  const feedback = body.feedback;
  if (typeof feedback !== "string" || feedback.trim() === "")
    return reply({ success: false, message: "Can't send an empty feedback. If your feedback is just no feedback, send a ❤️" });
  if (feedback.length > MAX_FEEDBACK_LENGTH)
    return reply({ success: false, message: `That's a bit long, please keep it under ${MAX_FEEDBACK_LENGTH} characters (or email feedback@meet.hn).` });
  try {
    await sendMessage(process.env.TELEGRAM_FEEDBACK_CHAT_ID!, escapeCharsForTelegramAPI(feedback));
  } catch (error) {
    console.error("Feedback: Telegram send failed", error);
    return reply({ success: false, message: "Something went wrong on my side. Please try again or email feedback@meet.hn." });
  }
  return reply({ success: true, message: THANKS });
}
