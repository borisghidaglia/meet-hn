// The forms' server actions (app/_actions/addUser.tsx, deleteUser.tsx,
// getUser.ts, getCity.ts, resolvePick.ts), as calls to the sign-up API: the
// pages are static files on Cloudflare, so there is no server to post an
// action to. Same signatures and results; a sign-up lands with a full page
// load (the landing page is a file on R2, written by the sign-up itself).
import type { City, DbUser, FormCity } from "@/app/_db/schema";

const API = process.env.NEXT_PUBLIC_SIGNUP_API ?? "";

// text/plain: a "simple" request, so the browser sends no CORS preflight.
async function call<T>(path: string, body: unknown): Promise<T> {
  const r = await fetch(`${API}${path}`, { method: "POST", headers: { "content-type": "text/plain" }, body: JSON.stringify(body) });
  if (!r.ok && r.status >= 500) throw new Error(`${path}: HTTP ${r.status}`);
  try {
    return (await r.json()) as T;
  } catch {
    throw new CallError(r.status); // not JSON: a firewall or rate-limit page
  }
}
class CallError extends Error {
  constructor(public status: number) {
    super(`HTTP ${status}`);
  }
}

type FormState = { success: boolean; message: string } | undefined;
// Cloudflare's rate limit (3 tries in 10 s per IP): its 429 is readable here
// because the zone's response-header rule adds CORS to every API answer (hybrid/cf-rules.sh).
const TOO_MANY = "Too many tries, please wait a few seconds and try again.";

export const addUser = async (formCity: FormCity | undefined, _prev: unknown, formData: FormData): Promise<FormState> => {
  let r: { success: boolean; message?: string; landing?: string };
  try {
    r = await call("/api/sign-up", { username: formData.get("username"), formCity });
  } catch (e) {
    if (e instanceof CallError && e.status === 429) return { success: false, message: TOO_MANY };
    return { success: false, message: "meet.hn couldn't be reached. Check your connection, then try again." };
  }
  if (r.success && r.landing) {
    window.location.assign(r.landing);
    return new Promise(() => {}); // the form stays pending until the page loads, as live's redirect
  }
  return { success: false, message: r.message ?? "Something went wrong: please try again." };
};

// Delete: as live, `wait` disables the button a minute (the HN API lags an edit).
export const deleteUser = async (_prev: unknown, formData: FormData): Promise<{ success: boolean; message: string; wait?: boolean }> => {
  try {
    return await call("/api/delete", { username: formData.get("username") });
  } catch (e) {
    if (e instanceof CallError && e.status === 429) return { success: false, message: TOO_MANY };
    return { success: false, message: "meet.hn couldn't be reached. Check your connection, then try again." };
  }
};

// The form's prefill lookups: a failed one just means no prefill.
export const getUser = async (username: string): Promise<DbUser | undefined> =>
  (await call<DbUser | null>("/api/lookup", { kind: "user", username }).catch(() => null)) ?? undefined;

export const getCity = async (cityId: string | undefined): Promise<City | undefined> =>
  cityId ? ((await call<City | null>("/api/lookup", { kind: "city", cityId }).catch(() => null)) ?? undefined) : undefined;

export const resolvePick = (pickId: string): Promise<FormCity | null> => call("/api/lookup", { kind: "pick", pickId });

// The contact form (live app/_actions/sendFeedback.tsx): its fields as JSON,
// with the Turnstile token (components/Turnstile.tsx), which works once.
export const NOT_VERIFIED = "Couldn't check that you're not a bot. Wait a few seconds and try again, or email feedback@meet.hn.";
export const sendFeedback = async (_prev: unknown, formData: FormData): Promise<FormState> => {
  if (!formData.get("cf-turnstile-response")) return { success: false, message: NOT_VERIFIED }; // not ready yet, or blocked
  try {
    return await call("/api/feedback", Object.fromEntries([...formData.entries()].filter(([, v]) => typeof v === "string")));
  } catch (e) {
    if (e instanceof CallError && e.status === 429) return { success: false, message: TOO_MANY };
    return { success: false, message: "meet.hn couldn't be reached. Please try again or email feedback@meet.hn." };
  } finally {
    window.turnstile?.reset(); // a fresh token for the next send
  }
};
