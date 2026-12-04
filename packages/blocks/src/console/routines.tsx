import { keys } from "@kipivo/client/react";
import { useLocale } from "@kipivo/i18n";
import { actionErrorMessage } from "@kipivo/i18n/errors";
import * as m from "@kipivo/i18n/messages";
import { Badge, Button, Notice } from "@kipivo/ui";
import { ArrowUpRight01Icon, Icon } from "@kipivo/ui/icons";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { consolePaths } from "../console-paths";
import { useConsole } from "./context";
import {
  RoutineEditorPanel,
  type WorkspaceRoutine,
  type WorkspaceRoutineReport,
} from "./routine-editor";
import { RoutineWelcome, type RoutineDraft } from "./routine-welcome";
import { RoutinesRail, type RailTab } from "./routines-rail";

type RightPaneState =
  | { kind: "welcome" }
  | { kind: "create"; key: number; draft?: RoutineDraft }
  | { kind: "edit"; routineId: string }
  | { kind: "report"; reportId: string };

export function WorkspaceRoutines({ workspaceId }: { workspaceId: string }) {
  const {
    client,
    navigation: { Link },
  } = useConsole();
  const { t, locale } = useLocale();
  const cache = useQueryClient();

  const routinesQuery = useQuery(client.queries.workspaceRoutines(workspaceId));
  const botsQuery = useQuery(client.queries.bots(workspaceId));

  const [railTab, setRailTab] = useState<RailTab>("schedules");
  const [pane, setPane] = useState<RightPaneState>({ kind: "welcome" });

  const routines = routinesQuery.data?.routines ?? [];
  const reports = routinesQuery.data?.reports ?? [];
  const bots = botsQuery.data ?? [];

  const selectedRoutine: WorkspaceRoutine | undefined =
    pane.kind === "edit" ? routines.find((item) => item.id === pane.routineId) : undefined;
  const selectedReport: WorkspaceRoutineReport | undefined =
    pane.kind === "report" ? reports.find((item) => item.id === pane.reportId) : undefined;

  async function refresh(botId: string) {
    await Promise.all([
      cache.invalidateQueries({ queryKey: keys.workspaceRoutines(workspaceId) }),
      cache.invalidateQueries({ queryKey: keys.routines(workspaceId, botId) }),
    ]);
  }

  function startCreate(draft?: RoutineDraft) {
    setRailTab("schedules");
    setPane({ kind: "create", key: Date.now(), draft });
  }

  return (
    <section
      aria-label={t(m.routinesTitle)}
      className="grid min-h-[min(46rem,calc(100dvh-8.5rem))] grid-cols-1 overflow-hidden rounded-panel border border-border bg-card lg:grid-cols-[17.5rem_minmax(0,1fr)]"
    >
      <RoutinesRail
        routinesQuery={routinesQuery}
        tab={railTab}
        selectedRoutineId={pane.kind === "edit" ? pane.routineId : undefined}
        selectedReportId={pane.kind === "report" ? pane.reportId : undefined}
        onTabChange={setRailTab}
        onWelcome={() => setPane({ kind: "welcome" })}
        onCreate={() => startCreate()}
        onSelectRoutine={(routineId) => setPane({ kind: "edit", routineId })}
        onSelectReport={(reportId) => setPane({ kind: "report", reportId })}
      />

      <div className="flex min-h-0 min-w-0 flex-col bg-background/60">
        {pane.kind === "create" ? (
          botsQuery.isPending ? (
            <div className="flex flex-1 items-center justify-center p-6">
              <p role="status" className="text-sm text-muted-foreground">
                {t(m.mobileLoading)}
              </p>
            </div>
          ) : botsQuery.isError ? (
            <div className="mx-auto flex w-full max-w-xl flex-1 flex-col justify-center gap-3 p-6">
              <Notice retry={() => void botsQuery.refetch()} retryLabel={t(m.botSettingsRefresh)}>
                {actionErrorMessage(botsQuery.error, locale)}
              </Notice>
            </div>
          ) : (
            <RoutineEditorPanel
              key={`create-${pane.key}`}
              workspaceId={workspaceId}
              bots={bots}
              draft={pane.draft}
              reports={reports}
              onCancel={() => setPane({ kind: "welcome" })}
              onSaved={({ id, botId }) => {
                const draftKey = pane.key;
                void refresh(botId);
                setPane((current) =>
                  current.kind === "create" && current.key === draftKey
                    ? { kind: "edit", routineId: id }
                    : current,
                );
              }}
              onDeleted={() => setPane({ kind: "welcome" })}
            />
          )
        ) : pane.kind === "edit" && selectedRoutine ? (
          <RoutineEditorPanel
            key={selectedRoutine.id}
            workspaceId={workspaceId}
            bots={bots}
            routine={selectedRoutine}
            reports={reports}
            onCancel={() => setPane({ kind: "welcome" })}
            onSaved={({ botId }) => {
              void refresh(botId);
            }}
            onDeleted={(botId) => {
              void refresh(botId);
              setPane({ kind: "welcome" });
            }}
          />
        ) : pane.kind === "report" && selectedReport ? (
          <div className="flex-1 overflow-y-auto px-5 py-6 sm:px-8 sm:py-8">
            <div className="mx-auto grid w-full max-w-2xl gap-4">
              <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-semibold tracking-tight text-foreground">
                    {selectedReport.botName}
                  </h2>
                  <Badge tone="neutral">
                    {new Intl.DateTimeFormat(locale, {
                      dateStyle: "medium",
                      timeStyle: "short",
                    }).format(new Date(selectedReport.createdAt))}
                  </Badge>
                </div>
                <div className="flex items-center gap-2">
                  <Button size="sm" variant="ghost" onClick={() => setPane({ kind: "welcome" })}>
                    {t(m.routinesBackToTemplates)}
                  </Button>
                  <Link
                    href={consolePaths.bot(workspaceId, selectedReport.botId)}
                    className="inline-flex h-8 items-center gap-1 rounded-full bg-primary px-3.5 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
                  >
                    {t(m.routinesOpenBot)}
                    <Icon icon={ArrowUpRight01Icon} size={14} aria-hidden />
                  </Link>
                </div>
              </header>
              <div className="rounded-panel border border-border bg-card p-5 text-sm leading-relaxed whitespace-pre-wrap text-foreground">
                {selectedReport.summary}
              </div>
            </div>
          </div>
        ) : (
          <RoutineWelcome onSelectTemplate={(draft) => startCreate(draft)} />
        )}
      </div>
    </section>
  );
}
