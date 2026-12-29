import { ArrowUpRight, CircleUserRound, LogOut, RefreshCw, ShieldCheck } from "lucide-react";
import type { Workspace } from "../../app/controller.js";
import type { AccountInfo } from "../../bindings.gen.js";
import { AccountNotice, DeviceApproval } from "../onboarding/identity.js";
import { InfoTip, SettingsGroup, SettingsRow } from "./settings-group.js";
import { WebSearchSettings } from "./settings-web-search.js";

type TransferControls = Pick<Workspace, "busy" | "account" | "t"> & {
  viewer: Pick<AccountInfo, "status" | "hasLocalHistory" | "hasLocalTasks">;
};

export function LocalTransfers({ viewer, busy, account, t }: TransferControls) {
  if (viewer.status !== "signedIn" || (!viewer.hasLocalHistory && !viewer.hasLocalTasks)) {
    return null;
  }
  return (
    <SettingsGroup title={t.localTransfers}>
      {viewer.hasLocalHistory && (
        <SettingsRow label={t.copyLocalHistory} description={t.copyLocalHistoryHint}>
          <button
            type="button"
            className="secondary"
            data-test="import-history"
            disabled={busy}
            onClick={() => void account("importHistory")}
          >
            {t.copyHistoryAction}
          </button>
        </SettingsRow>
      )}
      {viewer.hasLocalTasks && (
        <SettingsRow label={t.moveLocalTasks} description={t.moveLocalTasksHint}>
          <button
            type="button"
            className="secondary"
            data-test="move-tasks"
            disabled={busy}
            onClick={() => void account("moveTasks")}
          >
            {t.moveTasksAction}
          </button>
        </SettingsRow>
      )}
    </SettingsGroup>
  );
}

export function Account({ app }: { app: Workspace }) {
  const {
    t,
    state: { account: a },
    busy,
  } = app;
  const signedIn = a.status === "signedIn";

  return (
    <div className="settings-sections account-section">
      <AccountNotice t={t} note={a.note} failure={app.failure} />
      {a.code ? (
        <SettingsGroup title={t.waitingLogin}>
          <div className="settings-block">
            <DeviceApproval
              viewer={a}
              locale={app.locale}
              t={t}
              busy={busy}
              account={app.account}
              cancelLogin={app.cancelLogin}
            />
          </div>
        </SettingsGroup>
      ) : (
        <>
          <SettingsGroup
            title={
              <span className="group-title-with-tip">
                <span>{t.sectionDetails}</span>
                <InfoTip text={t.accountDetails} />
              </span>
            }
            action={
              <span className="cap-pill">
                <ShieldCheck />
                {t.isolatedBadge}
              </span>
            }
          >
            <SettingsRow label={t.account} description={!a.origin ? t.accountOff : undefined}>
              <span className="viewer-chip">
                <CircleUserRound />
                <strong data-test="viewer">
                  {signedIn ? a.name || t.signedIn : t.localProfile}
                </strong>
              </span>
              {(!!a.origin || a.note === "storage") && (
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
            {!signedIn && !!a.origin && (
              <SettingsRow label={t.signInToKipivo} description={t.linkAccountHint}>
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
            )}
          </SettingsGroup>

          <LocalTransfers viewer={a} t={t} busy={busy} account={app.account} />

          {!!a.origin && signedIn && (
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

          {!!a.origin && signedIn && (
            <SettingsGroup title={t.sectionSystem}>
              <SettingsRow label={a.email ? `${t.signedIn} · ${a.email}` : t.signedIn}>
                <button
                  type="button"
                  className="secondary"
                  data-test="signout"
                  disabled={busy}
                  onClick={() => void app.account("signout")}
                >
                  <LogOut />
                  {t.signOut}
                </button>
              </SettingsRow>
            </SettingsGroup>
          )}
        </>
      )}
    </div>
  );
}
