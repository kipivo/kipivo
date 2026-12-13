import { useTranslations } from "@kipivo/i18n/desktop";
import type { BotThread, BotThreadEdit } from "@kipivo/protocol/domain";
import { Button } from "@kipivo/ui/web";
import { useEffect, useState } from "react";

import { type BotPanelProps as Base, field, scopeOf } from "./bot-panel";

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
    <>
      <input
        type="search"
        aria-label={t("library.search")}
        placeholder={t("library.search")}
        value={query}
        maxLength={160}
        className={field}
        onChange={(e) => setQuery(e.target.value)}
      />
      <div className="flex gap-1">
        {([false, true] as const).map((value) => (
          <Button
            size="sm"
            key={String(value)}
            disabled={busy}
            variant={archived === value ? "secondary" : "ghost"}
            onClick={() => {
              setArchived(value);
              setEditing(undefined);
              setConfirm(false);
            }}
          >
            {t(value ? "library.archived" : "library.active")}
          </Button>
        ))}
      </div>
      {filtered && !items.length && (
        <p className="text-xs text-muted-foreground">{t(error ? "bot.error" : "library.empty")}</p>
      )}
      {(filtered ? items : list).map((item) => (
        <div className="space-y-1" key={item.threadId}>
          <div className="flex items-center gap-1">
            <Button
              size="sm"
              disabled={busy}
              title={item.title}
              variant={item.threadId === active ? "secondary" : "ghost"}
              className="min-w-0 flex-1 justify-start"
              onClick={() => {
                if (archived) {
                  setEditing(item.threadId);
                  return;
                }
                onOpen(item.threadId);
              }}
            >
              {item.pinned && (
                <span className="mr-1 text-xs text-muted-foreground">{t("library.pinned")}</span>
              )}
              <span className="truncate">{item.title}</span>
            </Button>
            <Button
              size="sm"
              disabled={busy}
              variant="ghost"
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
              <p className="break-words text-sm">{item.title}</p>
            ) : confirm ? (
              <div className="space-y-1 text-xs">
                <p>{t("library.archiveText")}</p>
                <Button size="sm" disabled={busy} onClick={() => edit(item, { archived: true })}>
                  {t("library.confirm")}
                </Button>
                <Button size="sm" disabled={busy} variant="ghost" onClick={() => setConfirm(false)}>
                  {t("common.cancel")}
                </Button>
              </div>
            ) : (
              <form
                className="space-y-1"
                onSubmit={(e) => {
                  e.preventDefault();
                  edit(item, { title: String(new FormData(e.currentTarget).get("title")) });
                }}
              >
                <input
                  className={field}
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
      ))}
    </>
  );
}
