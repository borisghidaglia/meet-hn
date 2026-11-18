"use client";

// shadcn's Drawer built on Base UI (registry style base-nova), trimmed to a
// bottom sheet (no snap points, no nested drawers) and written in this
// project's Tailwind 3. Swipe it down, tap outside it, or press Escape to
// close it. The popup scrolls; a swipe that starts while it is scrolled down
// scrolls it instead of closing it.

import { Drawer as DrawerPrimitive } from "@base-ui/react/drawer";

import { cn } from "@/app/_lib/utils";

function Drawer({ ...props }: DrawerPrimitive.Root.Props) {
  return (
    <DrawerPrimitive.Root data-slot="drawer" swipeDirection="down" {...props} />
  );
}

function DrawerTrigger({ ...props }: DrawerPrimitive.Trigger.Props) {
  return <DrawerPrimitive.Trigger data-slot="drawer-trigger" {...props} />;
}

function DrawerClose({ ...props }: DrawerPrimitive.Close.Props) {
  return <DrawerPrimitive.Close data-slot="drawer-close" {...props} />;
}

function DrawerContent({
  className,
  layerClassName,
  handleClassName,
  children,
  ...props
}: DrawerPrimitive.Popup.Props & {
  // The stacking level of the overlay and the sheet, e.g. above a map.
  layerClassName?: string;
  handleClassName?: string;
}) {
  return (
    <DrawerPrimitive.Portal data-slot="drawer-portal">
      <DrawerPrimitive.Backdrop
        data-slot="drawer-overlay"
        className={cn(
          "fixed inset-0 z-50 min-h-dvh bg-black/10 opacity-[calc(1-var(--drawer-swipe-progress))] transition-opacity [transition-duration:450ms] [transition-timing-function:cubic-bezier(0.32,0.72,0,1)] data-[ending-style]:opacity-0 data-[starting-style]:opacity-0 data-[swiping]:[transition-duration:0ms] data-[ending-style]:[transition-duration:calc(var(--drawer-swipe-strength)*400ms)]",
          layerClassName,
        )}
      />
      <DrawerPrimitive.Viewport
        data-slot="drawer-viewport"
        className={cn(
          "pointer-events-none fixed inset-0 z-50 flex items-end",
          layerClassName,
        )}
      >
        <DrawerPrimitive.Popup
          data-slot="drawer-popup"
          className={cn(
            "pointer-events-auto flex max-h-[calc(100dvh-6rem)] w-full flex-col overflow-y-auto overscroll-contain rounded-t-xl border-t bg-white text-sm text-slate-950 outline-none transition-transform [transform:translateY(var(--drawer-swipe-movement-y))] [transition-duration:450ms] [transition-timing-function:cubic-bezier(0.32,0.72,0,1)] data-[swiping]:select-none data-[ending-style]:[transform:translateY(calc(100%+2px))] data-[starting-style]:[transform:translateY(calc(100%+2px))] data-[swiping]:[transition-duration:0ms] data-[ending-style]:[transition-duration:calc(var(--drawer-swipe-strength)*400ms)]",
            className,
          )}
          {...props}
        >
          <div
            data-slot="drawer-swipe-handle"
            aria-hidden
            className={cn(
              "mx-auto mt-3 h-1.5 w-10 shrink-0 cursor-grab rounded-full bg-slate-300 active:cursor-grabbing",
              handleClassName,
            )}
          />
          <DrawerPrimitive.Content
            data-slot="drawer-content"
            className="flex min-h-0 flex-col"
          >
            {children}
          </DrawerPrimitive.Content>
        </DrawerPrimitive.Popup>
      </DrawerPrimitive.Viewport>
    </DrawerPrimitive.Portal>
  );
}

function DrawerTitle({ className, ...props }: DrawerPrimitive.Title.Props) {
  return (
    <DrawerPrimitive.Title
      data-slot="drawer-title"
      className={cn("text-base font-medium", className)}
      {...props}
    />
  );
}

export { Drawer, DrawerClose, DrawerContent, DrawerTitle, DrawerTrigger };
