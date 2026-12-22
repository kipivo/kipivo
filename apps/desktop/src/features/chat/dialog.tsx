import { useTranslations } from "@kipivo/i18n/desktop";
import { X } from "lucide-react";
import { useLayoutEffect, useRef, type ReactNode } from "react";

export function Dialog({
  title,
  close,
  children,
  placement = "modal",
  lock = false,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  placement?: "modal" | "left" | "right" | "palette" | "wide";
  lock?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const t = useTranslations("app");
  useLayoutEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const element = ref.current!;
    element.showModal();
    element.querySelector<HTMLElement>("[data-initial]")?.focus();
    return () => {
      element.close();
      if (previous?.isConnected && !element.contains(previous)) {
        const active = document.activeElement;
        if (!active || active === document.body || element.contains(active)) {
          previous.focus({ preventScroll: true });
        }
      }
    };
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      className={"studio-dialog studio-" + placement}
      onCancel={(e) => {
        e.stopPropagation();
        e.preventDefault();
        if (!lock) close();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && !lock) {
          const r = e.currentTarget.getBoundingClientRect();
          if (
            e.clientX < r.left ||
            e.clientX > r.right ||
            e.clientY < r.top ||
            e.clientY > r.bottom
          )
            close();
        }
      }}
    >
      {placement !== "palette" && placement !== "left" && placement !== "right" && (
        <div className="flex items-center justify-between gap-3 border-b border-line py-3 pr-3 pl-5">
          <h2 className="text-[15px] font-semibold">{title}</h2>
          <button
            type="button"
            className="tool"
            aria-label={t("studio.close")}
            disabled={lock}
            onClick={close}
          >
            <X />
          </button>
        </div>
      )}
      {children}
    </dialog>
  );
}

export function Drawer({
  side,
  modal,
  title,
  children,
  close,
}: {
  side: "left" | "right";
  modal: boolean;
  title: string;
  children: ReactNode;
  close: () => void;
}) {
  if (modal)
    return (
      <Dialog title={title} close={close} placement={side}>
        {children}
      </Dialog>
    );
  return (
    <aside aria-label={title} className={"studio-side studio-" + side}>
      {children}
    </aside>
  );
}
