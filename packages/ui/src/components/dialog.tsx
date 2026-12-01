import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import type { ReactNode, RefObject } from "react";
import { cn } from "../lib/utils";
import { focus } from "./control-styles";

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
        <BaseDialog.Backdrop className="fixed inset-0 z-50 bg-black/55" />
        <BaseDialog.Popup
          finalFocus={returnFocus}
          initialFocus={initialFocus}
          className={cn(
            "fixed top-1/2 left-1/2 z-50 max-h-[85dvh] w-[min(31rem,calc(100%-2rem))] -translate-1/2 overflow-auto rounded-panel border border-line bg-panel p-5 text-ink shadow-float",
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
