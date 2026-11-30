import type { RpcOutput } from "@kipivo/protocol";
import { Button } from "@kipivo/ui";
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
  const { t } = useMessages();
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
        <Notice retry={inventory.refresh}>Could not load runners or their project bindings.</Notice>
      ) : inventory.pending ? (
        <Notice>Loading runners…</Notice>
      ) : inventory.runners.length ? (
        <ul className="grid gap-3">
          {inventory.runners.map((runner) => (
            <li
              key={runner.id}
              className="grid gap-3 rounded-panel border border-line bg-panel p-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]"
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
                <p className="text-sm font-medium">Bound projects</p>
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
                  <p className="mt-1 text-sm text-muted-foreground">No project bindings</p>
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
                        Confirm revoke
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={revoke.isPending}
                        onClick={() => setConfirm(undefined)}
                      >
                        Cancel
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
                      Revoke token
                    </Button>
                  ))}
                {revoke.isError && confirm === runner.id && (
                  <p role="alert" className="text-sm text-danger">
                    Could not revoke the token.
                  </p>
                )}
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <Notice>
          No runners registered. Use <code>kipivo login</code> to connect a machine.
        </Notice>
      )}
    </section>
  );
}

function RunnerStatus({ runner }: { runner: Runner }) {
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
      <span className={runner.online ? "text-positive" : "text-muted-foreground"}>
        {runner.online ? "Online" : "Offline"}
      </span>
      <span className="text-muted-foreground">
        {runner.lastSeenAt ? (
          <>
            Last seen{" "}
            <time dateTime={runner.lastSeenAt}>{new Date(runner.lastSeenAt).toLocaleString()}</time>
          </>
        ) : (
          "Never connected"
        )}
      </span>
      {!runner.tokenPrefix && <span className="text-danger">Token revoked</span>}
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
