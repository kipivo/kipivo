import { Toaster } from "@kipivo/ui/toast";
import { ClientOnly } from "@tanstack/react-router";
import {
  createContext,
  useCallback,
  useContext,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";

const RegisterModal = createContext<((dialog: HTMLDialogElement) => () => void) | null>(null);

export function ModalLayer({ children }: { children: ReactNode }) {
  const [dialogs, setDialogs] = useState<HTMLDialogElement[]>([]);
  const register = useCallback((dialog: HTMLDialogElement) => {
    setDialogs((stack) => [...stack, dialog]);
    return () => setDialogs((stack) => stack.filter((item) => item !== dialog));
  }, []);

  return (
    <RegisterModal value={register}>
      {children}
      <ClientOnly>
        <ToastPortal dialog={dialogs.at(-1)} />
      </ClientOnly>
    </RegisterModal>
  );
}

function ToastPortal({ dialog }: { dialog?: HTMLDialogElement }) {
  // showModal makes everything outside the top dialog inert. Move the same
  // portal host so pending toasts and their timers survive dialog transitions.
  const [host] = useState(() => document.createElement("div"));
  useLayoutEffect(() => {
    (dialog ?? document.body).append(host);
    return () => host.remove();
  }, [dialog, host]);

  return createPortal(<Toaster />, host);
}

export function useModalDialog({
  onBackdrop,
  initialFocus,
}: {
  onBackdrop?: () => void;
  initialFocus?: RefObject<HTMLElement | null>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const register = useContext(RegisterModal);
  const handleBackdrop = useEffectEvent((event: MouseEvent) => {
    if (event.target === dialog.current) onBackdrop?.();
  });

  useLayoutEffect(() => {
    const el = dialog.current!;
    const opener = document.activeElement;
    el.showModal();
    const unregister = register?.(el);
    initialFocus?.current?.focus();
    el.addEventListener("click", handleBackdrop);
    return () => {
      el.removeEventListener("click", handleBackdrop);
      unregister?.();
      el.close();
      if (opener instanceof HTMLElement && opener.isConnected) {
        opener.focus({ preventScroll: true });
      }
    };
  }, [register, initialFocus]);

  return dialog;
}
