import { Notice } from "@kipivo/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ApprovalCard } from "./bot-approval-card";
import { RunCard, RunInspector, inspectorLayout, type RunSelection } from "./bot-run";
import { useWorkbench } from "./workbench";
import { workbenchPaths } from "./workbench-paths";

export function BotActivity({ workspaceId }: { workspaceId: string }) {
  const {
    client,
    navigation: { Link },
  } = useWorkbench();
  const activity = useQuery(client.queries.botActivity(workspaceId));
  const bots = useQuery(client.queries.bots(workspaceId));
  const [selection, setSelection] = useState<RunSelection>();
  const names = new Map(bots.data?.map((bot) => [bot.id, bot.name]));
  const botLink = (botId: string) => (
    <Link
      href={workbenchPaths.bot(workspaceId, botId)}
      className="w-fit text-xs font-medium wrap-anywhere text-primary underline-offset-3 hover:underline focus-visible:outline-2 focus-visible:outline-primary"
    >
      {names.get(botId) ?? "Open conversation"}
    </Link>
  );

  return (
    <section className="grid gap-4">
      <h1 className="text-3xl font-semibold tracking-tight">Activity</h1>
      {activity.isPending ? (
        <Notice>Loading activity…</Notice>
      ) : activity.isError ? (
        <Notice retry={() => void activity.refetch()}>Could not load activity.</Notice>
      ) : (
        <div className={selection ? inspectorLayout : "min-w-0"}>
          <div className="grid min-w-0 content-start gap-5">
            <section aria-labelledby="pending-bot-approvals" className="grid gap-2">
              <h2 id="pending-bot-approvals" className="text-lg font-semibold tracking-tight">
                Pending approvals
              </h2>
              {activity.data.approvals.length > 0 ? (
                <ul className="grid gap-3">
                  {activity.data.approvals.map((approval) => (
                    <li key={approval.id} className="grid min-w-0 gap-1.5">
                      {botLink(approval.botId)}
                      <ApprovalCard
                        approval={approval}
                        onOpenRun={(id, trigger) => {
                          const run = activity.data.runs.find((item) => item.id === id);
                          setSelection({
                            id,
                            botId: approval.botId,
                            title: run?.title ?? "Run details",
                            trigger,
                          });
                        }}
                      />
                    </li>
                  ))}
                </ul>
              ) : (
                <Notice>No requests are waiting for approval.</Notice>
              )}
            </section>
            <section aria-labelledby="active-bot-runs" className="grid gap-2">
              <h2 id="active-bot-runs" className="text-lg font-semibold tracking-tight">
                Active runs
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
                <Notice>No runs are in progress.</Notice>
              )}
            </section>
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
