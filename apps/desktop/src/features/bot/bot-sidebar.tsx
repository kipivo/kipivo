import { useTranslations } from "@kipivo/i18n/desktop";
import { Avatar, Badge, Button, Separator } from "@kipivo/ui/web";
import { ThreadList } from "./thread-list";
import type { BotPaneState } from "./use-bot-pane";

export function BotSidebar({
  pane,
  controls: { perform, busy, rpc, onRefresh },
  refresh,
  bots,
  creating,
  bot,
  load,
  switchTo,
  threads,
  thread,
  openThread,
}: NonNullable<BotPaneState["sidebar"]>) {
  const { setCreating, setError, setThreads } = pane;

  const t = useTranslations();
  return (
    <aside className="flex w-60 shrink-0 flex-col gap-2 overflow-auto border-r border-sidebar-border bg-sidebar p-3 xl:w-64">
      <div className="flex items-center justify-between gap-1 px-1">
        <strong className="mr-auto text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
          {t("bot.title")}
        </strong>
        <Button
          size="sm"
          variant="ghost"
          className="size-7 p-0 text-muted-foreground hover:text-foreground"
          aria-label={t("common.refresh")}
          title={t("common.refresh")}
          disabled={busy}
          onClick={() => {
            onRefresh();
            void perform(refresh);
          }}
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            width="14"
            height="14"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          >
            <path d="M20 11a8 8 0 1 0-2.3 6.7M20 5v6h-6" />
          </svg>
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
          disabled={busy}
          onClick={() => {
            setCreating(true);
            setError(undefined);
          }}
        >
          {t("bot.add")}
        </Button>
      </div>
      <div className="flex flex-col gap-1">
        {bots.map((b) => {
          const active = !creating && b.id === bot?.id;
          return (
            <Button
              key={b.id}
              size="sm"
              title={b.name}
              aria-pressed={active}
              className={`h-9 w-full min-w-0 justify-start gap-2 text-sm transition-colors ${
                active
                  ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground shadow-xs"
                  : "text-sidebar-foreground hover:bg-sidebar-accent/60"
              }`}
              variant="ghost"
              disabled={busy}
              onClick={() => void perform(() => load(b))}
            >
              <span
                aria-hidden="true"
                className={`size-1.5 shrink-0 rounded-full ${active ? "bg-sidebar-primary" : "bg-transparent"}`}
              />
              {b.avatar ? (
                <span
                  aria-hidden="true"
                  className="grid size-5 shrink-0 place-items-center truncate rounded-md bg-muted text-xs"
                >
                  {b.avatar}
                </span>
              ) : (
                <Avatar aria-hidden="true" kind="agent" seed={b.id} name={b.name} size={20} />
              )}
              <span className="truncate">{b.name}</span>
              {b.disabled && (
                <Badge size="sm" tone="neutral" className="ml-auto">
                  {t("library.disabled")}
                </Badge>
              )}
            </Button>
          );
        })}
      </div>
      {bot && !bot.disabled && !creating && (
        <>
          <Separator className="my-1" />
          <Button
            variant="secondary"
            icon={
              <svg
                aria-hidden="true"
                width="15"
                height="15"
                viewBox="0 0 16 16"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
              >
                <path d="M8 3v10M3 8h10" />
              </svg>
            }
            className="h-9 w-full justify-center shadow-xs"
            disabled={busy}
            onClick={() => switchTo(bot, threads)}
          >
            {t("bot.new")}
          </Button>
          <ThreadList
            key={bot.id}
            bot={bot}
            rpc={rpc}
            busy={busy}
            perform={perform}
            list={threads}
            active={thread}
            onOpen={openThread}
            onChanged={(items) => {
              if (thread && !items.some((item) => item.threadId === thread)) switchTo(bot, items);
              else setThreads(items);
            }}
          />
        </>
      )}
    </aside>
  );
}
