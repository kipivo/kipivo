import { desktopErrorKey, useTranslations } from "@kipivo/i18n/desktop";
import { Button } from "@kipivo/ui";
import { invoke } from "@tauri-apps/api/core";
import { CircleUserRound, LogIn, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

type AccountStatus =
  | { state: "signedOut" }
  | { state: "offline" }
  | { state: "pending"; code: string; url: string; retryMs: number; retrying: boolean }
  | { state: "signedIn"; temporary: boolean; user: { name: string; email: string } };
type Command = "account_status" | "start_sign_in" | "cancel_sign_in" | "sign_out";
const focusIntervalMs = 30_000;

export function DesktopAccount() {
  const t = useTranslations("app");
  const dialog = useRef<HTMLDialogElement>(null);
  const revision = useRef(0);
  const statusRequest = useRef<Promise<AccountStatus> | undefined>(undefined);
  const refreshAfter = useRef(0);
  const [account, setAccount] = useState<AccountStatus>({ state: "signedOut" });
  const [error, setError] = useState<ReturnType<typeof desktopErrorKey>>();
  const [action, setAction] = useState<Command | undefined>("account_status");
  const busy = action !== undefined;
  const opening = action === "start_sign_in";

  const run = useCallback(async (command: Command) => {
    const request = ++revision.current;
    if (command !== "account_status") {
      statusRequest.current = undefined;
      setAction(command);
    }
    // A system credential prompt can return focus before its IPC request settles.
    refreshAfter.current = Infinity;
    setError(undefined);
    try {
      const result = await (command === "account_status"
        ? (statusRequest.current ??= invoke<AccountStatus>(command))
        : invoke<AccountStatus>(command));
      if (request !== revision.current) return;
      refreshAfter.current = Date.now() + focusIntervalMs;
      setAccount(result);
      if (result.state === "pending" && !dialog.current?.open) dialog.current?.showModal();
      if (command === "sign_out" || command === "cancel_sign_in") dialog.current?.close();
    } catch (reason) {
      if (request !== revision.current) return;
      // Only explicit actions may retry after a credential prompt failed or was dismissed.
      if (reason !== "ACCOUNT_STORAGE") refreshAfter.current = Date.now() + focusIntervalMs;
      setError(
        command === "sign_out" && reason === "ACCOUNT_STORAGE"
          ? "errors.ACCOUNT_SIGN_OUT_STORAGE"
          : desktopErrorKey(reason, "ACCOUNT_UNAVAILABLE"),
      );
      setAccount((current) =>
        (current.state === "signedIn" || current.state === "offline") &&
        reason !== "ACCOUNT_LOCAL_ONLY"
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
    void run("account_status");
    return () => {
      revision.current++;
    };
  }, [run]);

  useEffect(() => {
    if (busy) return;
    if (account.state === "pending") {
      const timer = setTimeout(() => void run("account_status"), account.retryMs);
      return () => clearTimeout(timer);
    }
    if (account.state === "signedIn" || account.state === "offline") {
      const refresh = () => {
        if (Date.now() >= refreshAfter.current) void run("account_status");
      };
      window.addEventListener("focus", refresh);
      return () => window.removeEventListener("focus", refresh);
    }
  }, [account, busy, run]);

  const offline = account.state === "offline";
  const pending = account.state === "pending";
  const user = account.state === "signedIn" ? account.user : null;
  const label = user ? user.name : t(offline ? "account.profileOffline" : "account.signIn");
  function dismiss() {
    if (busy && !opening) return;
    if (opening || pending) void run("cancel_sign_in");
    else {
      if (
        error !== "errors.ACCOUNT_CONFIG" &&
        (error !== "errors.ACCOUNT_STORAGE" || user || offline)
      )
        setError(undefined);
      dialog.current?.close();
    }
  }

  return (
    <>
      <button
        className="tool"
        title={user?.email ?? label}
        aria-label={user ? t("account.profile", { email: user.email }) : label}
        aria-haspopup="dialog"
        disabled={busy}
        onClick={() => {
          dialog.current?.showModal();
          if (user || offline) void run("account_status");
          else if (!error) void run("start_sign_in");
        }}
      >
        {user || offline ? <CircleUserRound /> : <LogIn />}
        <span className="max-w-32 truncate max-[580px]:sr-only">{label}</span>
      </button>
      <dialog
        ref={dialog}
        aria-labelledby="account-title"
        className="m-auto w-[min(23rem,90vw)] rounded-2xl border border-line bg-surface p-6 text-center text-ink shadow-lg backdrop:bg-black/25"
        onCancel={(event) => {
          event.preventDefault();
          dismiss();
        }}
      >
        <button
          className="tool absolute top-2 right-2"
          aria-label={t("account.close")}
          disabled={busy && !opening}
          onClick={dismiss}
        >
          <X />
        </button>
        <CircleUserRound className="mx-auto mb-3 text-secondary" size={32} />
        <h2 id="account-title" className="text-lg font-semibold wrap-anywhere">
          {user?.name ?? t(offline ? "account.profileOffline" : "account.heading")}
        </h2>
        <div aria-live="polite">
          {user && <p className="mt-1 text-secondary wrap-anywhere">{user.email}</p>}
          {account.state === "signedIn" && account.temporary && (
            <p className="mt-3 text-sm text-secondary">{t("account.temporary")}</p>
          )}
          {pending && (
            <>
              <p className="mt-2 text-secondary">{t("account.verify")}</p>
              <p className="my-4 rounded-lg bg-hover py-3 font-mono text-2xl font-semibold tracking-widest">
                {account.code.slice(0, 4)}-{account.code.slice(4)}
              </p>
              <p className="text-sm text-secondary wrap-anywhere">
                {t("account.manual", { url: account.url })}
              </p>
              {account.retrying && <p className="mt-3 text-sm">{t("account.retrying")}</p>}
            </>
          )}
          {offline && <p className="mt-3 text-secondary">{t("account.offline")}</p>}
          {error && (
            <p role="alert" className="mt-3 text-accent">
              {t(
                error === "errors.ACCOUNT_STORAGE" && (user || offline) ? "account.unlock" : error,
              )}
            </p>
          )}
          {opening && <p className="mt-2 text-secondary">{t("account.opening")}</p>}
        </div>
        <div className="mt-5 grid gap-2">
          {(offline || (user && error === "errors.ACCOUNT_STORAGE")) && (
            <button
              className="py-2 underline underline-offset-4"
              disabled={busy}
              onClick={() => void run("account_status")}
            >
              {t("retry")}
            </button>
          )}
          {user && (
            <Button matchField disabled={busy} onClick={dismiss}>
              {t("account.done")}
            </Button>
          )}
          {user || pending || opening || offline ? (
            <button
              className="rounded-lg py-2 font-medium hover:bg-hover"
              disabled={busy && !opening}
              onClick={() => void run(pending || opening ? "cancel_sign_in" : "sign_out")}
            >
              {t(pending || opening ? "account.cancel" : "account.signOut")}
            </button>
          ) : (
            !busy &&
            error !== "errors.ACCOUNT_CONFIG" && (
              <Button matchField onClick={() => void run("start_sign_in")}>
                {t(error === "errors.ACCOUNT_STORAGE" ? "account.retryStorage" : "account.signIn")}
              </Button>
            )
          )}
        </div>
      </dialog>
    </>
  );
}
