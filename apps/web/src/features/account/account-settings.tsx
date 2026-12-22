import { authClient } from "@kipivo/auth/client";
import type { ActiveSession, AuthCapabilities, SocialProvider, Viewer } from "@kipivo/contract/api";
import { type AccountError, useLocale, useTranslations } from "@kipivo/i18n/web";
import { Button, KipivoIcon, TextField } from "@kipivo/ui";
import { ORPCError } from "@orpc/client";
import { useCallback, useEffect, useState, type SubmitEvent } from "react";
import { api, callbackErrorKey, providerLabelKey } from "./api.js";

interface LinkedAccount {
  id: string;
  providerId: string;
  accountId: string;
}

interface AccountSettingsProps {
  viewer: Viewer;
  capabilities: AuthCapabilities;
  callbackError?: string;
  verified?: boolean;
  onViewerChange: (viewer: Viewer) => void;
  onSignedOut: (warning?: "signOutLocalOnly") => void;
}

function summarizeClient(userAgent: string | null) {
  const cleaned = userAgent?.trim();
  if (!cleaned) return null;
  if (/^Kipivo-Desktop\/\S+$/i.test(cleaned)) return "Kipivo Desktop";
  return cleaned.length > 64 ? cleaned.slice(0, 61) + "…" : cleaned;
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
  const { locale } = useLocale();
  const [signingOut, setSigningOut] = useState(false);
  const [topError, setTopError] = useState<AccountError | null>(() =>
    callbackErrorKey(callbackError),
  );
  const [verifyPending, setVerifyPending] = useState(false);
  const [verifySent, setVerifySent] = useState(false);

  const [name, setName] = useState(viewer.name);
  const [nameError, setNameError] = useState<string>();
  const [profilePending, setProfilePending] = useState(false);
  const [profileSaved, setProfileSaved] = useState(false);
  const [profileError, setProfileError] = useState<AccountError | null>(null);

  const [passwordPending, setPasswordPending] = useState(false);
  const [passwordNotice, setPasswordNotice] = useState<"updated" | "set" | null>(null);
  const [passwordError, setPasswordError] = useState<AccountError | null>(null);
  const [passwordFieldError, setPasswordFieldError] = useState<{
    field: "currentPassword" | "newPassword";
    message: "passwordRequired" | "passwordShort";
  } | null>(null);

  const [accounts, setAccounts] = useState<LinkedAccount[]>([]);
  const [accountsBusy, setAccountsBusy] = useState(false);
  const [accountsError, setAccountsError] = useState<AccountError | null>(null);
  const [accountsNotice, setAccountsNotice] = useState(false);

  const [sessions, setSessions] = useState<ActiveSession[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [sessionsBusy, setSessionsBusy] = useState(false);
  const [sessionsError, setSessionsError] = useState<AccountError | null>(null);
  const [sessionsNotice, setSessionsNotice] = useState<
    { kind: "one" } | { kind: "others"; count: number } | null
  >(null);

  useEffect(() => {
    setName(viewer.name);
  }, [viewer.name]);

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
        callbackURL: "/?verified=1",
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

  async function saveProfile(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setNameError(t("validation.nameRequired"));
      return;
    }
    setNameError(undefined);
    setProfilePending(true);
    setProfileError(null);
    setProfileSaved(false);
    try {
      const result = await authClient.updateUser({ name: trimmed });
      if (result.error) {
        setProfileError(result.error.status >= 500 ? "unavailable" : "profileUpdate");
        return;
      }
      await refreshViewer();
      setProfileSaved(true);
    } catch {
      setProfileError("unavailable");
    } finally {
      setProfilePending(false);
    }
  }

  async function submitPassword(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const currentPassword = String(fields.get("currentPassword") ?? "");
    const newPassword = String(fields.get("newPassword") ?? "");
    const revokeOtherSessions = fields.get("revokeOtherSessions") === "on";

    if (viewer.hasPassword && !currentPassword) {
      setPasswordFieldError({ field: "currentPassword", message: "passwordRequired" });
      return;
    }
    if (!newPassword) {
      setPasswordFieldError({ field: "newPassword", message: "passwordRequired" });
      return;
    }
    if (newPassword.length < 8) {
      setPasswordFieldError({ field: "newPassword", message: "passwordShort" });
      return;
    }

    setPasswordFieldError(null);
    setPasswordPending(true);
    setPasswordError(null);
    setPasswordNotice(null);
    try {
      if (viewer.hasPassword) {
        const result = await authClient.changePassword({
          currentPassword,
          newPassword,
          revokeOtherSessions,
        });
        if (result.error) {
          if (result.error.status >= 500) setPasswordError("unavailable");
          else if (result.error.status === 429) setPasswordError("tooManyAttempts");
          else if (result.error.code === "INVALID_PASSWORD") setPasswordError("invalidPassword");
          else setPasswordError("passwordChange");
          return;
        }
        form.reset();
        setPasswordNotice("updated");
        if (revokeOtherSessions) await loadSessions();
      } else {
        await api.account.setPassword({ newPassword });
        form.reset();
        setPasswordNotice("set");
        await Promise.all([refreshViewer(), loadAccounts()]);
      }
    } catch {
      setPasswordError(viewer.hasPassword ? "unavailable" : "passwordSet");
    } finally {
      setPasswordPending(false);
    }
  }

  async function linkProvider(provider: SocialProvider) {
    setAccountsBusy(true);
    setAccountsError(null);
    setAccountsNotice(false);
    try {
      const result = await authClient.linkSocial({
        provider,
        callbackURL: "/",
        errorCallbackURL: "/",
      });
      if (result.error) setAccountsError("accountLink");
    } catch {
      setAccountsError("unavailable");
    } finally {
      setAccountsBusy(false);
    }
  }

  async function unlink(accountId: string) {
    setAccountsBusy(true);
    setAccountsError(null);
    setAccountsNotice(false);
    try {
      const result = await authClient.unlinkAccount({ accountId });
      if (result.error) {
        if (result.error.code === "SESSION_NOT_FRESH") setAccountsError("sessionNotFresh");
        else if (result.error.code === "FAILED_TO_UNLINK_LAST_ACCOUNT") {
          setAccountsError("lastAccount");
        } else {
          setAccountsError("accountUnlink");
        }
        return;
      }
      setAccountsNotice(true);
      await Promise.all([loadAccounts(), refreshViewer()]);
    } catch {
      setAccountsError("unavailable");
    } finally {
      setAccountsBusy(false);
    }
  }

  async function revokeSession(sessionId: string) {
    setSessionsBusy(true);
    setSessionsError(null);
    setSessionsNotice(null);
    try {
      const result = await api.sessions.revoke({ sessionId });
      if (result.current) {
        onSignedOut();
        return;
      }
      setSessionsNotice({ kind: "one" });
      await loadSessions();
    } catch (error) {
      if (error instanceof ORPCError && error.code === "SESSION_REVOCATION_FAILED") {
        onSignedOut("signOutLocalOnly");
      } else setSessionsError("sessionRevoke");
    } finally {
      setSessionsBusy(false);
    }
  }

  async function revokeOtherSessions() {
    setSessionsBusy(true);
    setSessionsError(null);
    setSessionsNotice(null);
    try {
      const { count } = await api.sessions.revokeOthers();
      setSessionsNotice({ kind: "others", count });
      await loadSessions();
    } catch {
      setSessionsError("sessionRevoke");
    } finally {
      setSessionsBusy(false);
    }
  }

  const linkedProviders = new Set(accounts.map((item) => item.providerId));
  const linkableProviders = capabilities.providers.filter(
    (provider) => !linkedProviders.has(provider),
  );
  const dateFormat = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  });

  return (
    <div className="grid w-full min-w-0 max-w-[30rem] gap-6">
      <section className="text-center">
        <KipivoIcon size={72} className="mx-auto" />
        <h1 className="mt-4 text-[1.875rem] leading-tight font-semibold tracking-tight text-balance wrap-anywhere">
          {t("welcome", { name: viewer.name })}
        </h1>
        <p className="mt-2 text-sm text-secondary wrap-anywhere">{viewer.email}</p>
        <p className="mt-2 text-xs font-medium text-secondary">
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
          <p role="alert" className="mt-3 text-sm text-accent">
            {t(`error.${topError}`)}
          </p>
        )}
      </section>

      <section className="rounded-2xl border border-line bg-surface p-5">
        <h2 className="text-base font-semibold">{t("account.profileHeading")}</h2>
        <form method="post" noValidate className="mt-4 grid gap-4" onSubmit={saveProfile}>
          <TextField
            name="profileName"
            label={t("name")}
            value={name}
            maxLength={80}
            required
            disabled={profilePending}
            error={nameError}
            onChange={(event) => {
              setName(event.target.value);
              setNameError(undefined);
              setProfileSaved(false);
            }}
          />
          {profileError && (
            <p role="alert" className="text-sm text-accent">
              {t(`error.${profileError}`)}
            </p>
          )}
          {profileSaved && (
            <p role="status" className="text-sm text-secondary">
              {t("account.profileSaved")}
            </p>
          )}
          <Button
            type="submit"
            className="text-sm"
            loading={profilePending}
            disabled={profilePending}
            matchField
          >
            {t("account.saveProfile")}
          </Button>
        </form>
      </section>

      <section className="rounded-2xl border border-line bg-surface p-5">
        <h2 className="text-base font-semibold">{t("account.passwordHeading")}</h2>
        {!viewer.hasPassword && (
          <p className="mt-2 text-sm text-secondary">{t("account.setPasswordHint")}</p>
        )}
        <form method="post" noValidate className="mt-4 grid gap-4" onSubmit={submitPassword}>
          {viewer.hasPassword && (
            <TextField
              name="currentPassword"
              label={t("auth.currentPassword")}
              type="password"
              autoComplete="current-password"
              maxLength={128}
              required
              disabled={passwordPending}
              error={
                passwordFieldError?.field === "currentPassword"
                  ? t(`validation.${passwordFieldError.message}`)
                  : undefined
              }
              onChange={() => {
                if (passwordFieldError?.field === "currentPassword") setPasswordFieldError(null);
              }}
            />
          )}
          <TextField
            name="newPassword"
            label={t("auth.newPassword")}
            type="password"
            autoComplete="new-password"
            hint={t("passwordHint")}
            minLength={8}
            maxLength={128}
            required
            disabled={passwordPending}
            error={
              passwordFieldError?.field === "newPassword"
                ? t(`validation.${passwordFieldError.message}`)
                : undefined
            }
            onChange={() => {
              if (passwordFieldError?.field === "newPassword") setPasswordFieldError(null);
            }}
          />
          {viewer.hasPassword && (
            <label className="flex cursor-pointer items-center gap-2 text-sm text-secondary">
              <input type="checkbox" name="revokeOtherSessions" disabled={passwordPending} />
              <span>{t("account.revokeOthersOnChange")}</span>
            </label>
          )}
          {passwordError && (
            <p role="alert" className="text-sm text-accent">
              {t(`error.${passwordError}`)}
            </p>
          )}
          {passwordNotice && (
            <p role="status" className="text-sm text-secondary">
              {t(
                passwordNotice === "updated"
                  ? "account.passwordUpdated"
                  : "account.passwordSetSuccess",
              )}
            </p>
          )}
          <Button
            type="submit"
            className="text-sm"
            loading={passwordPending}
            disabled={passwordPending}
            matchField
          >
            {t(viewer.hasPassword ? "account.changePassword" : "account.setPassword")}
          </Button>
        </form>
      </section>

      <section className="rounded-2xl border border-line bg-surface p-5">
        <h2 className="text-base font-semibold">{t("account.linkedHeading")}</h2>
        <ul className="mt-4 grid gap-3">
          {accounts.length === 0 ? (
            <li className="text-sm text-secondary">{t("account.linkedEmpty")}</li>
          ) : (
            accounts.map((item) => (
              <li
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line px-3.5 py-2.5 text-sm"
              >
                <div className="min-w-0">
                  <p className="font-medium wrap-anywhere">
                    {t(providerLabelKey(item.providerId))}
                  </p>
                  <p className="text-xs text-secondary">{t("account.connected")}</p>
                </div>
                {accounts.length > 1 && (
                  <button
                    type="button"
                    className="cursor-pointer rounded-lg px-2.5 py-1.5 text-xs font-medium hover:bg-hover disabled:opacity-50"
                    disabled={accountsBusy}
                    onClick={() => void unlink(item.id)}
                  >
                    {t("account.disconnect")}
                  </button>
                )}
              </li>
            ))
          )}
        </ul>
        {linkableProviders.length > 0 && (
          <div className="mt-4 grid gap-2">
            {linkableProviders.map((provider) => (
              <button
                key={provider}
                type="button"
                className="cursor-pointer rounded-xl border border-line py-2.5 text-sm font-medium hover:bg-hover disabled:opacity-50"
                disabled={accountsBusy}
                onClick={() => void linkProvider(provider)}
              >
                {t("account.connect", { provider: t(providerLabelKey(provider)) })}
              </button>
            ))}
          </div>
        )}
        {accountsError && (
          <p role="alert" className="mt-3 text-sm text-accent">
            {t(`error.${accountsError}`)}
          </p>
        )}
        {accountsNotice && (
          <p role="status" className="mt-3 text-sm text-secondary">
            {t("account.disconnected")}
          </p>
        )}
      </section>

      <section className="rounded-2xl border border-line bg-surface p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold">{t("account.sessionsHeading")}</h2>
          {sessions.length > 1 && (
            <button
              type="button"
              className="cursor-pointer text-xs font-medium underline underline-offset-4 disabled:opacity-50"
              disabled={sessionsBusy}
              onClick={() => void revokeOtherSessions()}
            >
              {t("account.revokeOthers")}
            </button>
          )}
        </div>
        {sessionsLoading ? (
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
                    disabled={sessionsBusy}
                    onClick={() => void revokeSession(item.id)}
                  >
                    {t("account.revokeSession")}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {sessionsError && (
          <p role="alert" className="mt-3 text-sm text-accent">
            {t(`error.${sessionsError}`)}
          </p>
        )}
        {sessionsNotice && (
          <p role="status" className="mt-3 text-sm text-secondary">
            {sessionsNotice.kind === "one"
              ? t("account.sessionRevoked")
              : t("account.otherSessionsRevoked", { count: sessionsNotice.count })}
          </p>
        )}
      </section>
    </div>
  );
}
