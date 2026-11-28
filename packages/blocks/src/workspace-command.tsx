import type { KipivoClient } from "@kipivo/client/react";
import { Button, Command, Dialog, useToast, type CommandItem } from "@kipivo/ui";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useMessages } from "./shared";
import { workbenchPaths } from "./workbench-paths";

const dispatchId = "dispatch";

export function WorkspaceCommand({
  client,
  workspaceId,
  navigate,
  dispatch,
}: {
  client: KipivoClient;
  workspaceId: string;
  navigate: (path: string) => Promise<void>;
  dispatch: (onDispatched: () => void) => ReactNode;
}) {
  const { t } = useMessages();
  const toast = useToast();
  const [mode, setMode] = useState<"closed" | "search" | "dispatch">("closed");
  const trigger = useRef<HTMLButtonElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const close = () => setMode("closed");

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        event.altKey ||
        event.shiftKey ||
        !(event.metaKey || event.ctrlKey) ||
        event.key.toLowerCase() !== "k" ||
        mode !== "closed"
      )
        return;
      if (document.querySelector('[role="dialog"][data-open], [role="alertdialog"][data-open]'))
        return;
      event.preventDefault();
      previousFocus.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : trigger.current;
      setMode("search");
    }
    document.addEventListener("keydown", shortcut);
    return () => document.removeEventListener("keydown", shortcut);
  }, [mode]);

  return (
    <>
      <Button
        ref={trigger}
        size="sm"
        variant="ghost"
        className="ml-auto"
        aria-keyshortcuts="Meta+K Control+K"
        onClick={() => {
          previousFocus.current = trigger.current;
          setMode("search");
        }}
      >
        {t("palette.title")}
        <kbd
          aria-hidden="true"
          className="rounded-control border border-line px-1.5 font-mono text-xs font-normal text-muted-foreground"
        >
          ⌘/Ctrl K
        </kbd>
      </Button>
      {mode === "search" && (
        <Palette
          client={client}
          workspaceId={workspaceId}
          returnFocus={previousFocus}
          close={close}
          onSelect={(id) => {
            if (id === dispatchId) {
              setMode("dispatch");
            } else {
              close();
              void navigate(id).catch(() =>
                toast({ title: t("palette.navigationFailed"), kind: "error" }),
              );
            }
          }}
        />
      )}
      {mode === "dispatch" && (
        <Dialog
          open
          title={t("palette.dispatch")}
          returnFocus={previousFocus}
          onOpenChange={(open) => {
            if (!open) close();
          }}
        >
          {dispatch(close)}
          <div className="mt-3 flex justify-end">
            <Button onClick={close}>{t("review.cancel")}</Button>
          </div>
        </Dialog>
      )}
    </>
  );
}

function Palette({
  client,
  workspaceId,
  returnFocus,
  close,
  onSelect,
}: {
  client: KipivoClient;
  workspaceId: string;
  returnFocus: React.RefObject<HTMLElement | null>;
  close: () => void;
  onSelect: (id: string) => void;
}) {
  const { t } = useMessages();
  const projects = useQuery(client.queries.projects(workspaceId));
  const tasks = useQueries({
    queries: (projects.data ?? []).map((project) => client.queries.tasks(workspaceId, project.id)),
    combine: (results) => ({
      data: results.flatMap(({ data }) => data?.filter((task) => task.status === "open") ?? []),
      pending: results.some((result) => result.isPending),
      error: results.some((result) => result.isError),
    }),
  });
  const runs = useQueries({
    queries: tasks.data.map((task) => client.queries.runs(workspaceId, task.id)),
    combine: (results) => ({
      data: results.flatMap(
        ({ data }) => data?.filter((run) => run.status === "awaiting_review") ?? [],
      ),
      pending: results.some((result) => result.isPending),
      error: results.some((result) => result.isError),
    }),
  });
  const projectById = new Map(projects.data?.map((project) => [project.id, project]));
  const taskById = new Map(tasks.data.map((task) => [task.id, task]));
  const pendingReviews: CommandItem[] = [];
  for (const run of [...runs.data].sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
    const task = taskById.get(run.taskId);
    if (task)
      pendingReviews.push({
        id: workbenchPaths.run(workspaceId, task.projectId, task.id, run.id),
        label: task.title,
        detail: projectById.get(task.projectId)?.name,
      });
  }
  const status =
    projects.isError || tasks.error || runs.error
      ? t("palette.loadFailed")
      : projects.isPending || tasks.pending || runs.pending
        ? t("palette.loading")
        : undefined;
  return (
    <Command
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title={t("palette.title")}
      placeholder={t("palette.search")}
      empty={t("palette.empty")}
      closeLabel={t("palette.close")}
      status={status}
      returnFocus={returnFocus}
      groups={[
        { label: t("palette.actions"), items: [{ id: dispatchId, label: t("palette.dispatch") }] },
        {
          label: t("palette.projects"),
          items: (projects.data ?? []).map((project) => ({
            id: workbenchPaths.project(workspaceId, project.id),
            label: project.name,
          })),
        },
        { label: t("palette.reviews"), items: pendingReviews },
      ].filter((group) => group.items.length)}
      onSelect={(item) => onSelect(item.id)}
    />
  );
}
