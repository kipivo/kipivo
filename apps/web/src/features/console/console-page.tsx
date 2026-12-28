import { authClient } from "@kipivo/auth/client";
import type {
  ActiveSession,
  ServiceCapabilities,
  UserPreferences,
  Viewer,
} from "@kipivo/contract/api";
import { type AccountError, useTranslations } from "@kipivo/i18n/web";
import {
  Avatar,
  Button,
  KipivoIcon,
  Loading,
  LoadingRows,
  Skeleton,
  StatusBanner,
} from "@kipivo/ui";
import { Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { api, callbackErrorKey, defaultCapabilities } from "../account/api.js";
import type { LinkedAccount } from "../account/linked-accounts-section.js";
import { AccountDialog, type AccountTab } from "./account-dialog.js";
import { ConsoleDeviceCard } from "./console-device-card.js";
import { ConsoleOverview } from "./console-overview.js";
import { ConsoleServices } from "./console-services.js";
import { ConsoleSessionsPanel } from "./console-sessions-panel.js";
import { ConsoleSidebar, type ConsoleSection } from "./console-sidebar.js";

interface ConsolePageProps {
  callbackError?: string;
  verified?: boolean;
  initialAccountTab?: AccountTab;
  initialSection?: ConsoleSection;
}

export function ConsolePage({
  callbackError,
  verified,
  initialAccountTab,
  initialSection,
}: ConsolePageProps) {
  const navigate = useNavigate();
  const t = useTranslations("common");

  const [viewer, setViewer] = useState<Viewer | null>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [services, setServices] = useState<ServiceCapabilities | null>();
  const capabilities = services ?? defaultCapabilities;
  const [accounts, setAccounts] = useState<LinkedAccount[]>([]);
  const [sessions, setSessions] = useState<ActiveSession[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [sessionsError, setSessionsError] = useState<AccountError | null>(null);
  const [userPreferences, setUserPreferences] = useState<UserPreferences | null>(null);
  const [preferencesLoading, setPreferencesLoading] = useState(true);
  const [preferencesError, setPreferencesError] = useState<AccountError | null>(null);

  const section = initialSection ?? "overview";
  function selectSection(next: ConsoleSection) {
    void navigate({ to: "/console", search: next === "overview" ? {} : { section: next } });
  }
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(Boolean(initialAccountTab));
  const [accountTab, setAccountTab] = useState<AccountTab>(initialAccountTab ?? "profile");

  const [topError, setTopError] = useState<AccountError | null>(() =>
    callbackErrorKey(callbackError),
  );
  const [verifyPending, setVerifyPending] = useState(false);
  const [verifySent, setVerifySent] = useState(false);

  useEffect(() => {
    setTopError(callbackErrorKey(callbackError));
  }, [callbackError]);

  useEffect(() => {
    if (initialAccountTab) {
      setAccountTab(initialAccountTab);
      setAccountOpen(true);
    }
  }, [initialAccountTab]);

  const loadBootstrap = useCallback(
    async (signal?: AbortSignal) => {
      setLoadFailed(false);
      try {
        const current = await api.me(undefined, { signal });
        if (signal?.aborted) return;
        if (!current) {
          setViewer(null);
          void navigate({ to: "/login", replace: true });
          return;
        }
        setViewer(current);
      } catch {
        if (signal?.aborted) return;
        setLoadFailed(true);
      }
    },
    [navigate],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadBootstrap(controller.signal);
    void api.capabilities(undefined, { signal: controller.signal }).then(
      (next) => {
        if (!controller.signal.aborted) setServices(next);
      },
      () => {
        if (!controller.signal.aborted) setServices(null);
      },
    );
    return () => controller.abort();
  }, [loadBootstrap]);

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
      // Keep the current list if background refresh fails.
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

  const loadPreferences = useCallback(async () => {
    setPreferencesLoading(true);
    setPreferencesError(null);
    try {
      const next = await api.preferences.get();
      setUserPreferences(next);
    } catch {
      setPreferencesError("preferencesLoad");
    } finally {
      setPreferencesLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!viewer) return;
    void loadAccounts();
    void loadSessions();
    void loadPreferences();
  }, [viewer, loadAccounts, loadSessions, loadPreferences]);

  const handleSignedOut = useCallback(
    (warning?: "signOutLocalOnly") => {
      setAccountOpen(false);
      setMobileMenuOpen(false);
      setViewer(null);
      void navigate({
        to: "/login",
        search: warning ? { warning } : {},
        replace: true,
      });
    },
    [navigate],
  );

  const refreshViewer = useCallback(async () => {
    const current = await api.me();
    if (current) setViewer(current);
    else handleSignedOut();
  }, [handleSignedOut]);

  const resendVerification = useCallback(async () => {
    if (!viewer) return;
    setVerifyPending(true);
    setTopError(null);
    setVerifySent(false);
    try {
      const result = await authClient.sendVerificationEmail({
        email: viewer.email,
        callbackURL: "/console?verified=1",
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
  }, [viewer]);

  function openAccountDialog(tab: AccountTab = "profile") {
    setAccountTab(tab);
    setAccountOpen(true);
  }

  const sectionTitles: Record<ConsoleSection, string> = {
    overview: t("console.navOverview"),
    sessions: t("console.navSessions"),
    services: t("console.navServices"),
    device: t("console.navAuthorize"),
  };

  return (
    <div className="relative isolate flex min-h-dvh overflow-x-clip bg-canvas text-ink">
      <div
        aria-hidden="true"
        className="web-backdrop-glow pointer-events-none fixed inset-0 -z-10"
      />

      <ConsoleSidebar
        section={section}
        viewer={viewer}
        sessionsCount={sessionsLoading ? null : sessions.length}
        mobileOpen={mobileMenuOpen}
        showServices={services?.webSearch === true}
        onSelectSection={selectSection}
        onOpenAccount={() => openAccountDialog("profile")}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top bar */}
        <header className="sticky top-0 z-20 border-b border-line/70 bg-canvas/85 backdrop-blur-xl">
          <div className="mx-auto flex h-14 w-full max-w-5xl items-center justify-between gap-2 px-4 sm:px-8">
            <div className="flex min-w-0 items-center gap-2">
              <button
                type="button"
                aria-label={t("console.openSidebar")}
                aria-expanded={mobileMenuOpen}
                onClick={() => setMobileMenuOpen(true)}
                className="grid size-8.5 shrink-0 cursor-pointer place-items-center rounded-xl border border-line bg-surface/80 text-secondary outline-none transition-colors hover:border-ink/25 hover:bg-surface hover:text-ink focus-visible:border-ink/35 focus-visible:bg-surface focus-visible:text-ink lg:hidden"
              >
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M4 7h16M4 12h16M4 17h16" />
                </svg>
              </button>

              <Link
                to="/"
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg px-1.5 py-1 text-sm font-semibold tracking-[-0.02em] outline-none focus-visible:bg-hover lg:hidden"
              >
                <KipivoIcon size={21} />
                <span className="hidden min-[380px]:inline">Kipivo</span>
              </Link>

              <span className="hidden truncate text-sm font-medium text-ink lg:inline">
                {sectionTitles[section]}
              </span>
            </div>

            <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
              {viewer && (
                <button
                  type="button"
                  aria-label={t("console.openAccountLabel")}
                  onClick={() => openAccountDialog("profile")}
                  className="btn-pill-sm size-8.5 shrink-0 p-0 sm:w-auto sm:max-w-[10rem] sm:gap-2 sm:pl-1.5 sm:pr-3 lg:hidden"
                >
                  <Avatar
                    name={viewer.name || viewer.email}
                    size={24}
                    status={viewer.emailVerified ? undefined : "away"}
                  />
                  <span className="hidden truncate sm:inline">{viewer.name}</span>
                </button>
              )}
            </div>
          </div>
        </header>

        <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-7 sm:px-8 sm:py-8">
          {loadFailed ? (
            <div className="web-card mx-auto mt-10 max-w-md p-6 text-center sm:p-8">
              <p role="alert" className="text-sm text-destructive">
                {t("error.unavailable")}
              </p>
              <Button
                type="button"
                className="mt-5 px-5 text-sm"
                onClick={() => void loadBootstrap()}
              >
                {t("console.retry")}
              </Button>
            </div>
          ) : !viewer ? (
            <Loading label={t("console.loading")} className="grid gap-6">
              <div className="flex flex-wrap items-end justify-between gap-4">
                <div className="grid gap-2">
                  <Skeleton width="14rem" height={30} radius={8} />
                  <Skeleton width="18rem" height={16} radius={6} />
                </div>
                <Skeleton width="9rem" height={38} radius={999} />
              </div>
              <div className="web-card grid divide-y divide-line sm:grid-cols-3 sm:divide-x sm:divide-y-0">
                {[0, 1, 2].map((index) => (
                  <div key={index} className="grid gap-2 px-5 py-4 sm:px-6">
                    <Skeleton width="6rem" height={12} radius={4} />
                    <Skeleton width="3rem" height={28} radius={6} />
                    <Skeleton width="9rem" height={12} radius={4} />
                  </div>
                ))}
              </div>
              <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_20rem]">
                <div className="web-card px-5 py-2 sm:px-6">
                  <LoadingRows label={t("account.sessionsLoading")} rows={3} />
                </div>
                <div className="grid gap-6">
                  <div className="web-card grid gap-3 p-5 sm:p-6">
                    <Skeleton width="8rem" height={16} radius={6} />
                    <Skeleton width="100%" height={12} radius={4} />
                    <Skeleton width="100%" height={40} radius={12} />
                    <Skeleton width="100%" height={38} radius={12} />
                  </div>
                  <div className="web-card grid gap-3 p-5">
                    <Skeleton width="9rem" height={16} radius={6} />
                    <Skeleton width="100%" height={32} radius={8} />
                    <Skeleton width="100%" height={32} radius={8} />
                  </div>
                </div>
              </div>
            </Loading>
          ) : (
            <>
              {/* Inline status / error banners */}
              {(topError || (verified && viewer.emailVerified) || verifySent) && (
                <div className="mb-5 grid gap-2">
                  {topError && <StatusBanner tone="error">{t(`error.${topError}`)}</StatusBanner>}
                  {verified && viewer.emailVerified && (
                    <StatusBanner tone="success">{t("auth.verifySuccess")}</StatusBanner>
                  )}
                  {verifySent && (
                    <StatusBanner tone="info">{t("auth.verificationSent")}</StatusBanner>
                  )}
                </div>
              )}

              {section === "overview" && (
                <ConsoleOverview
                  viewer={viewer}
                  capabilities={capabilities}
                  accountsCount={accounts.length}
                  sessions={sessions}
                  sessionsLoading={sessionsLoading}
                  sessionsError={sessionsError}
                  userPreferences={userPreferences}
                  verifyPending={verifyPending}
                  onRefreshSessions={loadSessions}
                  onResendVerification={resendVerification}
                  onOpenAccount={openAccountDialog}
                  onSignedOut={handleSignedOut}
                />
              )}

              {section === "services" && (
                <ConsoleServices key={viewer.id} capabilities={services} />
              )}

              {section === "sessions" && (
                <div className="grid gap-6">
                  <div className="flex flex-wrap items-end justify-between gap-4">
                    <div>
                      <h1 className="text-2xl leading-tight font-semibold tracking-[-0.03em] text-ink">
                        {t("console.navSessions")}
                      </h1>
                      <p className="mt-1 text-sm text-secondary">
                        {t("console.metricSessionsSub")}
                      </p>
                    </div>
                    <Link
                      to="/device"
                      className="btn-primary min-h-9.5 px-4 py-1.5 text-xs sm:text-[13px]"
                    >
                      {t("console.connectDesktop")}
                    </Link>
                  </div>
                  <ConsoleSessionsPanel
                    sessions={sessions}
                    loading={sessionsLoading}
                    loadError={sessionsError}
                    onRefresh={loadSessions}
                    onSignedOut={handleSignedOut}
                  />
                </div>
              )}

              {section === "device" && (
                <div className="grid gap-6">
                  <div>
                    <h1 className="text-2xl leading-tight font-semibold tracking-[-0.03em] text-ink">
                      {t("console.navAuthorize")}
                    </h1>
                    <p className="mt-1 text-sm text-secondary">{t("console.devicePanelBody")}</p>
                  </div>

                  <div className="grid items-start gap-6 md:grid-cols-[minmax(0,24rem)_minmax(0,1fr)]">
                    <ConsoleDeviceCard />

                    <section className="web-card p-5 sm:p-6">
                      <h2 className="text-sm font-semibold tracking-[-0.015em] text-ink">
                        {t("console.desktopStepsTitle")}
                      </h2>
                      <ol className="mt-4 divide-y divide-line text-sm">
                        {[
                          t("console.desktopStep1"),
                          t("console.desktopStep2"),
                          t("console.desktopStep3"),
                        ].map((step, index) => (
                          <li
                            key={step}
                            className="flex items-start gap-3 py-3 first:pt-0 last:pb-0"
                          >
                            <span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full border border-line bg-canvas font-mono text-[11px] font-medium text-secondary tabular-nums">
                              {index + 1}
                            </span>
                            <span className="leading-relaxed text-secondary">{step}</span>
                          </li>
                        ))}
                      </ol>
                    </section>
                  </div>
                </div>
              )}
            </>
          )}
        </main>
      </div>

      {viewer && (
        <AccountDialog
          open={accountOpen}
          tab={accountTab}
          viewer={viewer}
          capabilities={capabilities}
          accounts={accounts}
          sessions={sessions}
          sessionsLoading={sessionsLoading}
          userPreferences={userPreferences}
          preferencesLoading={preferencesLoading}
          preferencesError={preferencesError}
          verifyPending={verifyPending}
          verifySent={verifySent}
          onOpenChange={setAccountOpen}
          onTabChange={setAccountTab}
          onNavigateSessions={() => {
            setAccountOpen(false);
            selectSection("sessions");
          }}
          onRefreshViewer={refreshViewer}
          onRefreshAccounts={loadAccounts}
          onRefreshSessions={loadSessions}
          onPreferencesUpdated={setUserPreferences}
          onResendVerification={resendVerification}
          onSignedOut={handleSignedOut}
        />
      )}
    </div>
  );
}
