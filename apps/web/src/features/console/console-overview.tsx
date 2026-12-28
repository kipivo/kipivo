import type {
  ActiveSession,
  AuthCapabilities,
  UserPreferences,
  Viewer,
} from "@kipivo/contract/api";
import { type AccountError, useTranslations } from "@kipivo/i18n/web";
import { Badge, Skeleton } from "@kipivo/ui";
import { Link } from "@tanstack/react-router";
import { isDesktopSession } from "../account/session-utils.js";
import type { AccountTab } from "./account-dialog.js";
import { ConsoleDeviceCard } from "./console-device-card.js";
import { ConsoleSessionsPanel } from "./console-sessions-panel.js";

interface ConsoleOverviewProps {
  viewer: Viewer;
  capabilities: AuthCapabilities;
  accountsCount: number;
  sessions: ActiveSession[];
  sessionsLoading: boolean;
  sessionsError: AccountError | null;
  userPreferences: UserPreferences | null;
  verifyPending: boolean;
  onRefreshSessions: () => Promise<void>;
  onResendVerification: () => Promise<void>;
  onOpenAccount: (tab: AccountTab) => void;
  onSignedOut: (warning?: "signOutLocalOnly") => void;
}

export function ConsoleOverview({
  viewer,
  capabilities,
  accountsCount,
  sessions,
  sessionsLoading,
  sessionsError,
  userPreferences,
  verifyPending,
  onRefreshSessions,
  onResendVerification,
  onOpenAccount,
  onSignedOut,
}: ConsoleOverviewProps) {
  const t = useTranslations("common");
  const desktopCount = sessions.filter((item) => isDesktopSession(item.userAgent)).length;
  const browserCount = Math.max(0, sessions.length - desktopCount);

  const checksDone =
    (viewer.emailVerified ? 1 : 0) + (viewer.hasPassword ? 1 : 0) + (desktopCount > 0 ? 1 : 0);
  const ringCircumference = 2 * Math.PI * 15;
  const ringOffset = ringCircumference * (1 - checksDone / 3);
  const desktopRatio = sessions.length > 0 ? Math.round((desktopCount / sessions.length) * 100) : 0;

  return (
    <>
      {/* Header band */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl leading-tight font-semibold tracking-[-0.03em] text-ink wrap-anywhere sm:text-[1.75rem]">
            {t("welcome", { name: viewer.name })}
          </h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-secondary">
            <span className="wrap-anywhere">{viewer.email}</span>
            <Badge
              tone={viewer.emailVerified ? "success" : "warning"}
              size="md"
              dot
              className="rounded-full"
            >
              {viewer.emailVerified ? t("auth.emailVerified") : t("auth.emailUnverified")}
            </Badge>
            {!viewer.emailVerified && capabilities.email && (
              <button
                type="button"
                className="cursor-pointer text-xs font-medium text-ink underline underline-offset-4 outline-none disabled:opacity-50"
                disabled={verifyPending}
                onClick={() => void onResendVerification()}
              >
                {t("auth.resendVerification")}
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link to="/device" className="btn-primary min-h-9.5 px-4 py-1.5 text-xs sm:text-[13px]">
            {t("console.connectDesktop")}
          </Link>
        </div>
      </div>

      {/* Visual readiness ring + device distribution bar */}
      <section className="web-card mt-6 grid divide-y divide-line lg:grid-cols-[1.25fr_1fr] lg:divide-x lg:divide-y-0">
        {/* Left: Security & Sync Readiness */}
        <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4 sm:px-6">
          <div className="flex items-center gap-3.5">
            <div className="relative grid size-10 shrink-0 place-items-center">
              <svg
                width="40"
                height="40"
                viewBox="0 0 36 36"
                className="-rotate-90"
                aria-hidden="true"
              >
                <circle
                  cx="18"
                  cy="18"
                  r="15"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="3"
                  className="text-line"
                />
                <circle
                  cx="18"
                  cy="18"
                  r="15"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="3"
                  strokeLinecap="round"
                  strokeDasharray={ringCircumference}
                  strokeDashoffset={ringOffset}
                  className={checksDone === 3 ? "text-success" : "text-accent"}
                />
              </svg>
              <span className="absolute font-mono text-[11px] font-semibold text-ink tabular-nums">
                {checksDone}/3
              </span>
            </div>
            <div>
              <h2 className="text-sm font-semibold tracking-[-0.01em] text-ink">
                {t("console.securityPanelTitle")}
              </h2>
              <p className="mt-0.5 text-xs text-secondary">
                {t("console.securityScoreLabel", { done: checksDone, total: 3 })}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <div className="inline-flex h-7.5 items-center gap-1.5 rounded-full border border-line bg-canvas/70 pr-1 pl-2.5 text-xs">
              <span
                aria-hidden="true"
                className={`size-1.5 rounded-full ${viewer.hasPassword ? "bg-success" : "bg-warning"}`}
              />
              <span className="text-secondary">{t("console.securityPassword")}</span>
              <button
                type="button"
                onClick={() => onOpenAccount("security")}
                className="cursor-pointer rounded-full bg-surface px-2 py-0.5 font-medium text-ink outline-none transition-colors hover:bg-hover focus-visible:shadow-[inset_0_0_0_1px_var(--color-border)]"
              >
                {viewer.hasPassword ? t("console.actionChange") : t("console.actionSet")}
              </button>
            </div>

            <button
              type="button"
              onClick={() => onOpenAccount("preferences")}
              className="inline-flex h-7.5 cursor-pointer items-center gap-1.5 rounded-full border border-line bg-canvas/70 px-2.5 text-xs font-medium text-secondary outline-none transition-colors hover:bg-hover hover:text-ink focus-visible:border-ink/35"
            >
              <span
                aria-hidden="true"
                className={`size-1.5 rounded-full ${userPreferences?.updatedAt ? "bg-success" : "bg-secondary/50"}`}
              />
              <span>{t("console.securityPreferences")}</span>
            </button>

            <button
              type="button"
              onClick={() => onOpenAccount("linked")}
              className="inline-flex h-7.5 cursor-pointer items-center gap-1.5 rounded-full border border-line bg-canvas/70 px-2.5 text-xs font-medium text-secondary outline-none transition-colors hover:bg-hover hover:text-ink focus-visible:border-ink/35"
            >
              <span className="font-mono text-[11px] text-ink tabular-nums">{accountsCount}</span>
              <span>{t("console.metricAuth")}</span>
            </button>
          </div>
        </div>

        {/* Right: Segmented Session Distribution Bar */}
        <div className="flex flex-col justify-center gap-2 px-5 py-4 sm:px-6">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-medium text-ink">{t("console.deviceDistributionLabel")}</span>
            {sessionsLoading ? (
              <Skeleton width={48} height={14} radius={4} />
            ) : (
              <div className="flex items-center gap-3 text-secondary tabular-nums">
                <span className="inline-flex items-center gap-1.5">
                  <span className="size-2 rounded-full bg-accent" aria-hidden="true" />
                  <span>
                    {t("console.filterDesktop")} {desktopCount}
                  </span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="size-2 rounded-full bg-ink/35" aria-hidden="true" />
                  <span>
                    {t("console.filterBrowsers")} {browserCount}
                  </span>
                </span>
              </div>
            )}
          </div>

          <div
            aria-hidden="true"
            className="flex h-2 w-full overflow-hidden rounded-full bg-hover p-px"
          >
            {sessions.length > 0 && desktopCount > 0 && (
              <div
                style={{ width: `${Math.max(10, desktopRatio)}%` }}
                className="h-full rounded-l-full bg-accent transition-[width] duration-300"
              />
            )}
            {sessions.length > 0 && browserCount > 0 && (
              <div
                style={{ width: `${100 - (desktopCount > 0 ? Math.max(10, desktopRatio) : 0)}%` }}
                className="h-full flex-1 rounded-r-full bg-ink/30 transition-[width] duration-300"
              />
            )}
          </div>
        </div>
      </section>

      {/* Primary two-column workspace (deduplicated right rail) */}
      <div className="mt-6 grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <ConsoleSessionsPanel
          sessions={sessions}
          loading={sessionsLoading}
          loadError={sessionsError}
          onRefresh={onRefreshSessions}
          onSignedOut={onSignedOut}
        />

        <aside className="grid min-w-0 gap-6">
          <ConsoleDeviceCard />
        </aside>
      </div>
    </>
  );
}
