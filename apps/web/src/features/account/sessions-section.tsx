import type { ActiveSession } from "@kipivo/contract/api";
import { type AccountError, useLocale, useTranslations } from "@kipivo/i18n/web";
import { isSessionRevocationError } from "@kipivo/rpc/client";
import { LoadingRows, SettingsGroup, SettingsItemRow, Spinner, StatusBanner } from "@kipivo/ui";
import { useState } from "react";
import { api } from "./api.js";
import { summarizeClient } from "./session-utils.js";

interface SessionsSectionProps {
  sessions: ActiveSession[];
  loading: boolean;
  loadError: AccountError | null;
  onRefresh: () => Promise<void>;
  onSignedOut: (warning?: "signOutLocalOnly") => void;
  embedded?: boolean;
}

export function SessionsSection({
  sessions,
  loading,
  loadError,
  onRefresh,
  onSignedOut,
  embedded = false,
}: SessionsSectionProps) {
  const t = useTranslations("common");
  const { locale } = useLocale();
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [revokingOthers, setRevokingOthers] = useState(false);
  const [actionError, setActionError] = useState<AccountError | null>(null);
  const [notice, setNotice] = useState<{ kind: "one" } | { kind: "others"; count: number } | null>(
    null,
  );

  const busy = revokingId !== null || revokingOthers;

  async function revokeSession(sessionId: string) {
    setRevokingId(sessionId);
    setActionError(null);
    setNotice(null);
    try {
      const result = await api.sessions.revoke({ sessionId });
      if (result.current) {
        onSignedOut();
        return;
      }
      setNotice({ kind: "one" });
      await onRefresh();
    } catch (error) {
      if (isSessionRevocationError(error)) {
        onSignedOut("signOutLocalOnly");
      } else setActionError("sessionRevoke");
    } finally {
      setRevokingId(null);
    }
  }

  async function revokeOtherSessions() {
    setRevokingOthers(true);
    setActionError(null);
    setNotice(null);
    try {
      const { count } = await api.sessions.revokeOthers();
      setNotice({ kind: "others", count });
      await onRefresh();
    } catch {
      setActionError("sessionRevoke");
    } finally {
      setRevokingOthers(false);
    }
  }

  const dateFormat = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  const error = actionError ?? loadError;

  if (embedded) {
    return (
      <>
        <SettingsGroup
          title={t("account.sessionsHeading")}
          action={
            sessions.length > 1 ? (
              <button
                type="button"
                className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-secondary underline-offset-4 hover:text-ink hover:underline disabled:opacity-50"
                disabled={busy}
                onClick={() => void revokeOtherSessions()}
              >
                {revokingOthers && <Spinner size={12} />}
                <span>{t("account.revokeOthers")}</span>
              </button>
            ) : undefined
          }
        >
          {loading ? (
            <div className="px-4 py-2">
              <LoadingRows label={t("account.sessionsLoading")} rows={2} withIcon={false} />
            </div>
          ) : sessions.length === 0 ? (
            <div className="px-4 py-3.5 text-[13.5px] text-secondary">
              {t("account.sessionsEmpty")}
            </div>
          ) : (
            sessions.map((item) => {
              const client = summarizeClient(item.userAgent);
              const isRevoking = revokingId === item.id;
              return (
                <SettingsItemRow
                  key={item.id}
                  label={
                    item.current
                      ? t("account.currentSession")
                      : (client ?? t("account.otherSession"))
                  }
                  description={`${t("account.sessionCreated", {
                    date: dateFormat.format(new Date(item.createdAt)),
                  })}${item.ipAddress ? ` · ${item.ipAddress}` : ""}`}
                >
                  <button
                    type="button"
                    className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-line bg-surface px-3 text-xs font-medium text-secondary transition-colors hover:border-destructive/35 hover:bg-destructive/8 hover:text-destructive disabled:opacity-50"
                    disabled={busy}
                    aria-busy={isRevoking || undefined}
                    onClick={() => void revokeSession(item.id)}
                  >
                    {isRevoking && <Spinner size={12} />}
                    <span>{t("account.revokeSession")}</span>
                  </button>
                </SettingsItemRow>
              );
            })
          )}
        </SettingsGroup>

        {error && (
          <StatusBanner tone="error" className="mt-3">
            {t(`error.${error}`)}
          </StatusBanner>
        )}
        {notice && (
          <StatusBanner tone="info" className="mt-3">
            {notice.kind === "one"
              ? t("account.sessionRevoked")
              : t("account.otherSessionsRevoked", { count: notice.count })}
          </StatusBanner>
        )}
      </>
    );
  }

  return (
    <section className="web-card p-5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold tracking-tight">{t("account.sessionsHeading")}</h2>
        {sessions.length > 1 && (
          <button
            type="button"
            className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium underline underline-offset-4 disabled:opacity-50"
            disabled={busy}
            onClick={() => void revokeOtherSessions()}
          >
            {revokingOthers && <Spinner size={12} />}
            <span>{t("account.revokeOthers")}</span>
          </button>
        )}
      </div>
      {loading ? (
        <LoadingRows
          label={t("account.sessionsLoading")}
          rows={2}
          withIcon={false}
          className="mt-4"
        />
      ) : sessions.length === 0 ? (
        <p className="mt-4 text-sm text-secondary">{t("account.sessionsEmpty")}</p>
      ) : (
        <ul className="mt-4 grid gap-3">
          {sessions.map((item) => {
            const client = summarizeClient(item.userAgent);
            const isRevoking = revokingId === item.id;
            return (
              <li
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line px-3.5 py-2.5 text-sm"
              >
                <div className="min-w-0">
                  <p className="font-medium wrap-anywhere">
                    {item.current
                      ? t("account.currentSession")
                      : (client ?? t("account.otherSession"))}
                  </p>
                  <p className="text-xs text-secondary tabular-nums wrap-anywhere">
                    {t("account.sessionCreated", {
                      date: dateFormat.format(new Date(item.createdAt)),
                    })}
                    {item.ipAddress ? ` · ${item.ipAddress}` : ""}
                  </p>
                </div>
                <button
                  type="button"
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-secondary transition-colors hover:bg-hover hover:text-destructive disabled:opacity-50"
                  disabled={busy}
                  aria-busy={isRevoking || undefined}
                  onClick={() => void revokeSession(item.id)}
                >
                  {isRevoking && <Spinner size={12} />}
                  <span>{t("account.revokeSession")}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {error && (
        <StatusBanner tone="error" className="mt-3">
          {t(`error.${error}`)}
        </StatusBanner>
      )}
      {notice && (
        <StatusBanner tone="info" className="mt-3">
          {notice.kind === "one"
            ? t("account.sessionRevoked")
            : t("account.otherSessionsRevoked", { count: notice.count })}
        </StatusBanner>
      )}
    </section>
  );
}
