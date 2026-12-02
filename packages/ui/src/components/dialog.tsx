import { AlertDialog as BaseAlertDialog } from "@base-ui/react/alert-dialog";
import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import type { ReactNode, RefObject } from "react";
import { useOverlayContainer } from "./overlay-container";
import { cn } from "../lib/utils";
import { focus } from "./control-styles";

export const modalBackdrop =
  "fixed inset-0 z-50 bg-black/45 motion-safe:transition-opacity motion-safe:duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0";

const modalPopup = cn(
  "fixed top-1/2 left-1/2 z-50 max-h-[85dvh] w-[min(31rem,calc(100%-2rem))] -translate-1/2 overflow-auto rounded-panel border border-border bg-popover p-5 text-popover-foreground shadow-float sm:p-6",
  "motion-safe:transition-[opacity,scale] motion-safe:duration-150 data-ending-style:scale-[.98] data-ending-style:opacity-0 data-starting-style:scale-[.98] data-starting-style:opacity-0",
  focus,
);

type DialogProps = {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  children: ReactNode;
  returnFocus?: RefObject<HTMLElement | null>;
  initialFocus?: RefObject<HTMLElement | null>;
};

function Modal({
  primitive: Primitive,
  open,
  onOpenChange,
  title,
  description,
  children,
  returnFocus,
  initialFocus,
}: DialogProps & { primitive: typeof BaseDialog | typeof BaseAlertDialog }) {
  const container = useOverlayContainer();
  return (
    <Primitive.Root open={open} onOpenChange={onOpenChange}>
      <Primitive.Portal container={container}>
        <Primitive.Backdrop className={modalBackdrop} />
        <Primitive.Popup
          finalFocus={returnFocus}
          initialFocus={initialFocus}
          className={modalPopup}
        >
          <Primitive.Title className="text-lg font-semibold">{title}</Primitive.Title>
          {description && (
            <Primitive.Description className="mt-2 text-sm text-muted-foreground">
              {description}
            </Primitive.Description>
          )}
          <div className="mt-4">{children}</div>
        </Primitive.Popup>
      </Primitive.Portal>
    </Primitive.Root>
  );
}

export function Dialog(props: DialogProps) {
  return <Modal {...props} primitive={BaseDialog} />;
}

export function AlertDialog(props: DialogProps) {
  return <Modal {...props} primitive={BaseAlertDialog} />;
}
