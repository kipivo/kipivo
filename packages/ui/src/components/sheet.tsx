import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import type { ReactNode } from "react";
import { cn } from "../lib/utils";
import { modalBackdrop } from "./dialog";

export function Sheet({
  open,
  onOpenChange,
  id,
  title,
  side = "left",
  initialFocus,
  finalFocus,
  className,
  children,
}: {
  open: boolean;
  onOpenChange: BaseDialog.Root.Props["onOpenChange"];
  id?: string;
  title: string;
  side?: "left" | "right";
  initialFocus?: BaseDialog.Popup.Props["initialFocus"];
  finalFocus?: BaseDialog.Popup.Props["finalFocus"];
  className?: string;
  children: ReactNode;
}) {
  return (
    <BaseDialog.Root open={open} onOpenChange={onOpenChange}>
      <BaseDialog.Portal>
        <BaseDialog.Backdrop className={modalBackdrop} />
        <BaseDialog.Popup
          id={id}
          data-slot="sheet"
          initialFocus={initialFocus}
          finalFocus={finalFocus}
          className={cn(
            "fixed inset-y-0 z-50 w-[min(20rem,calc(100vw-2rem))] overflow-auto bg-popover text-popover-foreground shadow-float outline-none motion-safe:transition-transform motion-safe:duration-200",
            side === "left"
              ? "left-0 data-ending-style:-translate-x-full data-starting-style:-translate-x-full"
              : "right-0 data-ending-style:translate-x-full data-starting-style:translate-x-full",
            className,
          )}
        >
          <BaseDialog.Title className="sr-only">{title}</BaseDialog.Title>
          {children}
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}
