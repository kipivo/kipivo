import { useTranslations } from "@kipivo/i18n/desktop";
import { Button } from "@kipivo/ui/web";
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
    <aside className="flex w-56 shrink-0 flex-col gap-2 overflow-auto border-r border-border bg-muted/20 p-3">
      <div className="flex items-center justify-between">
        <strong className="text-sm">{t("bot.title")}</strong>
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => {
            onRefresh();
            void perform(refresh);
          }}
        >
          {t("common.refresh")}
        </Button>
      </div>
      <Button
        size="sm"
        variant="secondary"
        disabled={busy}
        onClick={() => {
          setCreating(true);
          setError(undefined);
        }}
      >
        {t("bot.add")}
      </Button>
      {bots.map((b) => (
        <Button
          key={b.id}
          size="sm"
          title={b.name}
          aria-pressed={!creating && b.id === bot?.id}
          className="w-full min-w-0 justify-start aria-pressed:bg-muted aria-pressed:text-foreground"
          variant="ghost"
          disabled={busy}
          onClick={() => void perform(() => load(b))}
        >
          {!creating && b.id === bot?.id && (
            <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-foreground" />
          )}
          {b.avatar && (
            <span aria-hidden="true" className="mr-1.5 max-w-12 truncate">
              {b.avatar}
            </span>
          )}
          <span className="truncate">{b.name}</span>
          {b.disabled && <span className="ml-auto text-xs">{t("library.disabled")}</span>}
        </Button>
      ))}
      {bot && !bot.disabled && !creating && (
        <>
          <hr className="my-1 border-border" />
          <Button size="sm" disabled={busy} onClick={() => switchTo(bot, threads)}>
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
