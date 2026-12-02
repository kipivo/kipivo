import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { keys } from "@kipivo/client/react";
import { Button, Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@kipivo/ui";
import {
  Alert02Icon,
  CancelCircleIcon,
  CheckmarkCircle02Icon,
  Clock01Icon,
  Icon,
  Notification01Icon,
} from "@kipivo/ui/icons";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useConsole } from "./context";
import { SidebarIcon } from "./sidebar-icon";

const kindMeta = {
  approval_pending: {
    title: m.inboxApproval,
    icon: Alert02Icon,
    tone: "text-warning",
  },
  run_completed: {
    title: m.inboxRunCompleted,
    icon: CheckmarkCircle02Icon,
    tone: "text-success",
  },
  run_failed: {
    title: m.inboxRunFailed,
    icon: CancelCircleIcon,
    tone: "text-destructive",
  },
  routine_report: {
    title: m.inboxRoutine,
    icon: Clock01Icon,
    tone: "text-info",
  },
  budget_alert: {
    title: m.inboxBudget,
    icon: Alert02Icon,
    tone: "text-warning",
  },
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
  placement = "topbar",
}: {
  workspaceId: string;
  compact?: boolean;
  surface?: "ghost" | "panel";
  placement?: "sidebar" | "topbar";
}) {
  const { locale, t } = useLocale();
  const {
    client,
    navigation: { navigate },
  } = useConsole();
  const [open, setOpen] = useState(false);
  const cache = useQueryClient();
  const queryKey = [...keys.workspace(workspaceId), "notifications"];
  const inbox = useWorkspaceNotifications(workspaceId);
  const items = inbox.data?.pages.flatMap((page) => page.items) ?? [];
  const unread = inbox.data?.pages[0]?.unread ?? 0;
  const isSidebar = placement === "sidebar";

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
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        openOnHover={isSidebar}
        delay={150}
        closeDelay={220}
        render={
          <Button
            variant={surface === "panel" ? "secondary" : "ghost"}
            size="sm"
            className={
              compact
                ? `relative size-8 shrink-0 px-0 text-muted-foreground hover:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground ${surface === "panel" ? "shadow-xs" : ""}`
                : "relative justify-start px-2 text-muted-foreground hover:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground"
            }
            aria-label={t(m.inboxTitle)}
            title={isSidebar ? undefined : t(m.inboxTitle)}
          >
            <SidebarIcon name="bell" />
            {!compact && <span>{t(m.inboxTitle)}</span>}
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
        }
      />
      <PopoverContent
        side={isSidebar ? "right" : "bottom"}
        align={isSidebar ? "start" : "end"}
        sideOffset={isSidebar ? 10 : 8}
        className="w-[min(22rem,calc(100vw-1rem))] origin-(--transform-origin) overflow-hidden p-0 transition-[opacity,transform] duration-150 data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0"
      >
        <div className="flex items-center justify-between gap-2 border-b border-border px-3.5 py-2.5">
          <PopoverTitle className="flex min-w-0 items-center gap-2 text-sm font-semibold text-foreground">
            <span className="truncate">{t(m.inboxTitle)}</span>
            {unread > 0 && (
              <span className="rounded-full bg-destructive/10 px-1.5 py-0.5 text-[11px] leading-none font-medium tabular-nums text-destructive">
                {unread}
              </span>
            )}
          </PopoverTitle>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
            disabled={!unread || all.isPending}
            onClick={() => all.mutate()}
          >
            {t(m.inboxMarkAll)}
          </Button>
        </div>

        {(inbox.isError || all.isError || visit.isError) && (
          <p
            role="alert"
            className="border-b border-border bg-destructive/5 px-3.5 py-2 text-xs text-destructive"
          >
            {t(m.settingsFailed)}
          </p>
        )}

        {items.length > 0 ? (
          <ul className="max-h-[min(26rem,60dvh)] divide-y divide-border/70 overflow-y-auto overscroll-contain p-1.5">
            {items.map((item) => {
              const meta = kindMeta[item.kind];
              const isUnread = !item.readAt;
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    className="group flex w-full cursor-pointer items-start gap-2.5 rounded-control px-2.5 py-2.5 text-left transition-colors hover:bg-accent/70 focus-visible:outline-2 focus-visible:outline-ring"
                    disabled={visit.isPending}
                    onClick={() => visit.mutate(item)}
                  >
                    <span
                      className={`mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md bg-muted/70 ${meta.tone}`}
                    >
                      <Icon icon={meta.icon} size={14} aria-hidden />
                    </span>
                    <span className="grid min-w-0 flex-1 gap-0.5">
                      <span className="flex items-center gap-1.5">
                        <span
                          className={`truncate text-sm ${
                            isUnread
                              ? "font-semibold text-foreground"
                              : "font-medium text-foreground/80"
                          }`}
                        >
                          {t(meta.title)}
                        </span>
                        {isUnread && (
                          <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-primary" />
                        )}
                      </span>
                      {item.body && (
                        <span className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                          {item.body}
                        </span>
                      )}
                      <time
                        className="text-[11px] tabular-nums text-muted-foreground"
                        dateTime={item.createdAt}
                      >
                        {new Date(item.createdAt).toLocaleString(locale)}
                      </time>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="flex flex-col items-center gap-2 px-4 py-8 text-center">
            <span className="flex size-9 items-center justify-center rounded-full bg-muted text-muted-foreground">
              <Icon icon={Notification01Icon} size={18} aria-hidden />
            </span>
            <p className="text-xs text-muted-foreground">
              {t(inbox.isPending ? m.paletteLoading : m.inboxEmpty)}
            </p>
          </div>
        )}

        {inbox.hasNextPage && (
          <div className="border-t border-border p-1.5">
            <Button
              size="sm"
              variant="ghost"
              className="w-full text-xs text-muted-foreground hover:text-foreground"
              disabled={inbox.isFetchingNextPage}
              onClick={() => void inbox.fetchNextPage()}
            >
              {t(m.fileLibraryMore)}
            </Button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
