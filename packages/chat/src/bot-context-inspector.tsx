import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { keys } from "@kipivo/client/react";
import { isTerminal, type RpcOutput } from "@kipivo/protocol";
import { Button, Notice } from "@kipivo/ui";
import {
  ArrowRight01Icon,
  BotIcon,
  Cancel01Icon,
  Folder01Icon,
  GitBranchIcon,
  GitCommitIcon,
  Icon,
  LaptopIcon,
  ServerStack01Icon,
} from "@kipivo/ui/icons";
import { useQueries, useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useConsole } from "@kipivo/blocks";
import { OpenWorktree } from "@kipivo/blocks/chat-support";
import { CopyTextButton } from "@kipivo/diff/copy-text-button";
import { RunBadge } from "@kipivo/diff/shared";
import { RunElapsed } from "@kipivo/diff/timeline";
import { getRunLineage, type ActiveRun } from "./workbench-data";

type Bot = RpcOutput["bots"]["get"];
const computerStateLabels = {
  suspended: m.computerStateSuspended,
  starting: m.computerStateStarting,
  running: m.computerStateRunning,
  failed: m.computerStateFailed,
};

export function BotContextInspector({
  bot,
  project,
  active,
  onClose,
  onOpenRun,
}: {
  bot: Bot;
  project?: string;
  active: readonly ActiveRun[];
  onClose: () => void;
  onOpenRun: (id: string, trigger: HTMLButtonElement, title?: string) => void;
}) {
  const { client } = useConsole();
  const { t } = useLocale();
  const { workspaceId, id: botId, defaultProjectId, sandboxComputerId, preferredRunnerId } = bot;
  const recent = useQuery(client.queries.botRuns(workspaceId, botId, 16));
  const extra = recent.isPending
    ? []
    : active.filter(({ id }) => !recent.data?.some((run) => run.id === id));
  const details = useQueries({
    queries: extra.map(({ id }) => client.queries.run(workspaceId, id)),
  });
  const { current, lineage } = getRunLineage(
    recent.data ?? [],
    active,
    details.map(({ data }, index) => data && { ...data, title: extra[index]?.title }),
  );
  const runners = useQuery(client.queries.runners(workspaceId));
  const bindings = useQuery({
    ...client.queries.bindings(workspaceId, defaultProjectId ?? ""),
    enabled: !!defaultProjectId && !sandboxComputerId && !current?.runnerId,
  });
  const computers = useQuery({
    queryKey: [...keys.workspace(workspaceId), "sandbox-computers"],
    queryFn: ({ signal }) => client.rpc.sandbox.list({ workspaceId }, { signal }),
    enabled: !!sandboxComputerId && !current?.runnerId,
  });
  const candidates = new Set(bindings.data?.map(({ runnerId }) => runnerId));
  const runner = current?.runnerId
    ? runners.data?.find(({ id }) => id === current.runnerId)
    : runners.data?.find(
        ({ id, kind, online }) =>
          kind === "local" &&
          (preferredRunnerId ? id === preferredRunnerId : online) &&
          candidates.has(id),
      );
  const computer = computers.data?.find(({ id }) => id === sandboxComputerId);
  const sandbox = runner ? runner.kind === "sandbox" : !!sandboxComputerId;
  const runnerState = runner
    ? t(runner.online ? m.runnerOnline : m.runnerOffline)
    : computer
      ? t(computerStateLabels[computer.state])
      : undefined;
  const commit = current?.mergedSha ?? current?.headSha;
  const canOpenWorktree = current && !sandbox;
  const activeLineage = lineage.filter(({ run }) => !isTerminal(run.status)).length;
  return (
    <>
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3.5 py-2">
        <h2 className="text-sm font-semibold">{t(m.botContext)}</h2>
        <Button
          size="sm"
          variant="ghost"
          className="size-8 px-0 text-muted-foreground hover:text-foreground"
          aria-label={t(m.botCloseContext)}
          title={t(m.botCloseContext)}
          onClick={onClose}
        >
          <Icon icon={Cancel01Icon} size={15} aria-hidden />
        </Button>
      </header>
      <div className="min-h-0 overflow-y-auto overscroll-contain">
        <ContextSection title={t(m.botEnvironment)}>
          <div className="flex items-center gap-2">
            <Icon
              icon={Folder01Icon}
              size={15}
              aria-hidden
              className="shrink-0 text-muted-foreground"
            />
            <span className="min-w-0 truncate font-medium" title={project}>
              {project ?? t(m.botNoDefaultProject)}
            </span>
          </div>
          <div className="flex items-start gap-2">
            <Icon
              icon={sandbox ? ServerStack01Icon : LaptopIcon}
              size={15}
              aria-hidden
              className="mt-0.5 shrink-0 text-muted-foreground"
            />
            <div className="grid min-w-0 gap-0.5">
              <span className="truncate font-medium" title={runner?.name ?? computer?.name}>
                {runner?.name ?? computer?.name ?? t(sandbox ? m.botSandboxRunner : m.botNoRunner)}
              </span>
              {runnerState && (
                <span className={runner?.online ? "text-success" : "text-muted-foreground"}>
                  {t(sandbox ? m.botSandboxRunner : m.computerLocal)} · {runnerState}
                </span>
              )}
            </div>
          </div>
          {canOpenWorktree && <OpenWorktree run={current} compact />}
        </ContextSection>
        <ContextSection title={t(m.botGitChanges)}>
          {current ? (
            <>
              {current.branch && (
                <div className="flex items-center gap-2">
                  <Icon
                    icon={GitBranchIcon}
                    size={15}
                    aria-hidden
                    className="shrink-0 text-muted-foreground"
                  />
                  <span className="sr-only">{t(m.botBranch)}</span>
                  <code className="min-w-0 flex-1 truncate" title={current.branch}>
                    {current.branch}
                  </code>
                  <CopyTextButton text={current.branch} label={t(m.copyBranch)} iconOnly />
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2">
                {commit && (
                  <span className="inline-flex items-center gap-1.5" title={commit}>
                    <Icon
                      icon={GitCommitIcon}
                      size={15}
                      aria-hidden
                      className="shrink-0 text-muted-foreground"
                    />
                    <span className="sr-only">{t(m.botCommit)}</span>
                    <code>{commit.slice(0, 8)}</code>
                    <CopyTextButton text={commit} label={t(m.copyCommit)} iconOnly />
                  </span>
                )}
                {current.status === "completed" && current.deliveryMode === "keep_branch" ? (
                  <span className="text-success">{t(m.reviewBranchKept)}</span>
                ) : (
                  <RunBadge status={current.status} />
                )}
              </div>
              <Button
                size="sm"
                variant="secondary"
                aria-haspopup="dialog"
                className="justify-between px-2.5 text-xs"
                onClick={(event) => onOpenRun(current.id, event.currentTarget, current.title)}
              >
                {t(m.botReviewDiff)}
                <Icon icon={ArrowRight01Icon} size={14} aria-hidden />
              </Button>
            </>
          ) : (
            <p className="text-muted-foreground">{t(m.botNoChanges)}</p>
          )}
        </ContextSection>
        <ContextSection
          title={t(m.botLineage)}
          aside={
            activeLineage > 0 ? (
              <span className="inline-flex items-center gap-1 font-medium text-info tabular-nums">
                <span aria-hidden className="size-1.5 rounded-full bg-current" />
                {t(m.botExecutionActive, { count: activeLineage })}
              </span>
            ) : lineage.length > 0 ? (
              <span className="tabular-nums text-muted-foreground">{lineage.length}</span>
            ) : undefined
          }
        >
          {recent.isError && (
            <Notice retry={() => void recent.refetch()} retryLabel={t(m.commonTryAgain)}>
              {t(m.botLoadRunFailed)}
            </Notice>
          )}
          {lineage.length ? (
            <ul className="-mx-1.5 grid gap-0.5">
              {lineage.map(({ run, depth }) => {
                const title = run.title ?? run.subagentLabel ?? t(m.botBackgroundRun);
                const metadata = [
                  run.subagentLabel === title ? undefined : run.subagentLabel,
                  run.executor,
                  run.model,
                ]
                  .filter(Boolean)
                  .join(" · ");
                return (
                  <li
                    key={run.id}
                    className={depth ? "ms-2 border-s border-border ps-1.5" : undefined}
                  >
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-haspopup="dialog"
                      className="h-auto w-full min-w-0 items-start justify-start gap-2 px-1.5 py-1.5 text-left text-xs font-normal"
                      title={title}
                      onClick={(event) => onOpenRun(run.id, event.currentTarget, title)}
                    >
                      <Icon
                        icon={run.subagentLabel || run.parentMessageId ? BotIcon : GitBranchIcon}
                        size={14}
                        aria-hidden
                        className="mt-0.5 shrink-0 text-muted-foreground"
                      />
                      <span className="grid min-w-0 flex-1 gap-1">
                        <span className="truncate font-semibold">{title}</span>
                        {metadata && (
                          <span className="truncate text-muted-foreground" title={metadata}>
                            {metadata}
                          </span>
                        )}
                        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <RunBadge status={run.status} />
                          {run.startedAt && (run.finishedAt || !isTerminal(run.status)) && (
                            <RunElapsed start={run.startedAt} end={run.finishedAt ?? null} />
                          )}
                        </span>
                      </span>
                    </Button>
                  </li>
                );
              })}
            </ul>
          ) : recent.isPending ? (
            <p role="status" className="text-muted-foreground">
              {t(m.botLoadingRuns)}
            </p>
          ) : (
            !recent.isError && <p className="text-muted-foreground">{t(m.botNoRuns)}</p>
          )}
        </ContextSection>
      </div>
    </>
  );
}

function ContextSection({
  title,
  aside,
  children,
}: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2.5 border-b border-border px-3.5 py-3 text-xs last:border-b-0">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold text-muted-foreground">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}
