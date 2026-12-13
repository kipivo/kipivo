import { useTranslations } from "@kipivo/i18n/desktop";
import type { BotThread, BotThreadEdit } from "@kipivo/protocol/domain";
import { Badge, Button, Input } from "@kipivo/ui/web";
import { useEffect, useState } from "react";

import { type BotPanelProps as Base, scopeOf } from "./bot-panel";

type ThreadListProps = Base & {
  list: BotThread[];
  active?: string;
  onOpen: (id: string) => void;
  onChanged: (threads: BotThread[]) => void;
};
export function ThreadList({
  list,
  active,
  onOpen,
  onChanged,
  bot,
  rpc,
  perform,
  busy,
}: ThreadListProps) {
  const t = useTranslations();
  const [query, setQuery] = useState("");
  const [archived, setArchived] = useState(false);
  const [items, setItems] = useState<BotThread[]>([]);
  const [editing, setEditing] = useState<string>();
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState(false);
  const filtered = !!query.trim() || archived;
  useEffect(() => {
    if (!filtered) return;
    let stale = false;
    setItems([]);
    setError(false);
    const timer = setTimeout(
      () =>
        void rpc.botLibrary.threads({ ...scopeOf(bot), archived, query }).then(
          (rows) => {
            if (!stale) setItems(rows);
          },
          () => {
            if (!stale) setError(true);
          },
        ),
      150,
    );
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [bot, rpc, query, archived, list, filtered]);
  const edit = (item: BotThread, patch: Partial<BotThreadEdit>) =>
    void perform(async () => {
      const scope = scopeOf(bot);
      await rpc.botLibrary.editThread({ ...scope, threadId: item.threadId, ...patch });
      onChanged(await rpc.bots.threads(scope));
      setEditing(undefined);
      setConfirm(false);
      if (patch.archived === false) setArchived(false);
    });
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <Input
        type="search"
        aria-label={t("library.search")}
        placeholder={t("library.search")}
        value={query}
        maxLength={160}
        className="h-8 px-2.5 py-1 text-xs"
        onChange={(e) => setQuery(e.target.value)}
      />
      <div className="grid grid-cols-2 gap-0.5 rounded-lg bg-muted/70 p-0.5">
        {([false, true] as const).map((value) => {
          const selected = archived === value;
          return (
            <Button
              size="sm"
              key={String(value)}
              disabled={busy}
              variant="ghost"
              className={
                selected
                  ? "h-6 bg-card text-xs font-medium text-foreground shadow-xs hover:bg-card"
                  : "h-6 text-xs text-muted-foreground hover:text-foreground"
              }
              onClick={() => {
                setArchived(value);
                setEditing(undefined);
                setConfirm(false);
              }}
            >
              {t(value ? "library.archived" : "library.active")}
            </Button>
          );
        })}
      </div>
      {filtered && !items.length && (
        <p className="px-1 py-2 text-xs text-muted-foreground">
          {t(error ? "bot.error" : "library.empty")}
        </p>
      )}
      <div className="flex flex-col gap-0.5">
        {(filtered ? items : list).map((item) => {
          const isCurrent = item.threadId === active;
          return (
            <div className="space-y-1" key={item.threadId}>
              <div className="group flex items-center gap-0.5">
                <Button
                  size="sm"
                  disabled={busy}
                  title={item.title}
                  variant="ghost"
                  className={`h-8 min-w-0 flex-1 justify-start gap-1.5 text-xs ${
                    isCurrent
                      ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
                      : "text-sidebar-foreground/85 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground"
                  }`}
                  onClick={() => {
                    if (archived) {
                      setEditing(item.threadId);
                      return;
                    }
                    onOpen(item.threadId);
                  }}
                >
                  {item.pinned && (
                    <Badge size="sm" tone="neutral" className="shrink-0">
                      {t("library.pinned")}
                    </Badge>
                  )}
                  <span className="truncate">{item.title}</span>
                </Button>
                <Button
                  size="sm"
                  disabled={busy}
                  variant="ghost"
                  className="h-7 shrink-0 px-1.5 text-[11px] text-muted-foreground opacity-70 hover:text-foreground group-hover:opacity-100"
                  onClick={() => {
                    setConfirm(false);
                    if (archived) edit(item, { archived: false });
                    else setEditing(editing === item.threadId ? undefined : item.threadId);
                  }}
                >
                  {t(archived ? "library.restore" : "library.manage")}
                </Button>
              </div>
              {item.threadId === editing &&
                (archived ? (
                  <p className="rounded-control border border-border bg-card p-2 text-xs break-words">
                    {item.title}
                  </p>
                ) : confirm ? (
                  <div className="space-y-2 rounded-control border border-border bg-card p-2.5 text-xs shadow-xs">
                    <p className="text-muted-foreground">{t("library.archiveText")}</p>
                    <div className="flex gap-1.5">
                      <Button
                        size="sm"
                        variant="destructive"
                        disabled={busy}
                        onClick={() => edit(item, { archived: true })}
                      >
                        {t("library.confirm")}
                      </Button>
                      <Button
                        size="sm"
                        disabled={busy}
                        variant="ghost"
                        onClick={() => setConfirm(false)}
                      >
                        {t("common.cancel")}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <form
                    className="space-y-2 rounded-control border border-border bg-card p-2.5 shadow-xs"
                    onSubmit={(e) => {
                      e.preventDefault();
                      edit(item, { title: String(new FormData(e.currentTarget).get("title")) });
                    }}
                  >
                    <Input
                      className="h-8 px-2 py-1 text-xs"
                      name="title"
                      aria-label={t("library.threadTitle")}
                      required
                      maxLength={96}
                      defaultValue={item.title}
                    />
                    <div className="flex flex-wrap gap-1">
                      <Button size="sm" type="submit" disabled={busy}>
                        {t("library.rename")}
                      </Button>
                      <Button
                        size="sm"
                        type="button"
                        disabled={busy}
                        variant="secondary"
                        onClick={() => edit(item, { pinned: !item.pinned })}
                      >
                        {t(item.pinned ? "library.unpin" : "library.pin")}
                      </Button>
                      <Button
                        size="sm"
                        type="button"
                        disabled={busy}
                        variant="ghost"
                        onClick={() => setConfirm(true)}
                      >
                        {t("library.archive")}
                      </Button>
                    </div>
                  </form>
                ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}
