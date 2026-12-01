import { keys } from "@kipivo/client/react";
import { Button, Dialog } from "@kipivo/ui";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useMessages } from "../shared";
import { useConsole } from "./context";
import { SidebarIcon } from "./sidebar-icon";

const titles = {
  approval_pending: "inbox.approval",
  run_completed: "inbox.runCompleted",
  run_failed: "inbox.runFailed",
  routine_report: "inbox.routine",
  budget_alert: "inbox.budget",
} as const;

export function useWorkspaceNotifications(workspaceId: string) {
  const { client } = useConsole();
  return useInfiniteQuery({
    queryKey: [...keys.workspace(workspaceId), "notifications"],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ signal, pageParam }) =>
      client.rpc.notifications.list({ workspaceId, before: pageParam }, { signal }),
    getNextPageParam: ({ nextCursor }) => nextCursor ?? undefined,
  });
}

export function Inbox({
  workspaceId,
  compact = false,
  surface = "ghost",
}: {
  workspaceId: string;
  compact?: boolean;
  surface?: "ghost" | "panel";
}) {
  const { t, locale } = useMessages();
  const {
    client,
    navigation: { navigate },
  } = useConsole();
  const [open, setOpen] = useState(false);
  const cache = useQueryClient();
  const trigger = useRef<HTMLButtonElement>(null);
  const queryKey = [...keys.workspace(workspaceId), "notifications"];
  const inbox = useWorkspaceNotifications(workspaceId);
  const unread = inbox.data?.pages[0]?.unread ?? 0;
  const all = useMutation({
    mutationFn: () => client.rpc.notifications.markAllRead({ workspaceId }),
    onSuccess: () => cache.invalidateQueries({ queryKey }),
  });
  const visit = useMutation({
    mutationFn: async ({ id, targetPath }: { id: string; targetPath: string }) => {
      await client.rpc.notifications.markRead({ workspaceId, notificationId: id });
      await navigate(targetPath);
    },
    onSuccess: () => {
      setOpen(false);
      void cache.invalidateQueries({ queryKey });
    },
  });
  return (
    <>
      <Button
        ref={trigger}
        variant={surface === "panel" ? "secondary" : "ghost"}
        size="sm"
        className={
          compact
            ? `relative size-8 shrink-0 px-0 text-muted-foreground hover:text-foreground ${surface === "panel" ? "shadow-xs" : ""}`
            : "relative justify-start px-2 text-muted-foreground hover:text-foreground"
        }
        aria-label={t("inbox.title")}
        aria-haspopup="dialog"
        title={t("inbox.title")}
        onClick={() => setOpen(true)}
      >
        <SidebarIcon name="bell" />
        {!compact && <span>{t("inbox.title")}</span>}
        {unread > 0 && (
          <span
            className={
              compact
                ? "absolute top-1.5 right-1.5 size-2 rounded-full bg-destructive ring-2 ring-card"
                : "ml-auto rounded-full bg-destructive/10 px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-destructive"
            }
          >
            {compact ? <span className="sr-only">{unread}</span> : unread}
          </span>
        )}
      </Button>
      {open && (
        <Dialog open={open} onOpenChange={setOpen} returnFocus={trigger} title={t("inbox.title")}>
          <div className="grid gap-3">
            <Button
              size="sm"
              className="justify-self-end"
              disabled={!unread || all.isPending}
              onClick={() => all.mutate()}
            >
              {t("inbox.markAll")}
            </Button>
            {(inbox.isError || all.isError || visit.isError) && (
              <p role="alert" className="text-sm text-destructive">
                {t("settings.failed")}
              </p>
            )}
            <ul className="max-h-[55dvh] divide-y divide-border overflow-auto overscroll-contain">
              {inbox.data?.pages
                .flatMap(({ items }) => items)
                .map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      className="grid w-full gap-1 rounded-control px-3 py-2.5 text-left hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
                      disabled={visit.isPending}
                      onClick={() => visit.mutate(item)}
                    >
                      <span
                        className={item.readAt ? "text-sm" : "text-sm font-semibold text-primary"}
                      >
                        {t(titles[item.kind])}
                      </span>
                      {item.body && <span className="text-sm">{item.body}</span>}
                      <time className="text-xs text-muted-foreground" dateTime={item.createdAt}>
                        {new Date(item.createdAt).toLocaleString(locale)}
                      </time>
                    </button>
                  </li>
                ))}
            </ul>
            {!inbox.data?.pages.some(({ items }) => items.length) && (
              <p className="text-sm text-muted-foreground">
                {t(inbox.isPending ? "palette.loading" : "inbox.empty")}
              </p>
            )}
            {inbox.hasNextPage && (
              <Button
                size="sm"
                disabled={inbox.isFetchingNextPage}
                onClick={() => void inbox.fetchNextPage()}
              >
                {t("files.more")}
              </Button>
            )}
          </div>
        </Dialog>
      )}
    </>
  );
}
