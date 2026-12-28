import type { ActiveSession } from "@kipivo/contract/api";
import { type AccountError, useLocale, useTranslations } from "@kipivo/i18n/web";
import { isSessionRevocationError } from "@kipivo/rpc/client";
import { Badge, EmptyState, LoadingRows, Spinner, StatusBanner } from "@kipivo/ui";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { api } from "../account/api.js";
import { isDesktopSession, summarizeClient } from "../account/session-utils.js";

type SessionFilter = "all" | "desktop" | "browsers";

interface ConsoleSessionsPanelProps {
  sessions: ActiveSession[];
  loading: boolean;
  loadError: AccountError | null;
  onRefresh: () => Promise<void>;
  onSignedOut: (warning?: "signOutLocalOnly") => void;
}

export function ConsoleSessionsPanel({
  sessions,
  loading,
  loadError,
  onRefresh,
  onSignedOut,
}: ConsoleSessionsPanelProps) {
  const t = useTranslations("common");
  const { locale } = useLocale();
  const [filter, setFilter] = useState<SessionFilter>("all");
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [revokingOthers, setRevokingOthers] = useState(false);
  const [actionError, setActionError] = useState<AccountError | null>(null);
  const [notice, setNotice] = useState<{ kind: "one" } | { kind: "others"; count: number } | null>(
    null,
  );

  const busy = revokingId !== null || revokingOthers;
  const desktopSessions = sessions.filter((item) => isDesktopSession(item.userAgent));
  const browserSessions = sessions.filter((item) => !isDesktopSession(item.userAgent));
  const filteredSessions =
    filter === "desktop" ? desktopSessions : filter === "browsers" ? browserSessions : sessions;

  const dateFormat = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  });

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
      } else {
        setActionError("sessionRevoke");
      }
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

  const error = actionError ?? loadError;

  const filters: readonly { id: SessionFilter; label: string; count: number }[] = [
    { id: "all", label: t("console.filterAll"), count: sessions.length },
    { id: "desktop", label: t("console.filterDesktop"), count: desktopSessions.length },
    { id: "browsers", label: t("console.filterBrowsers"), count: browserSessions.length },
  ];

  return (
    <section className="web-card min-w-0 overflow-hidden">
      {/* Header toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-4 sm:px-6">
        <h2 className="text-base font-semibold tracking-[-0.015em] text-ink">
          {t("account.sessionsHeading")}
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn-ghost-sm disabled:opacity-50"
            disabled={busy || loading}
            onClick={() => void onRefresh()}
          >
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className={loading ? "animate-spin" : undefined}
            >
              <path d="M21 12a9 9 0 1 1-2.64-6.36L21 8" />
              <path d="M21 3v5h-5" />
            </svg>
            <span>{t("console.refreshSessions")}</span>
          </button>
          {sessions.length > 1 && (
            <button
              type="button"
              className="btn-ghost-sm text-ink underline-offset-4 hover:underline disabled:opacity-50"
              disabled={busy}
              onClick={() => void revokeOtherSessions()}
            >
              {revokingOthers && <Spinner size={12} />}
              <span>{t("account.revokeOthers")}</span>
            </button>
          )}
        </div>
      </div>

      {/* Filter bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-canvas/50 px-5 py-2.5 sm:px-6">
        <div
          role="group"
          aria-label={t("console.filterLabel")}
          className="inline-flex flex-wrap items-center gap-1"
        >
          {filters.map((item) => {
            const active = filter === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter(item.id)}
                className={`inline-flex h-7.5 cursor-pointer items-center gap-1.5 rounded-full px-3 text-xs font-medium outline-none transition-colors focus-visible:shadow-[inset_0_0_0_1px_var(--color-border)] ${
                  active ? "bg-ink text-canvas" : "text-secondary hover:bg-hover hover:text-ink"
                }`}
              >
                <span>{item.label}</span>
                <span
                  className={`font-mono text-[11px] tabular-nums ${
                    active ? "opacity-80" : "text-secondary"
                  }`}
                >
                  {item.count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Feedback banners */}
      {(error || notice) && (
        <div className="grid gap-2 border-b border-line px-5 py-3 sm:px-6">
          {error && <StatusBanner tone="error">{t(`error.${error}`)}</StatusBanner>}
          {notice && (
            <StatusBanner tone="info">
              {notice.kind === "one"
                ? t("account.sessionRevoked")
                : t("account.otherSessionsRevoked", { count: notice.count })}
            </StatusBanner>
          )}
        </div>
      )}

      {/* Session rows */}
      {loading ? (
        <LoadingRows label={t("account.sessionsLoading")} rows={3} className="px-5 sm:px-6" />
      ) : filteredSessions.length === 0 ? (
        <div className="px-5 py-10 sm:px-6">
          {filter === "desktop" ? (
            <EmptyState
              bare
              icon={
                <svg
                  width="20"
                  height="20"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <rect x="3" y="4" width="18" height="12" rx="2" />
                  <path d="M8 20h8m-4-4v4" />
                </svg>
              }
              title={t("console.emptyDesktopTitle")}
              text={t("console.emptyDesktopBody")}
              action={
                <Link to="/device" className="btn-pill-sm">
                  {t("console.connectDesktop")}
                </Link>
              }
            />
          ) : (
            <EmptyState
              bare
              icon={false}
              title={
                filter === "browsers" ? t("console.emptyBrowsers") : t("account.sessionsEmpty")
              }
            />
          )}
        </div>
      ) : (
        <ul className="divide-y divide-line">
          {filteredSessions.map((item) => {
            const desktop = isDesktopSession(item.userAgent);
            const client = summarizeClient(item.userAgent);
            const label = item.current
              ? t("account.currentSession")
              : (client ?? t("account.otherSession"));
            const isRevoking = revokingId === item.id;
            return (
              <li
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 transition-colors hover:bg-hover/60 sm:px-6"
              >
                <div className="flex min-w-0 flex-1 items-start gap-3">
                  <span
                    aria-hidden="true"
                    className={`mt-0.5 grid size-9 shrink-0 place-items-center rounded-xl border border-line bg-canvas ${
                      desktop ? "text-emerald-600 dark:text-emerald-400" : "text-secondary"
                    }`}
                  >
                    {desktop ? (
                      <svg
                        width="16"
                        height="16"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <rect x="3" y="4" width="18" height="12" rx="2" />
                        <path d="M8 20h8m-4-4v4" />
                      </svg>
                    ) : (
                      <svg
                        width="16"
                        height="16"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <circle cx="12" cy="12" r="9" />
                        <path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
                      </svg>
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-sm font-medium text-ink wrap-anywhere">{label}</p>
                      {item.current && (
                        <Badge tone="danger" className="rounded-full">
                          {t("console.badgeCurrent")}
                        </Badge>
                      )}
                      {desktop && (
                        <Badge tone="success" className="rounded-full">
                          {t("console.badgeDesktop")}
                        </Badge>
                      )}
                    </div>
                    <p className="mt-0.5 text-xs text-secondary tabular-nums wrap-anywhere">
                      {t("account.sessionCreated", {
                        date: dateFormat.format(new Date(item.createdAt)),
                      })}
                      {item.ipAddress ? ` · ${item.ipAddress}` : ""}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-transparent px-2.5 py-1.5 text-xs font-medium text-secondary outline-none transition-colors hover:border-line hover:bg-surface hover:text-destructive focus-visible:border-ink/25 focus-visible:bg-surface disabled:opacity-50"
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

      {/* Subtle onboarding hint when viewing all sessions and no desktop is connected yet */}
      {!loading && filter === "all" && desktopSessions.length === 0 && sessions.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-canvas/40 px-5 py-3.5 text-xs text-secondary sm:px-6">
          <span>{t("console.emptyDesktopTitle")}</span>
          <Link to="/device" className="font-medium text-ink underline-offset-4 hover:underline">
            {t("console.connectDesktop")}
          </Link>
        </div>
      )}
    </section>
  );
}
