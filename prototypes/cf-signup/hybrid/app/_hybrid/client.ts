// The form's four server actions (app/_actions/addUser.tsx, getUser.ts,
// getCity.ts, resolvePick.ts), as calls to the sign-up API: the pages are
// static files on Cloudflare, so there is no server to post an action to.
// Same signatures and results; a sign-up lands with a full page load (the
// landing page is a file on R2, written by the sign-up itself).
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

export const addUser = async (formCity: FormCity | undefined, _prev: unknown, formData: FormData): Promise<FormState> => {
  let r: { success: boolean; message?: string; landing?: string };
  try {
    r = await call("/api/sign-up", { username: formData.get("username"), formCity });
  } catch (e) {
    if (e instanceof CallError && e.status === 429) return { success: false, message: "Too many tries from this connection: wait a minute, then try again." };
    return { success: false, message: "meet.hn couldn't be reached. Check your connection, then try again." };
  }
  if (r.success && r.landing) {
    window.location.assign(r.landing);
    return new Promise(() => {}); // the form stays pending until the page loads, as live's redirect
  }
  return { success: false, message: r.message ?? "Something went wrong: please try again." };
};

// The form's prefill lookups: a failed one just means no prefill.
export const getUser = async (username: string): Promise<DbUser | undefined> =>
  (await call<DbUser | null>("/api/lookup", { kind: "user", username }).catch(() => null)) ?? undefined;

export const getCity = async (cityId: string | undefined): Promise<City | undefined> =>
  cityId ? ((await call<City | null>("/api/lookup", { kind: "city", cityId }).catch(() => null)) ?? undefined) : undefined;

export const resolvePick = (pickId: string): Promise<FormCity | null> => call("/api/lookup", { kind: "pick", pickId });
