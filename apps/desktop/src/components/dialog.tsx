import { X } from "lucide-react";
import { useLayoutEffect, useRef, type ReactNode } from "react";

export function Dialog({
  title,
  sectionTitle,
  closeLabel,
  children,
  sidebar,
  close,
  wide = false,
  compact = false,
  locked = false,
}: {
  title: string;
  sectionTitle?: string;
  closeLabel: string;
  children: ReactNode;
  sidebar?: ReactNode;
  close: () => void;
  wide?: boolean;
  compact?: boolean;
  locked?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = ref.current!;
    node.showModal();
    if (!node.querySelector("[autofocus]")) {
      node.focus({ preventScroll: true });
    }
    return () => node.close();
  }, []);

  const head = (
    <div className="modal-head">
      <h2>{sectionTitle ?? title}</h2>
      <button
        type="button"
        className="icon modal-close"
        aria-label={closeLabel}
        title={closeLabel}
        onClick={close}
        disabled={locked}
      >
        <X />
      </button>
    </div>
  );

  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      className={sidebar ? "split-dialog" : compact ? "compact" : wide ? "wide" : ""}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        if (!locked) close();
      }}
      onClick={(e) => {
        if (locked || e.target !== ref.current) return;
        const r = e.currentTarget.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
          close();
      }}
    >
      {sidebar ? (
        <div className="settings-shell">
          <div className="settings-rail">{sidebar}</div>
          <div className="settings-pane">
            {head}
            {children}
          </div>
        </div>
      ) : (
        <>
          {head}
          {children}
        </>
      )}
    </dialog>
  );
}
