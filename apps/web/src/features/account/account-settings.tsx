import { authClient } from "@kipivo/auth/client";
import type { ActiveSession, AuthCapabilities, Viewer } from "@kipivo/contract/api";
import { type AccountError, useTranslations } from "@kipivo/i18n/web";
import { Button, KipivoIcon } from "@kipivo/ui";
import { useCallback, useEffect, useState } from "react";
import { api, callbackErrorKey } from "./api.js";
import { LinkedAccountsSection, type LinkedAccount } from "./linked-accounts-section.js";
import { PasswordSection } from "./password-section.js";
import { ProfileSection } from "./profile-section.js";
import { SessionsSection } from "./sessions-section.js";

interface AccountSettingsProps {
  viewer: Viewer;
  capabilities: AuthCapabilities;
  callbackError?: string;
  verified?: boolean;
  onViewerChange: (viewer: Viewer) => void;
  onSignedOut: (warning?: "signOutLocalOnly") => void;
}

export function AccountSettings({
  viewer,
  capabilities,
  callbackError,
  verified,
  onViewerChange,
  onSignedOut,
}: AccountSettingsProps) {
  const t = useTranslations("common");
  const [signingOut, setSigningOut] = useState(false);
  const [topError, setTopError] = useState<AccountError | null>(() =>
    callbackErrorKey(callbackError),
  );
  const [verifyPending, setVerifyPending] = useState(false);
  const [verifySent, setVerifySent] = useState(false);

  const [accounts, setAccounts] = useState<LinkedAccount[]>([]);
  const [sessions, setSessions] = useState<ActiveSession[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [sessionsError, setSessionsError] = useState<AccountError | null>(null);

  useEffect(() => {
    setTopError(callbackErrorKey(callbackError));
  }, [callbackError]);

  const loadAccounts = useCallback(async () => {
    try {
      const result = await authClient.listAccounts();
      if (result.data) {
        setAccounts(
          result.data.map((item) => ({
            id: item.id,
            providerId: item.providerId,
            accountId: item.accountId,
          })),
        );
      }
    } catch {
      // Keep the current list if the background refresh fails.
    }
  }, []);

  const loadSessions = useCallback(async () => {
    setSessionsLoading(true);
    setSessionsError(null);
    try {
      const list = await api.sessions.list();
      setSessions(list);
    } catch {
      setSessionsError("sessionsLoad");
    } finally {
      setSessionsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAccounts();
    void loadSessions();
  }, [loadAccounts, loadSessions]);

  async function refreshViewer() {
    const current = await api.me();
    if (current) onViewerChange(current);
    else onSignedOut();
  }

  async function signOut() {
    setSigningOut(true);
    setTopError(null);
    try {
      const result = await authClient.signOut();
      if (result.error?.code === "SESSION_REVOCATION_FAILED") onSignedOut("signOutLocalOnly");
      else if (result.data?.success !== true) setTopError("signOut");
      else onSignedOut();
    } catch {
      setTopError("unavailable");
    } finally {
      setSigningOut(false);
    }
  }

  async function resendVerification() {
    setVerifyPending(true);
    setTopError(null);
    setVerifySent(false);
    try {
      const result = await authClient.sendVerificationEmail({
        email: viewer.email,
        callbackURL: "/login?verified=1",
      });
      if (result.error) {
        setTopError(result.error.status === 429 ? "tooManyAttempts" : "verifySend");
        return;
      }
      setVerifySent(true);
    } catch {
      setTopError("unavailable");
    } finally {
      setVerifyPending(false);
    }
  }

  return (
    <div className="grid w-full min-w-0 max-w-[32rem] gap-5">
      <section className="web-card p-6 text-center sm:p-8">
        <div className="mx-auto grid size-13 place-items-center rounded-2xl border border-line bg-canvas shadow-[0_1px_2px_rgba(0,0,0,0.06)]">
          <KipivoIcon size={32} />
        </div>
        <h1 className="mt-4 text-[1.75rem] leading-tight font-semibold tracking-[-0.03em] text-balance wrap-anywhere">
          {t("welcome", { name: viewer.name })}
        </h1>
        <p className="mt-1.5 text-sm text-secondary wrap-anywhere">{viewer.email}</p>
        <p className="mt-2.5 inline-flex items-center gap-1.5 rounded-full border border-line bg-canvas px-3 py-1 text-xs font-medium text-secondary">
          <span
            className={`size-1.5 rounded-full ${viewer.emailVerified ? "bg-emerald-500" : "bg-amber-500"}`}
            aria-hidden="true"
          />
          {viewer.emailVerified ? t("auth.emailVerified") : t("auth.emailUnverified")}
        </p>
        {verified && viewer.emailVerified && (
          <p role="status" className="mt-2 text-sm text-secondary">
            {t("auth.verifySuccess")}
          </p>
        )}
        {!viewer.emailVerified && capabilities.email && (
          <div className="mt-3">
            <button
              type="button"
              className="cursor-pointer text-sm font-medium underline underline-offset-4 disabled:opacity-50"
              disabled={verifyPending}
              onClick={() => void resendVerification()}
            >
              {t("auth.resendVerification")}
            </button>
            {verifySent && (
              <p role="status" className="mt-2 text-sm text-secondary">
                {t("auth.verificationSent")}
              </p>
            )}
          </div>
        )}
        <div className="mt-5 flex justify-center">
          <Button
            className="px-5 text-sm"
            loading={signingOut}
            disabled={signingOut}
            onClick={() => void signOut()}
          >
            {t("signOut")}
          </Button>
        </div>
        {topError && (
          <p role="alert" className="mt-3 text-sm text-destructive">
            {t(`error.${topError}`)}
          </p>
        )}
      </section>

      <ProfileSection initialName={viewer.name} onSaved={refreshViewer} />

      <PasswordSection
        hasPassword={viewer.hasPassword}
        onPasswordSet={() => Promise.all([refreshViewer(), loadAccounts()]).then(() => undefined)}
        onSessionsRevoked={loadSessions}
      />

      <LinkedAccountsSection
        accounts={accounts}
        providers={capabilities.providers}
        onUnlinked={() => Promise.all([loadAccounts(), refreshViewer()]).then(() => undefined)}
      />

      <SessionsSection
        sessions={sessions}
        loading={sessionsLoading}
        loadError={sessionsError}
        onRefresh={loadSessions}
        onSignedOut={onSignedOut}
      />
    </div>
  );
}
