import { Toast } from "@base-ui/react/toast";
import { createContext, useCallback, useContext, type ReactNode } from "react";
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
          className="pointer-events-none fixed inset-x-4 bottom-4 z-[60] grid justify-items-end gap-2 sm:left-auto sm:w-88"
        >
          {toasts.map((toast) => (
            <Toast.Root
              key={toast.id}
              toast={toast}
              className={`pointer-events-auto grid w-full grid-cols-[1fr_auto] items-start gap-2 rounded-control border border-border bg-card p-3 text-sm text-foreground shadow-lg ${focus}`}
            >
              <Toast.Content className="min-w-0 wrap-anywhere">
                <Toast.Title
                  className={
                    toast.type === "error" ? "font-semibold text-destructive" : "font-semibold"
                  }
                />
                <Toast.Description className="text-muted-foreground empty:hidden" />
              </Toast.Content>
              <Toast.Close
                aria-label={closeLabel}
                className={`grid size-8 place-items-center rounded-control text-lg leading-none text-muted-foreground hover:bg-muted ${focus}`}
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
