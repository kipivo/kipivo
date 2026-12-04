import { useLocale } from "@kipivo/i18n";
import { actionErrorMessage } from "@kipivo/i18n/errors";
import * as m from "@kipivo/i18n/messages";
import type { RpcOutput } from "@kipivo/protocol";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Notice,
} from "@kipivo/ui";
import {
  Add01Icon,
  Cancel01Icon,
  Icon,
  Search01Icon,
  SlidersHorizontalIcon,
} from "@kipivo/ui/icons";
import type { UseQueryResult } from "@tanstack/react-query";
import { useState } from "react";

type StatusFilter = "all" | "enabled" | "paused";
export type RailTab = "schedules" | "reports";

export function RoutinesRail({
  routinesQuery,
  tab,
  selectedRoutineId,
  selectedReportId,
  onTabChange,
  onWelcome,
  onCreate,
  onSelectRoutine,
  onSelectReport,
}: {
  routinesQuery: UseQueryResult<RpcOutput["routines"]["listWorkspace"]>;
  tab: RailTab;
  selectedRoutineId?: string;
  selectedReportId?: string;
  onTabChange: (tab: RailTab) => void;
  onWelcome: () => void;
  onCreate: () => void;
  onSelectRoutine: (routineId: string) => void;
  onSelectReport: (reportId: string) => void;
}) {
  const { t, locale } = useLocale();
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState("");

  const routines = routinesQuery.data?.routines ?? [];
  const reports = routinesQuery.data?.reports ?? [];

  const term = search.trim().toLocaleLowerCase();
  const filteredRoutines = routines.filter((routine) => {
    if (statusFilter === "enabled" && !routine.enabled) return false;
    if (statusFilter === "paused" && routine.enabled) return false;
    if (!term) return true;
    return (
      routine.name.toLocaleLowerCase().includes(term) ||
      routine.botName.toLocaleLowerCase().includes(term) ||
      routine.cron.toLocaleLowerCase().includes(term)
    );
  });
  const filteredReports = term
    ? reports.filter(
        (report) =>
          report.botName.toLocaleLowerCase().includes(term) ||
          report.summary.toLocaleLowerCase().includes(term),
      )
    : reports;

  return (
    <aside className="flex min-h-0 flex-col border-b border-border bg-muted/20 lg:border-e lg:border-b-0">
      <div className="grid gap-2.5 px-3.5 pt-3.5 pb-2.5">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={onWelcome}
            className="truncate text-left text-base font-semibold tracking-tight text-foreground hover:opacity-80"
          >
            {t(m.routinesTitle)}
          </button>
          <div className="flex items-center gap-0.5">
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    size="sm"
                    variant="ghost"
                    className={`size-7 px-0 ${
                      statusFilter === "all"
                        ? "text-muted-foreground hover:text-foreground"
                        : "bg-accent text-foreground"
                    }`}
                    aria-label={t(m.routinesFilterAll)}
                    title={t(m.routinesFilterAll)}
                  >
                    <Icon icon={SlidersHorizontalIcon} size={14} aria-hidden />
                  </Button>
                }
              />
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => setStatusFilter("all")}>
                  {t(m.routinesFilterAll)}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setStatusFilter("enabled")}>
                  {t(m.routinesFilterEnabled)}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setStatusFilter("paused")}>
                  {t(m.routinesFilterPaused)}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button
              size="sm"
              variant="ghost"
              className={`size-7 px-0 ${
                searchOpen
                  ? "bg-accent text-foreground"
                  : "text-muted-foreground hover:text-foreground"
              }`}
              aria-label={t(m.routinesSearchPlaceholder)}
              aria-expanded={searchOpen}
              onClick={() => {
                setSearchOpen((open) => {
                  if (open) setSearch("");
                  return !open;
                });
              }}
            >
              <Icon icon={Search01Icon} size={14} aria-hidden />
            </Button>
          </div>
        </div>

        {searchOpen && (
          <div className="flex h-8 items-center gap-1.5 rounded-full border border-border bg-card px-2.5 focus-within:border-ring">
            <Icon
              icon={Search01Icon}
              size={13}
              aria-hidden
              className="shrink-0 text-muted-foreground"
            />
            <input
              type="search"
              aria-label={t(m.routinesSearchPlaceholder)}
              placeholder={t(m.routinesSearchPlaceholder)}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
            />
            {search && (
              <button
                type="button"
                aria-label={t(m.approvalCancel)}
                onClick={() => setSearch("")}
                className="text-muted-foreground hover:text-foreground"
              >
                <Icon icon={Cancel01Icon} size={12} aria-hidden />
              </button>
            )}
          </div>
        )}

        <button
          type="button"
          onClick={onCreate}
          className="flex h-9 w-full items-center gap-2 rounded-control px-2.5 text-sm font-medium text-foreground transition-colors hover:bg-accent/80 focus-visible:outline-2 focus-visible:outline-ring"
        >
          <Icon icon={Add01Icon} size={15} aria-hidden />
          <span>{t(m.routinesNew)}</span>
        </button>

        <div
          role="tablist"
          aria-label={t(m.routinesTitle)}
          className="grid grid-cols-2 rounded-control bg-muted/65 p-0.5 text-xs"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === "schedules"}
            onClick={() => onTabChange("schedules")}
            className={`rounded-sm py-1 font-medium transition-colors ${
              tab === "schedules"
                ? "bg-card text-foreground shadow-2xs"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {t(m.routinesTabSchedules)}
            {routines.length > 0 && (
              <span className="ms-1 text-[11px] tabular-nums opacity-70">{routines.length}</span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "reports"}
            onClick={() => onTabChange("reports")}
            className={`rounded-sm py-1 font-medium transition-colors ${
              tab === "reports"
                ? "bg-card text-foreground shadow-2xs"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {t(m.routinesTabReports)}
            {reports.length > 0 && (
              <span className="ms-1 text-[11px] tabular-nums opacity-70">{reports.length}</span>
            )}
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {routinesQuery.isError && (
          <div className="px-1.5 py-2">
            <Notice retry={() => void routinesQuery.refetch()} retryLabel={t(m.botSettingsRefresh)}>
              {actionErrorMessage(routinesQuery.error, locale)}
            </Notice>
          </div>
        )}

        {routinesQuery.isPending && (
          <p className="px-2.5 py-3 text-xs text-muted-foreground">{t(m.mobileLoading)}</p>
        )}

        {!routinesQuery.isPending && tab === "schedules" && (
          <>
            {filteredRoutines.length === 0 ? (
              <p className="px-2.5 py-3 text-xs text-muted-foreground">
                {routines.length === 0 ? t(m.routineEmpty) : t(m.routinesSearchEmpty)}
              </p>
            ) : (
              <ul role="list" className="grid gap-1">
                {filteredRoutines.map((routine) => {
                  const selected = selectedRoutineId === routine.id;
                  return (
                    <li key={routine.id}>
                      <button
                        type="button"
                        onClick={() => onSelectRoutine(routine.id)}
                        className={`flex w-full items-start gap-2.5 rounded-control px-2.5 py-2 text-start transition-colors ${
                          selected
                            ? "bg-accent text-foreground"
                            : "text-foreground hover:bg-muted/70"
                        }`}
                      >
                        <span
                          aria-hidden
                          className={`mt-1.5 size-2 shrink-0 rounded-full ${
                            routine.enabled ? "bg-success" : "bg-muted-foreground/40"
                          }`}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium">{routine.name}</span>
                          <span className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                            <span className="truncate">{routine.botName}</span>
                            <span aria-hidden>·</span>
                            <code className="shrink-0 font-mono text-[11px]">{routine.cron}</code>
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}

        {!routinesQuery.isPending && tab === "reports" && (
          <>
            {filteredReports.length === 0 ? (
              <p className="px-2.5 py-3 text-xs text-muted-foreground">
                {reports.length === 0 ? t(m.routinesReportsEmpty) : t(m.routinesSearchEmpty)}
              </p>
            ) : (
              <ul role="list" className="grid gap-1">
                {filteredReports.map((report) => {
                  const selected = selectedReportId === report.id;
                  return (
                    <li key={report.id}>
                      <button
                        type="button"
                        onClick={() => onSelectReport(report.id)}
                        className={`grid w-full gap-1 rounded-control px-2.5 py-2 text-start transition-colors ${
                          selected
                            ? "bg-accent text-foreground"
                            : "text-foreground hover:bg-muted/70"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="truncate font-medium">{report.botName}</span>
                          <time
                            dateTime={report.createdAt}
                            className="shrink-0 text-[11px] text-muted-foreground tabular-nums"
                          >
                            {new Intl.DateTimeFormat(locale, {
                              month: "short",
                              day: "numeric",
                              hour: "2-digit",
                              minute: "2-digit",
                            }).format(new Date(report.createdAt))}
                          </time>
                        </div>
                        <p className="line-clamp-2 text-xs text-muted-foreground">
                          {report.summary}
                        </p>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}
      </div>
    </aside>
  );
}
