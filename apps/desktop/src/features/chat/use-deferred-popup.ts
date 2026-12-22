import { useEffect, useRef, useState } from "react";

// Keep the original trigger interactive until the popup is ready. If the user
// moves on during the first import, the resolved popup must not take focus.
export function useDeferredPopup<T>(
  load: () => Promise<{ default: T }>,
  open: boolean,
  setOpen: (open: boolean) => void,
) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [Popup, setPopup] = useState<T | null>(null);
  useEffect(() => {
    if (!open || Popup) return;
    const controller = new AbortController();
    const { signal } = controller;
    function dismiss() {
      if (signal.aborted) return;
      controller.abort();
      setOpen(false);
    }
    function outside(event: Event) {
      if (event.target instanceof Node && !trigger.current?.contains(event.target)) dismiss();
    }
    document.addEventListener("pointerdown", outside, { signal });
    document.addEventListener("focusin", outside, { signal });
    document.addEventListener(
      "keydown",
      (event) => {
        if (event.key === "Escape" || event.key === "Tab") dismiss();
      },
      { signal },
    );
    load().then((module) => {
      if (signal.aborted) return;
      if (trigger.current?.disabled) return dismiss();
      controller.abort();
      setPopup(() => module.default);
    }, dismiss);
    return () => controller.abort();
  }, [load, open, Popup, setOpen]);
  return { trigger, Popup };
}
