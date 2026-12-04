"use client";

import { useEffect, useState } from "react";
import { useFormStatus } from "react-dom";

// Inside a sign-up form: once the submit has been pending a second, says
// what it is waiting for (the city page being written). Nothing before, so a
// quick submit shows no flash.
export function SlowNote() {
  const { pending } = useFormStatus();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!pending) return setSlow(false);
    const t = setTimeout(() => setSlow(true), 1000);
    return () => clearTimeout(t);
  }, [pending]);
  return (
    <p role="status" aria-live="polite" className="text-sm text-gray-600">
      {pending && slow ? "Almost there, updating your city page…" : null}
    </p>
  );
}
