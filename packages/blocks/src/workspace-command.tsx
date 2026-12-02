import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { useQuery } from "@tanstack/react-query";
import { keys } from "@kipivo/client/react";
import { useProjectReviews, type KipivoClient } from "@kipivo/client/react";
import { Button, Command, Dialog, useToast, type CommandItem } from "@kipivo/ui";
import { useEffect, useRef, useState, type ReactNode } from "react";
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
  const { t } = useLocale();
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
                toast({ title: t(m.paletteNavigationFailed), kind: "error" }),
              );
            }
          }}
        />
      )}
      {mode === "dispatch" && (
        <Dialog
          open
          title={t(m.paletteDispatch)}
          returnFocus={previousFocus}
          onOpenChange={(open) => {
            if (!open) close();
          }}
        >
          {dispatch(close)}
          <div className="mt-3 flex justify-end">
            <Button onClick={close}>{t(m.reviewCancel)}</Button>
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
  const { t } = useLocale();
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
    message: m.searchMessage,
    task: m.searchTask,
    run: m.searchRun,
    memory: m.searchMemory,
  } as const;
  const pendingReviews: CommandItem[] = reviews.map(({ run, task, projectName }) => ({
    id: consolePaths.run(workspaceId, task.projectId, task.id, run.id),
    label: task.title,
    detail: projectName,
  }));
  const status =
    error || results.isError
      ? t(m.paletteLoadFailed)
      : pending || (input.trim() && (input.trim().slice(0, 120) !== q || results.isFetching))
        ? t(m.paletteLoading)
        : undefined;
  return (
    <Command
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title={t(m.paletteTitle)}
      placeholder={t(m.paletteSearch)}
      empty={t(m.paletteEmpty)}
      closeLabel={t(m.paletteClose)}
      status={status}
      returnFocus={returnFocus}
      onQuery={setInput}
      groups={[
        {
          label: t(m.searchHistory),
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
        {
          label: t(m.paletteActions),
          items: [{ id: dispatchId, label: t(m.paletteDispatch) }],
        },
        {
          label: t(m.paletteProjects),
          items: projects.map((project) => ({
            id: consolePaths.project(workspaceId, project.id),
            label: project.name,
          })),
        },
        { label: t(m.paletteReviews), items: pendingReviews },
      ].filter((group) => group.items.length)}
      onSelect={(item) => onSelect(item.target ?? item.id)}
    />
  );
}
