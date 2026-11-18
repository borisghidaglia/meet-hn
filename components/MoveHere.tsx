"use client";

import Link from "next/link";
import {
  ReactNode,
  useActionState,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { addUser } from "@/app/_actions/addUser";
import { getCity } from "@/app/_actions/getCity";
import { City, DbUser, FormCity } from "@/app/_db/schema";
import { cityPath } from "@/app/_lib/cityPath";
import { aboutText } from "@/components/aboutText";
import { SubmitButton } from "@/components/SubmitButton";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

// "Live here? Join" for a user listed on another page (decision 3, docs/adr/
// 0002): the move happens right here, in a popover on desktop and a bottom
// sheet on phones. It shows their text with this place's link (their socials
// and interests kept, the form's exact format), one copy button, a link to
// their HN profile, and "Confirm", which checks the profile like the form.
//
// Open while the URL has ?move=1, so it is still open after a trip to HN: the
// tab kept, or reloaded (phones do), or another tap on the page. Only its
// close button (or Escape) closes it. No retry: on a mismatch it shows the
// form's message, and the user presses "Confirm" again.

export const MOVE_PARAM = "move";
const PHONE = "(max-width: 767px)"; // the layout's md breakpoint
export const PILL =
  "shrink-0 whitespace-nowrap rounded-full border border-[#e15b02] px-3 py-1 text-sm font-medium text-[#e15b02] hover:bg-[#e15b02]/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#e15b02]";

// The URL without a reload or a server round trip (Next keeps
// useSearchParams in step with the History API).
function setMoveParam(open: boolean) {
  const url = new URL(window.location.href);
  if (open) url.searchParams.set(MOVE_PARAM, "1");
  else url.searchParams.delete(MOVE_PARAM);
  window.history.replaceState(null, "", url);
}

const subscribePhone = (onChange: () => void) => {
  const mq = window.matchMedia(PHONE);
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
};

export function MoveHere({ place, user, open }: { place: FormCity; user: DbUser; open: boolean }) {
  // null while prerendering and hydrating.
  const isPhone = useSyncExternalStore(subscribePhone, () => window.matchMedia(PHONE).matches, () => null);
  const pill = (
    <button type="button" className={PILL} aria-haspopup="dialog" aria-expanded={open} onClick={() => setMoveParam(!open)}>
      Live here? Join
    </button>
  );
  if (isPhone === null) return pill;
  const panel = <MovePanel place={place} user={user} onClose={() => setMoveParam(false)} />;

  if (isPhone)
    return (
      <>
        {pill}
        {open && <BottomSheet onClose={() => setMoveParam(false)}>{panel}</BottomSheet>}
      </>
    );
  return (
    <Popover open={open} onOpenChange={setMoveParam}>
      <PopoverTrigger asChild>{pill}</PopoverTrigger>
      <PopoverContent
        align="end"
        collisionPadding={16}
        aria-label="Move here"
        className="z-[1100] w-[min(26rem,calc(100vw-2rem))] border-[#e15b02] bg-[#f6f6ef] p-4"
        // Clicks and focus elsewhere (the map, another window) keep it open.
        onInteractOutside={(e) => e.preventDefault()}
      >
        {panel}
      </PopoverContent>
    </Popover>
  );
}

function BottomSheet({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div
      ref={ref}
      tabIndex={-1}
      role="dialog"
      aria-label="Move here"
      data-testid="move-sheet"
      className="fixed inset-x-0 bottom-0 z-[1100] max-h-[85dvh] overflow-y-auto rounded-t-xl border-t border-[#e15b02] bg-[#f6f6ef] p-4 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-[0_-8px_24px_rgba(0,0,0,0.15)] outline-none"
    >
      <div className="mx-auto mb-3 h-1.5 w-12 rounded-full bg-[#aaaaa4e3]" />
      {children}
    </div>
  );
}

function MovePanel({ place, user, onClose }: { place: FormCity; user: DbUser; onClose: () => void }) {
  const titleId = useId();
  const [from, setFrom] = useState<City>();
  const [mine, setMine] = useState<{ text: string; oldLink?: string }>();
  useEffect(() => {
    let current = true;
    if (user.cityId) getCity(user.cityId).then((c) => current && setFrom(c)).catch(() => {});
    // Loaded on demand: it decodes the HN about with `he`, which is heavy.
    import("@/app/_db/User.client").then(({ getClientUser }) => {
      if (!current) return;
      const c = getClientUser(user);
      setMine({
        text: aboutText(place, (c.socials ?? []).map((s) => [s.name, s.value]), c.tags ?? []),
        oldLink: c.about.match(/meet\.hn\/city\/[^<\s]+/)?.[0],
      });
    });
    return () => {
      current = false;
    };
  }, [place, user]);

  const [state, formAction] = useActionState(addUser.bind(null, place), undefined);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);

  const oldLink = mine?.oldLink ?? (from ? `meet.hn${decodeURI(cityPath(from))}` : undefined);
  const name = (c: { name: string; country?: string }) => (c.country ? `${c.name}, ${c.country}` : c.name);

  return (
    <section aria-labelledby={titleId} data-testid="move-panel" className="flex flex-col gap-3 text-sm [overflow-wrap:anywhere]">
      <div className="flex items-start justify-between gap-2">
        <h2 id={titleId} className="text-base font-semibold">
          Move to {name(place)}
        </h2>
        <button type="button" onClick={onClose} aria-label="Close" className="-m-1 rounded p-1 text-lg leading-none hover:bg-black/5">
          ✕
        </button>
      </div>
      <p>
        You&apos;re listed in {from ? name(from) : "another place"}. You stay there until your HN profile links here and
        you press &ldquo;Confirm&rdquo;.
      </p>
      <ol className="list-decimal space-y-2 pl-5">
        <li>
          Copy your text:
          <pre data-testid="move-text" className="mt-1 max-h-48 overflow-y-auto whitespace-pre-wrap rounded-sm border border-[#aaaaa4e3] bg-[#e3e3dce3] px-2 py-1 font-sans">
            {mine?.text ?? "…"}
          </pre>
          <button
            type="button"
            disabled={!mine}
            onClick={async () => {
              await navigator.clipboard.writeText(mine!.text);
              setCopied(true);
            }}
            className="mt-1 rounded-md border border-[#e15b02] px-3 py-1 font-medium text-[#e15b02] hover:bg-[#e15b02]/10 disabled:opacity-50"
          >
            {copied ? "Copied ✓" : "Copy text"}
          </button>
        </li>
        <li>
          In your HN profile&apos;s &ldquo;about&rdquo;, paste it over your old meet.hn text
          {oldLink ? (
            <>
              , from <code>{oldLink}</code> down to its <code className="whitespace-nowrap">---</code> line if it has one
            </>
          ) : null}
          . Paste it as is: its line breaks matter.
          <Link
            href={`https://news.ycombinator.com/user?id=${encodeURIComponent(user.username)}`}
            target="_blank"
            rel="noopener"
            className="mt-1 block w-fit rounded-md border border-[#e15b02] px-3 py-1 font-medium text-[#e15b02] hover:bg-[#e15b02]/10"
          >
            Open my HN profile ↗
          </Link>
        </li>
        <li>Come back here and press &ldquo;Confirm&rdquo;.</li>
      </ol>
      <form action={formAction} className="flex justify-end">
        <input type="hidden" name="username" value={user.username} />
        <SubmitButton className="bg-[#ff6602] hover:bg-[#e15b02]">Confirm</SubmitButton>
      </form>
      {state && Object.keys(state).length > 0 && (
        <div role="alert" className="text-red-800">
          {state.message}
        </div>
      )}
    </section>
  );
}
