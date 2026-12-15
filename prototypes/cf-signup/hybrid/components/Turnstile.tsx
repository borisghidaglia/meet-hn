"use client";

// Cloudflare Turnstile on the feedback form (in place of live's Vercel BotID,
// whose challenge needs the page on Vercel): managed mode, shown only when
// Cloudflare wants an interaction ("interaction-only"), so most people see
// nothing. Its token lands in the form as `cf-turnstile-response`; the API
// checks it (app/api/feedback/route.ts). A token works once: the form resets
// the widget after each send (app/_hybrid/client.ts), which fetches a new one.
import { useEffect, useRef } from "react";

const SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? "";
// Loaded from Cloudflare as is (its docs: never proxied or cached elsewhere).
const SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

type TurnstileApi = {
  render: (el: HTMLElement, opts: Record<string, unknown>) => string | undefined;
  reset: (id?: string) => void;
  remove: (id: string) => void;
};
declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let loading: Promise<void> | undefined;
const load = () =>
  (loading ??= new Promise<void>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = SCRIPT;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      loading = undefined; // blocked or offline: the next mount tries again
      reject(new Error("Turnstile didn't load"));
    };
    document.head.appendChild(s);
  }));

export function Turnstile() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let id: string | undefined;
    let gone = false;
    load()
      .then(() => {
        if (gone || !ref.current || !window.turnstile) return;
        id = window.turnstile.render(ref.current, {
          sitekey: SITE_KEY,
          action: "feedback",
          appearance: "interaction-only",
          theme: "light", // the site stays light in dark mode; "auto" would draw a dark box on it
        });
      })
      .catch(() => {}); // no token: the API refuses, and the form says to email instead
    return () => {
      gone = true;
      if (id) window.turnstile?.remove(id);
    };
  }, []);
  return <div ref={ref} />;
}
