// POST /api/feedback {feedback, website, cf-turnstile-response}: the contact
// form (the live app/_actions/sendFeedback.tsx, as a Route Handler the static
// site calls), with the same checks and messages. The feedback goes to the
// feedback chat. Live asks Vercel BotID, whose challenge runs on the page's own
// origin (Vercel); the page is now a file on R2, so Cloudflare Turnstile takes
// its place: the token from the page's widget (components/Turnstile.tsx) is
// checked with Cloudflare (siteverify), for this site and this form, or the
// feedback is refused. Also: the honeypot, the body cap, the Cloudflare
// per-IP rate limit and the edge header (only through Cloudflare).

import { HONEYPOT_FIELD } from "@/app/_lib/feedback";
import { escapeCharsForTelegramAPI, sendMessage } from "@/app/_lib/telegram";
import { readJson, reply } from "@/app/_hybrid/http";

export const dynamic = "force-dynamic";

// Telegram rejects messages over 4096 characters; escaping adds some.
const MAX_FEEDBACK_LENGTH = 3000;
const THANKS = "Thanks a lot for sharing 🙏";
// The body as JSON: each character at most 6 ("\u0001"), plus the token
// (at most 2048), the honeypot and the keys.
const MAX_BODY = MAX_FEEDBACK_LENGTH * 6 + 4096;
const NOT_VERIFIED = "Couldn't check that you're not a bot. Wait a few seconds and try again, or email feedback@meet.hn.";

// Turnstile's answer for this token: true only if Cloudflare says it is valid,
// unused, made on this site (SITE_HOST) by the feedback widget. Throws if
// Cloudflare can't be asked (the caller refuses then too).
async function humanByTurnstile(token: unknown, ip: string | null): Promise<boolean> {
  if (typeof token !== "string" || token === "" || token.length > 2048) return false;
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret) throw new Error("TURNSTILE_SECRET_KEY is not set");
  const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    body: new URLSearchParams({ secret, response: token, ...(ip ? { remoteip: ip } : {}) }),
    signal: AbortSignal.timeout(5000),
  });
  const v = (await r.json()) as { success?: boolean; hostname?: string; action?: string; "error-codes"?: string[] };
  const ok = v.success === true && v.hostname === process.env.SITE_HOST && v.action === "feedback";
  if (!ok) console.log("Feedback refused: Turnstile", { success: v.success, codes: v["error-codes"], hostname: v.hostname, action: v.action });
  return ok;
}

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
  // Cloudflare sets cf-connecting-ip, and the API is only reached through it (the edge header).
  try {
    if (!(await humanByTurnstile(body["cf-turnstile-response"], req.headers.get("cf-connecting-ip"))))
      return reply({ success: false, message: NOT_VERIFIED }, 403);
  } catch (error) {
    console.error("Feedback: Turnstile check failed", error);
    return reply({ success: false, message: "Something went wrong on my side. Please try again or email feedback@meet.hn." });
  }
  try {
    await sendMessage(process.env.TELEGRAM_FEEDBACK_CHAT_ID!, escapeCharsForTelegramAPI(feedback));
  } catch (error) {
    console.error("Feedback: Telegram send failed", error);
    return reply({ success: false, message: "Something went wrong on my side. Please try again or email feedback@meet.hn." });
  }
  return reply({ success: true, message: THANKS });
}
