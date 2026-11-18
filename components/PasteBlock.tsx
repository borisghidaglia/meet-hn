"use client";

import { useEffect, useEffectEvent } from "react";

import { AboutBlock, parseAboutText } from "@/components/parseAboutText";

// Cmd+V on the sign-up form with no field focused, of a meet.hn block (what
// users paste into their HN "about"), fills the form from it. Any other text,
// or a paste into a field, is left alone.
export default function PasteBlock({
  onBlock,
}: {
  onBlock: (block: AboutBlock) => void;
}) {
  const onPaste = useEffectEvent((e: ClipboardEvent) => {
    const el = document.activeElement;
    if (
      el instanceof HTMLInputElement ||
      el instanceof HTMLTextAreaElement ||
      el instanceof HTMLSelectElement ||
      (el instanceof HTMLElement && el.isContentEditable)
    )
      return;
    const block = parseAboutText(e.clipboardData?.getData("text/plain") ?? "");
    if (!block) return;
    e.preventDefault();
    onBlock(block);
  });
  useEffect(() => {
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, []);
  return null;
}
