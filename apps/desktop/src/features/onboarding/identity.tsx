import { ArrowUpRight, Loader2, LogOut, Monitor, RefreshCw } from "lucide-react";
import { type ReactNode, useEffect } from "react";
import type { DesktopSession } from "../../app/use-desktop-session.js";
import type { AccountInfo } from "../../bindings.gen.js";
import type { Labels, Locale } from "../../i18n/index.js";
import mark from "../../kipivo.svg";

type IdentityControls = Pick<DesktopSession, "busy" | "account" | "cancelLogin"> & {
  viewer: AccountInfo;
  locale: Locale;
  t: Labels;
};

export function AccountNotice({ t, note, failure }: { t: Labels; note: string; failure?: string }) {
  if (failure) {
    return (
      <p role="alert" className="account-notice">
        {failure}
      </p>
    );
  }
  if (!Object.hasOwn(t.accountStatus, note)) return null;
  return (
    <p
      role="status"
      className="account-notice"
      data-success={note === "historyImported" || note === "tasksMoved"}
    >
      {t.accountStatus[note as keyof typeof t.accountStatus]}
    </p>
  );
}

// The initial choice and Account settings use the same device authorization.
// A poll may still hold the request lock when the user presses Cancel.
export function DeviceApproval({
  viewer,
  locale,
  t,
  busy,
  account,
  cancelLogin,
}: IdentityControls) {
  return (
    <div className="device-approval">
      <p>{t.deviceHint}</p>
      <div className="device-code">
        <strong data-test="user-code">{viewer.code}</strong>
        <p>
          {t.expires} · {new Date(viewer.expires).toLocaleTimeString(locale)}
        </p>
      </div>
      <p className="site-address">{viewer.origin}/device</p>
      <div className="buttons">
        <button
          type="button"
          className="secondary"
          data-test="cancel-login"
          onClick={() => void cancelLogin()}
        >
          {t.stopLogin}
        </button>
        <button
          type="button"
          className="primary"
          data-test="visit-login"
          disabled={busy}
          onClick={() => void account("visit")}
        >
          {t.visitSite}
          <ArrowUpRight />
        </button>
      </div>
    </div>
  );
}

type GateProps = IdentityControls & { children: ReactNode; failure?: string };

// Keep the workspace, its keyboard shortcuts, terminal and task subscriptions
// unmounted until the host supplies an identity. An unknown status stays closed.
export function IdentityGate({ children, failure, ...controls }: GateProps) {
  const { viewer, t, busy, account, cancelLogin } = controls;
  const storageIssue = viewer.note === "storage";
  const choosing = viewer.status === "setup" && !storageIssue;
  const waiting = choosing && !!viewer.code;
  useEffect(() => {
    if (!waiting) return;
    const cancel = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.repeat) void cancelLogin();
    };
    window.addEventListener("keydown", cancel);
    return () => window.removeEventListener("keydown", cancel);
  }, [waiting, cancelLogin]);

  if (viewer.status === "local" || viewer.status === "signedIn") return children;
  return (
    <main
      className="identity-screen drag"
      data-test="identity-setup"
      aria-labelledby="identity-title"
    >
      <section className="identity-content">
        <img className="identity-mark" src={mark} alt="" width={72} height={72} />
        <h1 id="identity-title">
          {waiting ? t.waitingLogin : choosing ? t.identityWelcome : t.verifyAccount}
        </h1>
        {waiting ? (
          <DeviceApproval {...controls} />
        ) : choosing ? (
          <>
            <p>{viewer.origin ? t.identityHint : t.accountOff}</p>
            <div className="identity-actions">
              {viewer.origin && (
                <button
                  type="button"
                  className="primary"
                  data-test="signin"
                  disabled={busy}
                  onClick={() => void account("begin")}
                >
                  {t.signInToKipivo}
                  <ArrowUpRight />
                </button>
              )}
              <button
                type="button"
                className={viewer.origin ? "secondary" : "primary"}
                data-test="choose-local"
                disabled={busy}
                onClick={() => void account("local")}
              >
                <Monitor />
                {t.chooseLocal}
              </button>
            </div>
            <p className="identity-caption">
              {viewer.origin ? t.localProfileHint : t.accountDetails}
            </p>
          </>
        ) : (
          <>
            <p>{storageIssue ? t.accountStatus.storage : t.offlineAccount}</p>
            <div className="identity-actions">
              <button
                type="button"
                className="primary"
                data-test="retry-account"
                disabled={busy}
                onClick={() => void account("refresh")}
              >
                <RefreshCw />
                {t.retry}
              </button>
              {viewer.status === "offline" && viewer.origin && !storageIssue && (
                <button
                  type="button"
                  className="secondary"
                  data-test="signout"
                  disabled={busy}
                  onClick={() => void account("signout")}
                >
                  <LogOut />
                  {t.signOut}
                </button>
              )}
            </div>
          </>
        )}
        {busy && !waiting ? (
          <span className="identity-progress" role="status" aria-label={t.working}>
            <Loader2 className="spin" />
          </span>
        ) : (
          <AccountNotice t={t} note={storageIssue ? "" : viewer.note} failure={failure} />
        )}
      </section>
    </main>
  );
}
