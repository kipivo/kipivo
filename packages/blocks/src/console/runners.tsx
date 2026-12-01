import * as m from "@kipivo/i18n/messages";
import type { RpcOutput } from "@kipivo/protocol";
import { Badge, Button } from "@kipivo/ui";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Notice } from "../notice";
import { useMessages } from "../shared";
import { consolePaths } from "../console-paths";
import { useConsole } from "./context";
import { useInventory } from "./inventory";
import { Title } from "./presentation";

type Runner = RpcOutput["runners"]["list"][number];

export function Runners({ workspaceId }: { workspaceId: string }) {
  const {
    client,
    navigation: { Link },
  } = useConsole();
  const { locale, t } = useMessages();
  const inventory = useInventory(workspaceId);
  const revoke = useMutation({
    mutationFn: (runnerId: string) => client.rpc.runners.revoke({ runnerId }),
    onSuccess: inventory.refresh,
  });
  const [confirm, setConfirm] = useState<string>();
  return (
    <section className="grid gap-5">
      <Title>{t("workspace.runners")}</Title>
      {inventory.error ? (
        <Notice retry={inventory.refresh}>{m.runnerListFailed({}, { locale })}</Notice>
      ) : inventory.pending ? (
        <Notice>{m.runnerListLoading({}, { locale })}</Notice>
      ) : inventory.runners.length ? (
        <ul className="overflow-hidden rounded-panel border border-border">
          {inventory.runners.map((runner) => (
            <li
              key={runner.id}
              className="grid gap-4 border-b border-border bg-card px-4 py-4 last:border-b-0 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:px-5"
            >
              <div>
                <h2 className="font-semibold">{runner.name}</h2>
                {!!runner.labels?.length && (
                  <p className="text-xs text-muted-foreground">
                    {t("routing.runnerLabels")}: {[...new Set(runner.labels)].join(", ")}
                  </p>
                )}
                <RunnerStatus runner={runner} />
                <RunnerExecutors runner={runner} />
              </div>
              <div>
                <p className="text-sm font-medium">{m.runnerBoundProjects({}, { locale })}</p>
                <ul className="mt-1 grid gap-1 text-sm text-muted-foreground">
                  {inventory.projects
                    .filter((project) =>
                      inventory.bindings.some(
                        (binding) =>
                          binding.runnerId === runner.id && binding.projectId === project.id,
                      ),
                    )
                    .map((project) => (
                      <li key={project.id}>
                        <Link
                          href={consolePaths.project(workspaceId, project.id)}
                          className="text-primary underline"
                        >
                          {project.name}
                        </Link>
                      </li>
                    ))}
                </ul>
                {!inventory.bindings.some((binding) => binding.runnerId === runner.id) && (
                  <p className="mt-1 text-sm text-muted-foreground">
                    {m.runnerNoBindings({}, { locale })}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap items-start gap-2">
                {runner.tokenPrefix &&
                  (confirm === runner.id ? (
                    <>
                      <Button
                        size="sm"
                        disabled={revoke.isPending}
                        onClick={() =>
                          revoke.mutate(runner.id, { onSuccess: () => setConfirm(undefined) })
                        }
                      >
                        {m.runnerConfirmRevoke({}, { locale })}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={revoke.isPending}
                        onClick={() => setConfirm(undefined)}
                      >
                        {t("review.cancel")}
                      </Button>
                    </>
                  ) : (
                    <Button
                      size="sm"
                      disabled={revoke.isPending}
                      onClick={() => {
                        revoke.reset();
                        setConfirm(runner.id);
                      }}
                    >
                      {m.runnerRevokeToken({}, { locale })}
                    </Button>
                  ))}
                {revoke.isError && confirm === runner.id && (
                  <p role="alert" className="text-sm text-destructive">
                    {m.runnerRevokeFailed({}, { locale })}
                  </p>
                )}
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <Notice>{m.runnerNone({}, { locale })}</Notice>
      )}
    </section>
  );
}

function RunnerStatus({ runner }: { runner: Runner }) {
  const { locale } = useMessages();
  const timestamp = runner.lastSeenAt && new Date(runner.lastSeenAt).toLocaleString(locale);
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
      <Badge tone={runner.online ? "positive" : "neutral"} dot>
        {(runner.online ? m.runnerOnline : m.runnerOffline)({}, { locale })}
      </Badge>
      {timestamp && runner.lastSeenAt ? (
        <time className="text-muted-foreground" dateTime={runner.lastSeenAt}>
          {m.runnerLastSeen({ time: timestamp }, { locale })}
        </time>
      ) : (
        <span className="text-muted-foreground">{m.runnerNeverConnected({}, { locale })}</span>
      )}
      {!runner.tokenPrefix && (
        <span className="text-destructive">{m.runnerTokenRevoked({}, { locale })}</span>
      )}
    </div>
  );
}

function RunnerExecutors({ runner }: { runner: Runner }) {
  const { t } = useMessages();
  const executors = [...new Set(runner.capabilities?.executors)];
  return (
    <div className="mt-3 text-sm">
      <p className="font-medium">{t("runner.executors")}</p>
      {executors.length ? (
        <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground">
          {executors.map((executor) => (
            <li key={executor} className="font-mono wrap-anywhere">
              {executor}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-1 text-muted-foreground">{t("runner.noExecutors")}</p>
      )}
    </div>
  );
}
