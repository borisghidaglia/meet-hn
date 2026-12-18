"use client";

import Link from "next/link";
import {
  ComponentType,
  ReactNode,
  useActionState,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";

import { addUser, getCity } from "@/app/_hybrid/client";
import { City, DbUser, FormCity } from "@/app/_db/schema";
import { aboutText } from "@/components/aboutText";
import { SubmitButton } from "@/components/SubmitButton";
import { SlowNote } from "@/components/SlowNote";
import {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/base-popover";
import {
  Drawer,
  DrawerContent,
  DrawerTitle,
  DrawerTrigger,
} from "@/components/ui/base-drawer";

// "Live here? Join" for a user listed on another page (decision 3, docs/adr/
// 0002): the move happens right here, in a popover on desktop and a bottom
// sheet on phones (shadcn's, on Base UI). It shows their text with this
// place's link (their socials and interests kept, the form's exact format),
// one copy button, a link to their HN profile, and "Confirm", which checks the
// profile like the form.
//
// Open while the URL has ?move=1, so it is still open after a trip to HN: the
// tab kept, or reloaded (phones do). On desktop a click elsewhere keeps it
// open; its close button or Escape closes it. On phones the sheet has no close
// button: swipe it down or tap outside it. No retry: on a mismatch it shows
// the form's message, and the user presses "Confirm" again.

export const MOVE_PARAM = "move";
const PHONE = "(max-width: 767px)"; // the layout's md breakpoint
export const PILL =
  "shrink-0 whitespace-nowrap rounded-full border border-[#e15b02] px-3 py-1 text-sm font-medium text-[#e15b02] hover:bg-[#e15b02]/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#e15b02]";
// The outline of the form's "Add socials" and "Add interests" dropdowns.
const OUTLINE = "border border-[#aaaaa4e3]";
const SECONDARY = `${OUTLINE} inline-flex w-fit items-center rounded-md bg-transparent px-3 py-1 font-medium hover:bg-black/5 disabled:opacity-50`;

// The URL without a reload or a server round trip (Next keeps
// useSearchParams in step with the History API).
function setMoveParam(open: boolean) {
  const url = new URL(window.location.href);
  if (open) url.searchParams.set(MOVE_PARAM, "1");
  else url.searchParams.delete(MOVE_PARAM);
  window.history.replaceState(null, "", url);
}

// Desktop: clicks and focus elsewhere (the map, the HN tab) keep it open.
function onPopoverOpenChange(
  open: boolean,
  details: { reason: string; cancel: () => void },
) {
  if (
    !open &&
    (details.reason === "outside-press" || details.reason === "focus-out")
  )
    return details.cancel();
  setMoveParam(open);
}

const subscribePhone = (onChange: () => void) => {
  const mq = window.matchMedia(PHONE);
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
};

export function MoveHere({
  place,
  user,
  open,
}: {
  place: FormCity;
  user: DbUser;
  open: boolean;
}) {
  // null while prerendering and hydrating.
  const isPhone = useSyncExternalStore(
    subscribePhone,
    () => window.matchMedia(PHONE).matches,
    () => null,
  );
  const label = "Live here? Join";
  if (isPhone === null)
    return (
      <button type="button" className={PILL}>
        {label}
      </button>
    );

  if (isPhone)
    return (
      <Drawer open={open} onOpenChange={(next) => setMoveParam(next)}>
        <DrawerTrigger className={PILL}>{label}</DrawerTrigger>
        <DrawerContent
          data-testid="move-sheet"
          layerClassName="z-[1100]"
          handleClassName="bg-[#aaaaa4e3]"
          className="max-h-[85dvh] border-[#aaaaa4e3] bg-[#f6f6ef] px-4 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-[0_-8px_24px_rgba(0,0,0,0.12)]"
        >
          <div className="pt-5">
            <MovePanel place={place} user={user} Title={DrawerTitle} />
          </div>
        </DrawerContent>
      </Drawer>
    );

  return (
    <Popover open={open} onOpenChange={onPopoverOpenChange}>
      <PopoverTrigger className={PILL}>{label}</PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={8}
        collisionPadding={16}
        positionerClassName="z-[1100]"
        className={`w-[min(26rem,calc(100vw-2rem))] ${OUTLINE} bg-[#f6f6ef] p-4`}
      >
        <MovePanel
          place={place}
          user={user}
          Title={PopoverTitle}
          Close={PopoverClose}
        />
      </PopoverContent>
    </Popover>
  );
}

type Slot = ComponentType<{
  className?: string;
  children?: ReactNode;
  "aria-label"?: string;
}>;

// A number, then the step's first line beside it, centred on the same row
// (with its button, if any); anything else goes below, under the text.
function Step({
  n,
  title,
  action,
  children,
}: {
  n: number;
  title: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <li className="grid grid-cols-[1.25rem,minmax(0,1fr)] items-center gap-x-2.5 gap-y-2">
      <span
        aria-hidden
        className={`${OUTLINE} flex h-5 w-5 items-center justify-center rounded-full text-xs font-medium tabular-nums text-muted-foreground`}
      >
        {n}
      </span>
      <div className="flex min-h-5 items-center justify-between gap-2">
        <span>{title}</span>
        {action}
      </div>
      {children && <div className="col-start-2">{children}</div>}
    </li>
  );
}

function MovePanel({
  place,
  user,
  Title,
  Close,
}: {
  place: FormCity;
  user: DbUser;
  Title: Slot;
  // Desktop only: the phone sheet closes with a swipe or a tap outside.
  Close?: Slot;
}) {
  const [from, setFrom] = useState<City>();
  const [text, setText] = useState<string>();
  const [textFailed, setTextFailed] = useState(false);
  useEffect(() => {
    let current = true;
    if (user.cityId)
      getCity(user.cityId)
        .then((c) => current && setFrom(c))
        .catch(() => {});
    // Loaded on demand: it decodes the HN about with `he`, which is heavy.
    import("@/app/_db/User.client")
      .then(({ getClientUser }) => {
        if (!current) return;
        const c = getClientUser(user);
        setText(
          aboutText(
            place,
            (c.socials ?? []).map((s) => [s.name, s.value]),
            c.tags ?? [],
          ),
        );
      })
      .catch(() => current && setTextFailed(true));
    return () => {
      current = false;
    };
  }, [place, user]);

  const [state, formAction] = useActionState(
    addUser.bind(null, place),
    undefined,
  );
  // "failed": the browser refused the clipboard (a permission, or a page not
  // on https); the text stays shown, to select and copy by hand.
  const [copied, setCopied] = useState<boolean | "failed">(false);
  useEffect(() => {
    if (copied !== true) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);

  const name = (c: { name: string; country?: string }) =>
    c.country ? `${c.name}, ${c.country}` : c.name;

  return (
    <section
      data-testid="move-panel"
      className="flex flex-col gap-4 text-sm [overflow-wrap:anywhere]"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <Title className="text-base font-semibold leading-tight">
            Move to {name(place)}
          </Title>
          <p className="text-muted-foreground">
            You&apos;re listed in {from ? name(from) : "another place"}. You
            stay there until your HN profile links here and you press
            &ldquo;Confirm&rdquo;.
          </p>
        </div>
        {Close && (
          <Close
            aria-label="Close"
            className="-mr-1 -mt-1 shrink-0 rounded p-1 text-base leading-none hover:bg-black/5"
          >
            ✕
          </Close>
        )}
      </div>

      <ol className="flex flex-col gap-3">
        <Step
          n={1}
          title="Copy your text"
          action={
            <button
              type="button"
              disabled={!text}
              onClick={() =>
                navigator.clipboard
                  .writeText(text!)
                  .then(() => setCopied(true), () => setCopied("failed"))
              }
              className={`${SECONDARY} shrink-0`}
            >
              {copied === true ? "Copied ✓" : "Copy text"}
            </button>
          }
        >
          <pre
            data-testid="move-text"
            className={`${OUTLINE} max-h-24 overflow-y-auto whitespace-pre-wrap rounded-sm bg-[#e3e3dce3] px-2 py-1.5 font-sans`}
          >
            {text ?? (textFailed ? "Your text didn't load. Reload the page to try again." : "…")}
          </pre>
          {copied === "failed" && (
            <p role="status" className="mt-1 text-muted-foreground">
              Couldn&apos;t copy here: select the text above and copy it.
            </p>
          )}
        </Step>
        <Step n={2} title="Paste it over your old meet.hn text">
          <Link
            href={`https://news.ycombinator.com/user?id=${encodeURIComponent(user.username)}`}
            target="_blank"
            rel="noopener"
            className={`${SECONDARY} whitespace-nowrap`}
          >
            Open my HN profile ↗
          </Link>
        </Step>
        <Step
          n={3}
          title={<>Come back here and press &ldquo;Confirm&rdquo;</>}
        />
      </ol>

      <form action={formAction} className="flex flex-col gap-2">
        <input type="hidden" name="username" value={user.username} />
        <SlowNote />
        {state && Object.keys(state).length > 0 && (
          <div role="alert" className="text-red-800">
            {state.message}
          </div>
        )}
        <SubmitButton className="self-end bg-[#ff6602] hover:bg-[#e15b02]">
          Confirm
        </SubmitButton>
      </form>
    </section>
  );
}
