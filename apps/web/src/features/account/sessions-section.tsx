import type { ActiveSession } from "@kipivo/contract/api";
import { type AccountError, useLocale, useTranslations } from "@kipivo/i18n/web";
import { ORPCError } from "@orpc/client";
import { useState } from "react";
import { api } from "./api.js";

function summarizeClient(userAgent: string | null) {
  const cleaned = userAgent?.trim();
  if (!cleaned) return null;
  if (/^Kipivo-Desktop\/\S+$/i.test(cleaned)) return "Kipivo Desktop";
  return cleaned.length > 64 ? cleaned.slice(0, 61) + "…" : cleaned;
}

interface SessionsSectionProps {
  sessions: ActiveSession[];
  loading: boolean;
  loadError: AccountError | null;
  onRefresh: () => Promise<void>;
  onSignedOut: (warning?: "signOutLocalOnly") => void;
}

export function SessionsSection({
  sessions,
  loading,
  loadError,
  onRefresh,
  onSignedOut,
}: SessionsSectionProps) {
  const t = useTranslations("common");
  const { locale } = useLocale();
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<AccountError | null>(null);
  const [notice, setNotice] = useState<{ kind: "one" } | { kind: "others"; count: number } | null>(
    null,
  );

  async function revokeSession(sessionId: string) {
    setBusy(true);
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
      if (error instanceof ORPCError && error.code === "SESSION_REVOCATION_FAILED") {
        onSignedOut("signOutLocalOnly");
      } else setActionError("sessionRevoke");
    } finally {
      setBusy(false);
    }
  }

  async function revokeOtherSessions() {
    setBusy(true);
    setActionError(null);
    setNotice(null);
    try {
      const { count } = await api.sessions.revokeOthers();
      setNotice({ kind: "others", count });
      await onRefresh();
    } catch {
      setActionError("sessionRevoke");
    } finally {
      setBusy(false);
    }
  }

  const dateFormat = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  const error = actionError ?? loadError;

  return (
    <section className="rounded-2xl border border-line bg-surface p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{t("account.sessionsHeading")}</h2>
        {sessions.length > 1 && (
          <button
            type="button"
            className="cursor-pointer text-xs font-medium underline underline-offset-4 disabled:opacity-50"
            disabled={busy}
            onClick={() => void revokeOtherSessions()}
          >
            {t("account.revokeOthers")}
          </button>
        )}
      </div>
      {loading ? (
        <p role="status" className="mt-4 text-sm text-secondary">
          {t("account.sessionsLoading")}
        </p>
      ) : sessions.length === 0 ? (
        <p className="mt-4 text-sm text-secondary">{t("account.sessionsEmpty")}</p>
      ) : (
        <ul className="mt-4 grid gap-3">
          {sessions.map((item) => {
            const client = summarizeClient(item.userAgent);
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
                  <p className="text-xs text-secondary wrap-anywhere">
                    {t("account.sessionCreated", {
                      date: dateFormat.format(new Date(item.createdAt)),
                    })}
                    {item.ipAddress ? ` · ${item.ipAddress}` : ""}
                  </p>
                </div>
                <button
                  type="button"
                  className="cursor-pointer rounded-lg px-2.5 py-1.5 text-xs font-medium hover:bg-hover disabled:opacity-50"
                  disabled={busy}
                  onClick={() => void revokeSession(item.id)}
                >
                  {t("account.revokeSession")}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {error && (
        <p role="alert" className="mt-3 text-sm text-accent">
          {t(`error.${error}`)}
        </p>
      )}
      {notice && (
        <p role="status" className="mt-3 text-sm text-secondary">
          {notice.kind === "one"
            ? t("account.sessionRevoked")
            : t("account.otherSessionsRevoked", { count: notice.count })}
        </p>
      )}
    </section>
  );
}
