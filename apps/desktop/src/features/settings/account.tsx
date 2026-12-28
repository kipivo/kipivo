import { ArrowUpRight, CircleUserRound, LogOut, RefreshCw, ShieldCheck } from "lucide-react";
import type { Workspace } from "../../app/controller.js";
import { InfoTip, SettingsGroup, SettingsRow } from "./settings-group.js";
import { WebSearchSettings } from "./settings-web-search.js";

export function Account({ app }: { app: Workspace }) {
  const {
    t,
    state: { account: a },
    busy,
  } = app;
  const message = t.accountStatus[a.note as keyof typeof t.accountStatus];

  return (
    <div className="settings-sections account-section">
      {a.code ? (
        <SettingsGroup
          title={
            <span className="group-title-with-tip">
              <span>{t.waitingLogin}</span>
              <InfoTip text={t.deviceHint} />
            </span>
          }
        >
          <div className="settings-block">
            <div className="device-code">
              <strong data-test="user-code">{a.code}</strong>
              <p>
                {t.expires} · {new Date(a.expires).toLocaleTimeString(app.locale)}
              </p>
            </div>
          </div>
          <SettingsRow label={t.accountService} description={`${a.origin}/device`}>
            <button
              type="button"
              className="secondary"
              data-test="cancel-login"
              onClick={() => void app.cancelLogin()}
            >
              {t.stopLogin}
            </button>
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => void app.account("visit")}
            >
              {t.visitSite}
              <ArrowUpRight />
            </button>
          </SettingsRow>
        </SettingsGroup>
      ) : (
        <>
          <SettingsGroup
            title={
              <span className="group-title-with-tip">
                <span>{t.sectionDetails}</span>
                <InfoTip
                  text={
                    !a.origin
                      ? t.accountOff
                      : a.status === "offline"
                        ? t.offlineAccount
                        : t.accountDetails
                  }
                />
              </span>
            }
            action={
              <span className="cap-pill">
                <ShieldCheck />
                {t.isolatedBadge}
              </span>
            }
          >
            <SettingsRow
              label={t.account}
              description={
                !a.origin ? t.accountOff : a.status === "offline" ? t.offlineAccount : undefined
              }
            >
              <span className="viewer-chip">
                <CircleUserRound />
                <strong data-test="viewer">
                  {a.status === "signedIn"
                    ? a.name || t.signedIn
                    : a.status === "guest"
                      ? t.guest
                      : t.account}
                </strong>
              </span>
              {!!a.origin && (
                <button
                  type="button"
                  className="icon"
                  disabled={busy}
                  aria-label={t.refresh}
                  title={t.refresh}
                  onClick={() => void app.account("refresh")}
                >
                  <RefreshCw />
                </button>
              )}
            </SettingsRow>

            {a.email && (
              <SettingsRow label={t.emailLabel}>
                <span className="row-value">{a.email}</span>
              </SettingsRow>
            )}

            {!!a.origin && (
              <SettingsRow label={t.accountService}>
                <span className="row-value mono-value">{a.origin}</span>
              </SettingsRow>
            )}
          </SettingsGroup>

          {!!a.origin && a.status === "signedIn" && (
            <SettingsGroup
              title={
                <span className="group-title-with-tip">
                  <span>{t.sectionSecurity}</span>
                  <InfoTip text={t.webSecurityHint} />
                </span>
              }
            >
              <SettingsRow label={t.manageWebAccount}>
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => app.openAccountPortal("security")}
                >
                  {t.openWebPortal}
                  <ArrowUpRight />
                </button>
              </SettingsRow>
            </SettingsGroup>
          )}

          <WebSearchSettings app={app} />

          {!!a.origin && (
            <SettingsGroup title={t.sectionSystem}>
              {a.status === "guest" ? (
                <SettingsRow label={t.guest}>
                  <button
                    type="button"
                    className="primary"
                    data-test="signin"
                    disabled={busy}
                    onClick={() => void app.account("begin")}
                  >
                    {t.signIn}
                    <ArrowUpRight />
                  </button>
                </SettingsRow>
              ) : (
                <SettingsRow label={a.email ? `${t.signedIn} · ${a.email}` : t.signedIn}>
                  <button
                    type="button"
                    className="secondary"
                    data-test="signout"
                    disabled={busy || (a.note === "storage" && a.status === "offline")}
                    onClick={() => void app.account("signout")}
                  >
                    <LogOut />
                    {t.signOut}
                  </button>
                </SettingsRow>
              )}
            </SettingsGroup>
          )}
        </>
      )}

      {message && (
        <p role="status" className="warning">
          {message}
        </p>
      )}
    </div>
  );
}
