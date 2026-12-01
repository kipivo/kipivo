import { Badge, EmptyState, Notice, Tabs } from "@kipivo/ui";
import { useQuery } from "@tanstack/react-query";
import { AnimatePresence, easeOut, m, useReducedMotion } from "@kipivo/ui/motion";
import { useId, useState, type ReactNode } from "react";
import { ActivityResults } from "./activity-results";
import { ApprovalCard } from "./bot-approval-card";
import { RunCard, RunInspector, inspectorLayout, type RunSelection } from "./bot-run";
import { useMessages } from "../shared";
import { useConsole } from "../console";
import { consolePaths } from "../console-paths";

export function BotActivity({ workspaceId }: { workspaceId: string }) {
  const {
    client,
    navigation: { Link },
  } = useConsole();
  const { t } = useMessages();
  const activity = useQuery(client.queries.botActivity(workspaceId));
  const bots = useQuery(client.queries.bots(workspaceId));
  const [filter, setFilter] = useState<"all" | "needs" | "running" | "done">("all");
  const [selection, setSelection] = useState<RunSelection>();
  const names = new Map(bots.data?.map((bot) => [bot.id, bot.name]));
  const botLink = (botId: string) => (
    <Link
      href={consolePaths.bot(workspaceId, botId)}
      className="w-fit text-xs font-medium wrap-anywhere text-primary underline-offset-3 hover:underline focus-visible:outline-2 focus-visible:outline-primary"
    >
      {names.get(botId) ?? t("activity.openConversation")}
    </Link>
  );

  return (
    <section className="grid min-w-0 gap-5">
      <header className="grid gap-1">
        <h1 className="text-3xl font-semibold tracking-tight">{t("activity.title")}</h1>
        <p className="text-sm text-muted-foreground">{t("activity.inboxDescription")}</p>
      </header>
      {activity.isPending ? (
        <Notice>{t("activity.loading")}</Notice>
      ) : activity.isError ? (
        <Notice retry={() => void activity.refetch()} retryLabel={t("common.tryAgain")}>
          {t("activity.loadFailed")}
        </Notice>
      ) : (
        <div className={selection ? inspectorLayout : "min-w-0"}>
          <div className="grid min-w-0 content-start gap-5">
            <Tabs.Root value={filter} onValueChange={setFilter}>
              <Tabs.List
                aria-label={t("activity.filters")}
                className="w-fit max-w-full overflow-x-auto no-scrollbar"
              >
                <Tabs.Tab value="all">{t("activity.all")}</Tabs.Tab>
                <Tabs.Tab value="needs">{t("activity.needsYou")}</Tabs.Tab>
                <Tabs.Tab value="running">{t("activity.running")}</Tabs.Tab>
                <Tabs.Tab value="done">{t("activity.done")}</Tabs.Tab>
                <Tabs.Indicator />
              </Tabs.List>
              <Tabs.Panel value={filter} className="mt-5 grid min-w-0 gap-6">
                {(filter === "all" || filter === "needs") && (
                  <section aria-labelledby="pending-bot-approvals" className="grid gap-2">
                    <h2 id="pending-bot-approvals" className="text-lg font-semibold tracking-tight">
                      {t("activity.pendingApprovals")}
                    </h2>
                    {activity.data.approvals.length > 0 ? (
                      <ul className="grid gap-3">
                        {activity.data.approvals.map((approval) => (
                          <li
                            key={approval.id}
                            id={`approval-${approval.id}`}
                            className="grid min-w-0 gap-1.5 scroll-m-4"
                          >
                            {approval.botId && botLink(approval.botId)}
                            <ExpandableApproval
                              label={t("activity.approvalDetails")}
                              status={t("activity.needsYou")}
                            >
                              <ApprovalCard
                                approval={approval}
                                onOpenRun={
                                  approval.botId
                                    ? (id, trigger) => {
                                        const run = activity.data.runs.find(
                                          (item) => item.id === id,
                                        );
                                        setSelection({
                                          id,
                                          botId: approval.botId!,
                                          title: run?.title ?? t("bot.runDetails"),
                                          trigger,
                                        });
                                      }
                                    : undefined
                                }
                              />
                            </ExpandableApproval>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <EmptyState title={t("activity.noApprovals")} />
                    )}
                  </section>
                )}
                {(filter === "all" || filter === "running") && (
                  <section aria-labelledby="active-bot-runs" className="grid gap-2">
                    <h2 id="active-bot-runs" className="text-lg font-semibold tracking-tight">
                      {t("activity.activeRuns")}
                    </h2>
                    {activity.data.runs.length > 0 ? (
                      <ul className="grid gap-3">
                        {activity.data.runs.map((run) => (
                          <li key={run.id} className="grid min-w-0 gap-1.5">
                            {botLink(run.botId)}
                            <RunCard
                              workspaceId={workspaceId}
                              run={run}
                              liveStatus={run.status}
                              onOpen={setSelection}
                            />
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <EmptyState title={t("activity.noRuns")} />
                    )}
                  </section>
                )}
                {filter === "done" && <ActivityResults workspaceId={workspaceId} />}
              </Tabs.Panel>
            </Tabs.Root>
          </div>
          {selection && (
            <div className="xl:sticky xl:top-4 xl:self-start">
              <RunInspector
                key={selection.id}
                workspaceId={workspaceId}
                selection={selection}
                onClose={() => setSelection(undefined)}
              />
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function ExpandableApproval({
  children,
  label,
  status,
}: {
  children: ReactNode;
  label: string;
  status: string;
}) {
  const id = useId();
  const reduceMotion = useReducedMotion();
  const [open, setOpen] = useState(true);
  return (
    <div className="min-w-0 rounded-panel border border-border bg-card">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        className="flex w-full flex-wrap items-center justify-between gap-2 rounded-panel px-4 py-3 text-left text-sm font-semibold focus-visible:outline-2 focus-visible:outline-ring"
      >
        {label}
        <Badge tone="warning" dot>
          {status}
        </Badge>
      </button>
      <div id={id}>
        <AnimatePresence initial={false}>
          {open && (
            <m.div
              key="details"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: reduceMotion ? 0 : 0.16, ease: easeOut }}
              className="border-t border-border px-3 py-3"
            >
              {children}
            </m.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}
