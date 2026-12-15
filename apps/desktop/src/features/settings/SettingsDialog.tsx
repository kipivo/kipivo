import { useLayoutEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
export function SettingsDialog({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = dialog.current!;
    const opener = document.activeElement;
    el.showModal();
    return () => {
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
      className="m-auto max-h-[86dvh] w-[min(92vw,540px)] overflow-auto rounded-2xl border border-line bg-surface p-0 text-ink shadow-xl backdrop:bg-black/20"
    >
      <div className="p-5 text-left">
        <header className="mb-4 flex items-center justify-between">
          <h2 className="text-base font-semibold">{title}</h2>
          <button
            type="button"
            aria-label="关闭设置"
            className="rounded-full p-1 hover:bg-hover"
            onClick={close}
          >
            <X size={18} />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}
