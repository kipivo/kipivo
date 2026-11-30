import { useProjectReviews, type KipivoClient } from "@kipivo/client/react";
import { Button, Command, Dialog, useToast, type CommandItem } from "@kipivo/ui";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useMessages } from "./shared";
import { consolePaths } from "./console-paths";

const dispatchId = "dispatch";

export function WorkspaceCommand({
  client,
  workspaceId,
  navigate,
  dispatch,
  renderTrigger,
}: {
  client: KipivoClient;
  workspaceId: string;
  navigate: (path: string) => Promise<void>;
  dispatch: (onDispatched: () => void) => ReactNode;
  renderTrigger: (open: (returnTo: HTMLElement) => void) => ReactNode;
}) {
  const { t } = useMessages();
  const toast = useToast();
  const [mode, setMode] = useState<"closed" | "search" | "dispatch">("closed");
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
      if (
        document.querySelector(
          'dialog:modal, [role="dialog"][data-open], [role="alertdialog"][data-open]',
        )
      )
        return;
      event.preventDefault();
      previousFocus.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setMode("search");
    }
    document.addEventListener("keydown", shortcut);
    return () => document.removeEventListener("keydown", shortcut);
  }, [mode]);

  return (
    <>
      {renderTrigger((returnTo) => {
        previousFocus.current = returnTo;
        setMode("search");
      })}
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
  const pendingReviews: CommandItem[] = reviews.map(({ run, task, projectName }) => ({
    id: consolePaths.run(workspaceId, task.projectId, task.id, run.id),
    label: task.title,
    detail: projectName,
  }));
  const status = error ? t("palette.loadFailed") : pending ? t("palette.loading") : undefined;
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
          items: projects.map((project) => ({
            id: consolePaths.project(workspaceId, project.id),
            label: project.name,
          })),
        },
        { label: t("palette.reviews"), items: pendingReviews },
      ].filter((group) => group.items.length)}
      onSelect={(item) => onSelect(item.id)}
    />
  );
}
