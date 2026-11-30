import { Toast } from "@base-ui/react/toast";
import { createContext, useCallback, useContext, type ReactNode } from "react";
import { cn } from "../lib/utils";
import { focus } from "./control-styles";

type ToastNotice = {
  id?: string;
  title: string;
  description?: string;
  kind?: "success" | "error";
};
const ToastContext = createContext<(notice: ToastNotice) => void>(() => {});

export function useToast() {
  return useContext(ToastContext);
}

function ToastStack({
  children,
  closeLabel,
  label,
}: {
  children: ReactNode;
  closeLabel: string;
  label: string;
}) {
  const { add, toasts } = Toast.useToastManager();
  const announce = useCallback(
    ({ kind = "success", ...notice }: ToastNotice) => {
      add({ ...notice, type: kind, timeout: kind === "error" ? 0 : 5000 });
    },
    [add],
  );
  return (
    <ToastContext.Provider value={announce}>
      {children}
      <Toast.Portal>
        <Toast.Viewport
          aria-label={label}
          className="pointer-events-none fixed inset-x-4 bottom-4 z-[60] h-[var(--toast-frontmost-height,0px)] sm:left-auto sm:w-88"
        >
          {toasts.map((toast) => (
            <Toast.Root
              key={toast.id}
              toast={toast}
              className={cn(
                "kip-toast pointer-events-auto absolute bottom-0 grid w-full origin-bottom grid-cols-[1fr_auto] items-start gap-2 rounded-control border border-border bg-card p-3 text-sm text-card-foreground",
                "shadow-[inset_0_1px_rgb(255_255_255/16%),0_10px_28px_-10px_rgb(0_0_0/32%),0_2px_6px_-2px_rgb(0_0_0/22%)]",
                "[--kip-toast-index:var(--toast-index,0)] z-[calc(3-var(--kip-toast-index))]",
                "[--kip-toast-lift:calc(-0.48rem*var(--kip-toast-index))] [--kip-toast-scale:calc(1-0.045*var(--kip-toast-index))]",
                "data-expanded:[--kip-toast-lift:calc(-1*var(--toast-offset-y,0px)-0.5rem*var(--kip-toast-index))] data-expanded:[--kip-toast-scale:1]",
                "transform-[translate(var(--toast-swipe-movement-x,0px),calc(var(--kip-toast-lift)+var(--kip-toast-exit,0px)+var(--toast-swipe-movement-y,0px)))_scale(var(--kip-toast-scale))]",
                "[&:is([data-limited],[data-ending-style])]:pointer-events-none [&:is([data-limited],[data-ending-style])]:opacity-0",
                "motion-safe:not-data-swiping:transition-[transform,opacity] motion-safe:not-data-swiping:duration-[190ms,150ms] motion-safe:not-data-swiping:ease-[var(--ease-overlay),ease]",
                "motion-safe:[&:is([data-starting-style],[data-ending-style])]:[--kip-toast-exit:0.75rem] motion-safe:data-starting-style:opacity-0",
                focus,
              )}
            >
              <Toast.Content className="min-w-0 wrap-anywhere">
                <Toast.Title
                  className={toast.type === "error" ? "font-semibold text-danger" : "font-semibold"}
                />
                <Toast.Description className="text-muted-foreground empty:hidden" />
              </Toast.Content>
              <Toast.Close
                aria-label={closeLabel}
                className={`grid size-8 place-items-center rounded-control text-lg leading-none text-muted-foreground hover:bg-raised ${focus}`}
              >
                <span aria-hidden="true">×</span>
              </Toast.Close>
            </Toast.Root>
          ))}
        </Toast.Viewport>
      </Toast.Portal>
    </ToastContext.Provider>
  );
}

export function ToastProvider({
  children,
  closeLabel,
  label,
}: {
  children: ReactNode;
  closeLabel: string;
  label: string;
}) {
  return (
    <Toast.Provider limit={3}>
      <ToastStack closeLabel={closeLabel} label={label}>
        {children}
      </ToastStack>
    </Toast.Provider>
  );
}
