import { useQuery } from "@tanstack/react-query";
import { keys } from "@kipivo/client/react";
import { useProjectReviews, type KipivoClient } from "@kipivo/client/react";
import { Button, Command, Dialog, useToast, type CommandItem } from "@kipivo/ui";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useMessages } from "./shared";
import { consolePaths } from "./console-paths";
import { useConsoleUi } from "./store/console-ui";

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
  const mode = useConsoleUi((state) => state.commandMode);
  const returnFocusTarget = useConsoleUi((state) => state.commandReturnFocus);
  const openPalette = useConsoleUi((state) => state.openCommandPalette);
  const setMode = useConsoleUi((state) => state.setCommandMode);
  const close = useConsoleUi((state) => state.closeCommandPalette);
  const previousFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    previousFocus.current = returnFocusTarget;
  }, [returnFocusTarget]);

  useEffect(() => {
    return () => {
      close();
    };
  }, [close]);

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
      if (
        document.querySelector(
          'dialog:modal, [role="dialog"][data-open], [role="alertdialog"][data-open]',
        )
      )
        return;
      event.preventDefault();
      openPalette(document.activeElement instanceof HTMLElement ? document.activeElement : null);
    }
    document.addEventListener("keydown", shortcut);
    return () => document.removeEventListener("keydown", shortcut);
  }, [mode, openPalette]);

  return (
    <>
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
  const { projects, reviews, pending, error } = useProjectReviews(client, workspaceId);
  const [input, setInput] = useState("");
  const [q, setQuery] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setQuery(input.trim().slice(0, 120)), 180);
    return () => clearTimeout(timer);
  }, [input]);
  const results = useQuery({
    queryKey: [...keys.workspace(workspaceId), "search", q],
    queryFn: ({ signal }) => client.rpc.search.query({ workspaceId, q }, { signal }),
    enabled: !!q,
  });
  const kindLabel = {
    message: "search.message",
    task: "search.task",
    run: "search.run",
    memory: "search.memory",
  } as const;
  const pendingReviews: CommandItem[] = reviews.map(({ run, task, projectName }) => ({
    id: consolePaths.run(workspaceId, task.projectId, task.id, run.id),
    label: task.title,
    detail: projectName,
  }));
  const status =
    error || results.isError
      ? t("palette.loadFailed")
      : pending || (input.trim() && (input.trim().slice(0, 120) !== q || results.isFetching))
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
      onQuery={setInput}
      groups={[
        {
          label: t("search.history"),
          items:
            input.trim().slice(0, 120) === q && results.data
              ? results.data.map((hit) => ({
                  id: hit.kind + ":" + hit.id,
                  label: hit.title || t(kindLabel[hit.kind]),
                  detail: hit.excerpt,
                  detailMatches: hit.matches,
                  target: hit.targetPath,
                }))
              : [],
        },
        { label: t("palette.actions"), items: [{ id: dispatchId, label: t("palette.dispatch") }] },
        {
          label: t("palette.projects"),
          items: projects.map((project) => ({
            id: consolePaths.project(workspaceId, project.id),
            label: project.name,
          })),
        },
        { label: t("palette.reviews"), items: pendingReviews },
      ].filter((group) => group.items.length)}
      onSelect={(item) => onSelect(item.target ?? item.id)}
    />
  );
}
