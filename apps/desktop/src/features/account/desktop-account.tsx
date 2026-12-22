import { useTranslations } from "@kipivo/i18n/desktop";
import { Button } from "@kipivo/ui";
import { CircleUserRound, LogIn, X } from "lucide-react";
import type { ReactNode } from "react";
import { isDesktopWeb } from "../../lib/runtime.js";
import { useDesktopAccount } from "./use-desktop-account.js";

export function DesktopAccount({
  children,
}: {
  children: (button: ReactNode, owner: string | null, generation: number) => ReactNode;
}) {
  const t = useTranslations("app");
  const {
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
    retry,
    signIn,
    signOut,
  } = useDesktopAccount();
  const label = user ? user.name : t(offline ? "account.profileOffline" : "account.signIn");

  const button = (
    <button
      className="tool min-w-0"
      title={user?.email ?? label}
      aria-label={user ? t("account.profile", { email: user.email }) : label}
      aria-haspopup="dialog"
      disabled={busy}
      onClick={open}
    >
      {user || offline ? <CircleUserRound /> : <LogIn />}
      <span className="max-w-32 truncate max-sm:sr-only">{label}</span>
    </button>
  );
  return (
    <>
      {children(button, workspace.owner ?? null, workspace.generation)}
      <dialog
        ref={dialog}
        aria-labelledby="account-title"
        className="m-auto w-[min(23rem,90vw)] rounded-2xl border border-line bg-surface p-6 text-center text-ink shadow-xl backdrop:bg-[rgb(21_18_14/24%)]"
        onCancel={(event) => {
          event.preventDefault();
          dismiss();
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget && !(busy && !opening)) {
            const rect = event.currentTarget.getBoundingClientRect();
            if (
              event.clientX < rect.left ||
              event.clientX > rect.right ||
              event.clientY < rect.top ||
              event.clientY > rect.bottom
            ) {
              dismiss();
            }
          }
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
            <p className="mt-3 text-sm text-secondary">
              {t(isDesktopWeb ? "account.tabSession" : "account.temporary")}
            </p>
          )}
          {confirming && <p className="mt-2 text-secondary">{t("account.confirming")}</p>}
          {account.state === "pending" && !confirming && !error && (
            <>
              <p className="mt-2 text-secondary">{t("account.verify")}</p>
              <p className="my-4 rounded-lg bg-hover py-3 font-mono text-2xl font-semibold tracking-widest">
                {account.code.slice(0, 4)}-{account.code.slice(4)}
              </p>
              {isDesktopWeb ? (
                <a
                  className="underline underline-offset-4"
                  href={account.url + "?user_code=" + account.code}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {t("account.openVerification")}
                </a>
              ) : (
                <p className="text-sm text-secondary wrap-anywhere">
                  {t("account.manual", { url: account.url })}
                </p>
              )}
              {account.retrying && <p className="mt-3 text-sm">{t("account.retrying")}</p>}
            </>
          )}
          {offline && <p className="mt-3 text-secondary">{t("account.offline")}</p>}
          {!isDesktopWeb && (user || offline || account.state === "pending") && (
            <p className="mt-3 text-xs/5 text-secondary">{t("account.switchNotice")}</p>
          )}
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
            <button className="py-2 underline underline-offset-4" disabled={busy} onClick={retry}>
              {t("retry")}
            </button>
          )}
          {user && (
            <Button matchField disabled={busy} onClick={dismiss}>
              {t("account.done")}
            </Button>
          )}
          {user || canCancel || offline ? (
            <button
              className="rounded-lg py-2 font-medium hover:bg-hover"
              disabled={busy && !opening}
              onClick={signOut}
            >
              {t(canCancel ? "account.cancel" : "account.signOut")}
            </button>
          ) : (
            !busy &&
            error !== "errors.ACCOUNT_CONFIG" && (
              <Button matchField onClick={signIn}>
                {t(
                  error === "errors.ACCOUNT_STORAGE" || error === "errors.ACCOUNT_CLEANUP"
                    ? "account.retryStorage"
                    : "account.signIn",
                )}
              </Button>
            )
          )}
        </div>
      </dialog>
    </>
  );
}
