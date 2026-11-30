import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import type { ReactNode, RefObject } from "react";
import { cn } from "../lib/utils";
import { focus } from "./control-styles";
import { dialogBackdrop, dialogPopupMotion } from "./overlay-styles";

export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  returnFocus,
  initialFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  initialFocus?: RefObject<HTMLElement | null>;
  returnFocus?: RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  return (
    <BaseDialog.Root open={open} onOpenChange={onOpenChange}>
      <BaseDialog.Portal>
        <BaseDialog.Backdrop className={dialogBackdrop} />
        <BaseDialog.Popup
          finalFocus={returnFocus}
          initialFocus={initialFocus}
          className={cn(
            "fixed top-1/2 left-1/2 z-50 max-h-[85dvh] w-[min(31rem,calc(100%-2rem))] -translate-1/2 overflow-auto rounded-panel border border-border bg-card p-5 text-card-foreground",
            "shadow-[inset_0_0_0_3px_color-mix(in_srgb,var(--secondary)_76%,transparent),0_24px_56px_-16px_rgb(0_0_0/45%),0_6px_18px_-9px_rgb(0_0_0/32%)]",
            dialogPopupMotion,
            focus,
          )}
        >
          <BaseDialog.Title className="text-lg font-semibold">{title}</BaseDialog.Title>
          {description && (
            <BaseDialog.Description className="mt-2 text-sm text-muted-foreground">
              {description}
            </BaseDialog.Description>
          )}
          <div className="mt-4">{children}</div>
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}
