import { desktopErrorKey } from "@kipivo/i18n/desktop";
import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { desktopAccount, type AccountStatus } from "../../lib/account.ts";

type Command = keyof typeof desktopAccount;
const focusIntervalMs = 30_000;

export function useDesktopAccount() {
  const dialog = useRef<HTMLDialogElement>(null);
  const revision = useRef(0);
  const statusRequest = useRef<Promise<AccountStatus> | undefined>(undefined);
  const refreshAfter = useRef(0);
  const [account, setAccount] = useState<AccountStatus>({ state: "signedOut" });
  const [error, setError] = useState<ReturnType<typeof desktopErrorKey>>();
  const [action, setAction] = useState<Command | "confirming" | undefined>("status");
  const busy = action !== undefined;
  const opening = action === "startSignIn";
  const confirming = action === "confirming";
  const canCancel = opening || (account.state === "pending" && !confirming);

  const run = useCallback(async (command: Command) => {
    const request = ++revision.current;
    if (command !== "status") {
      statusRequest.current = undefined;
      setAction(command);
    }
    // A system credential prompt can return focus before its IPC request settles.
    refreshAfter.current = Infinity;
    setError(undefined);
    if (command === "cancelSignIn") dialog.current?.close();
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
      if (result.state === "pending" && !dialog.current?.open) dialog.current?.showModal();
      if (command === "signOut") {
        if (result.state === "signedOut") dialog.current?.close();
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
  }, []);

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
      dialog.current?.close();
    }
  }

  function open() {
    dialog.current?.showModal();
    if (user || offline) void run("status");
    else if (!error) void run("startSignIn");
  }

  return {
    dialog,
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
