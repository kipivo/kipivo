import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { X } from "@kipivo/ui/icons";

export function SettingsDialog({
  title,
  close,
  wide = false,
  children,
}: {
  title: string;
  close: () => void;
  wide?: boolean;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closeRef = useRef(close);
  useEffect(() => {
    closeRef.current = close;
  }, [close]);

  useLayoutEffect(() => {
    const el = dialog.current!;
    const opener = document.activeElement;
    const handleBackdrop = (event: MouseEvent) => {
      if (event.target === el) closeRef.current();
    };
    el.showModal();
    el.addEventListener("click", handleBackdrop);
    return () => {
      el.removeEventListener("click", handleBackdrop);
      el.close();
      if (opener instanceof HTMLElement && opener.isConnected)
        opener.focus({ preventScroll: true });
    };
  }, []);

  return (
    <dialog
      ref={dialog}
      aria-label={title}
      onCancel={close}
      className={`m-auto max-h-[86dvh] ${wide ? "w-[min(94vw,640px)]" : "w-[min(92vw,540px)]"} overflow-auto rounded-2xl border border-line bg-surface p-0 text-ink shadow-2xl backdrop:bg-black/30`}
    >
      <div className="p-5 text-left">
        <header className="mb-4 flex items-center justify-between gap-3">
          <h2 className="text-base font-semibold tracking-[-0.01em] text-ink">{title}</h2>
          <button
            type="button"
            aria-label="关闭设置"
            className="rounded-full border border-line/70 p-1.5 text-secondary transition-colors hover:bg-hover hover:text-ink"
            onClick={close}
          >
            <X size={16} />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}
