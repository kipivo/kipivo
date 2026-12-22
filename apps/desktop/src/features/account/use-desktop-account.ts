import { desktopErrorKey } from "@kipivo/i18n/desktop";
import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { desktopAccount, type AccountStatus } from "../../lib/account.js";

type Command = keyof typeof desktopAccount;
const focusIntervalMs = 30_000;

type Workspace = { owner: string | null | undefined; generation: number };

// Restoration must not block local chat or briefly show the guest library.
// The first signed-out result can attach guest persistence to that local window.
function selectWorkspace(current: Workspace, owner: string | null): Workspace {
  if (current.owner === owner) return current;
  const initialLocal = current.owner === undefined && (owner === null || owner === "guest");
  return { owner, generation: current.generation + (initialLocal ? 0 : 1) };
}

export function useDesktopAccount() {
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const revision = useRef(0);
  const statusRequest = useRef<Promise<AccountStatus> | undefined>(undefined);
  const refreshAfter = useRef(0);
  const [workspace, setWorkspace] = useState<Workspace>({ owner: undefined, generation: 0 });
  const [account, setAccount] = useState<AccountStatus>({ state: "signedOut" });
  const [error, setError] = useState<ReturnType<typeof desktopErrorKey>>();
  const [action, setAction] = useState<Command | "confirming" | undefined>("status");
  const busy = action !== undefined;
  const opening = action === "startSignIn";
  const confirming = action === "confirming";
  const canCancel = opening || (account.state === "pending" && !confirming);

  const closeDialog = useCallback(() => {
    const element = dialog.current;
    if (!element?.open) return;
    element.close();
    const previous = trigger.current;
    trigger.current = null;
    if (previous?.isConnected) previous.focus({ preventScroll: true });
  }, []);

  const run = useCallback(
    async (command: Command) => {
      const request = ++revision.current;
      if (command !== "status") {
        statusRequest.current = undefined;
        setAction(command);
      }
      // A system credential prompt can return focus before its IPC request settles.
      refreshAfter.current = Infinity;
      setError(undefined);
      if (command === "cancelSignIn") closeDialog();
      try {
        const result = await (command === "status"
          ? (statusRequest.current ??= desktopAccount.status(() => {
              // Remove cancel controls before the host can commit the provisional save.
              if (request === revision.current) flushSync(() => setAction("confirming"));
            }))
          : desktopAccount[command]());
        if (request !== revision.current) return;
        refreshAfter.current = Date.now() + focusIntervalMs;
        setAccount(result);
        if (result.state !== "pending" && !(result.state === "offline" && result.keepWorkspace)) {
          const owner =
            result.state === "signedIn"
              ? result.owner
              : result.state === "signedOut"
                ? "guest"
                : null;
          setWorkspace((current) => selectWorkspace(current, owner));
        }
        if (result.state === "pending" && !dialog.current?.open) {
          if (!trigger.current && document.activeElement instanceof HTMLElement) {
            trigger.current = document.activeElement;
          }
          dialog.current?.showModal();
        }
        if (command === "signOut") {
          if (result.state === "signedOut") closeDialog();
          else setError("errors.ACCOUNT_CHANGED");
        }
      } catch (reason) {
        if (request !== revision.current) return;
        // Only explicit actions may retry after a credential prompt failed or was dismissed.
        if (reason !== "ACCOUNT_STORAGE" && reason !== "ACCOUNT_CLEANUP")
          refreshAfter.current = Date.now() + focusIntervalMs;
        setError(
          command === "signOut" && reason === "ACCOUNT_STORAGE"
            ? "errors.ACCOUNT_SIGN_OUT_STORAGE"
            : desktopErrorKey(reason, "ACCOUNT_UNAVAILABLE"),
        );
        if (reason === "ACCOUNT_CONFIG" || reason === "ACCOUNT_LOCAL_ONLY") {
          setWorkspace((current) => selectWorkspace(current, "guest"));
        } else if (reason === "ACCOUNT_CLEANUP" || reason === "ACCOUNT_CHANGED") {
          setWorkspace((current) => selectWorkspace(current, null));
        }
        setAccount((current) =>
          (current.state === "signedIn" || current.state === "offline") &&
          reason !== "ACCOUNT_LOCAL_ONLY" &&
          reason !== "ACCOUNT_CLEANUP" &&
          reason !== "ACCOUNT_CHANGED"
            ? current
            : { state: "signedOut" },
        );
      } finally {
        if (request === revision.current) {
          statusRequest.current = undefined;
          setAction(undefined);
        }
      }
    },
    [closeDialog],
  );

  useEffect(() => {
    void run("status");
    return () => {
      revision.current++;
    };
  }, [run]);

  useEffect(() => {
    if (busy) return;
    if (account.state === "pending") {
      const timer = setTimeout(() => void run("status"), account.retryMs);
      return () => clearTimeout(timer);
    }
    if (account.state === "signedIn" || account.state === "offline") {
      const refresh = () => {
        if (Date.now() >= refreshAfter.current) void run("status");
      };
      window.addEventListener("focus", refresh);
      return () => window.removeEventListener("focus", refresh);
    }
  }, [account, busy, run]);

  const offline = account.state === "offline";
  const user = account.state === "signedIn" ? account.user : null;
  function dismiss() {
    if (busy && !opening) return;
    if (canCancel) void run("cancelSignIn");
    else {
      if (
        error !== "errors.ACCOUNT_CONFIG" &&
        (error !== "errors.ACCOUNT_STORAGE" || user || offline) &&
        error !== "errors.ACCOUNT_CLEANUP"
      )
        setError(undefined);
      closeDialog();
    }
  }

  function open() {
    if (document.activeElement instanceof HTMLElement) trigger.current = document.activeElement;
    dialog.current?.showModal();
    if (user || offline) void run("status");
    else if (!error) void run("startSignIn");
  }

  return {
    dialog,
    workspace,
    account,
    busy,
    opening,
    confirming,
    canCancel,
    error,
    user,
    offline,
    open,
    dismiss,
    retry: () => void run("status"),
    signIn: () => void run("startSignIn"),
    signOut: () => void run(canCancel ? "cancelSignIn" : "signOut"),
  };
}
