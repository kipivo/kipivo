import type { CoreRpcClient } from "@kipivo/client";
import { useLocale, useTranslations } from "@kipivo/i18n/desktop";
import type {
  Bot,
  BotThread,
  BotThreadEdit,
  BotMemories,
  BotMemory,
  BotTemplate,
} from "@kipivo/protocol/domain";
import { Button } from "@kipivo/ui/web";
import { useEffect, useState } from "react";

type Base = {
  rpc: CoreRpcClient;
  bot: Bot;
  busy: boolean;
  perform: (action: () => Promise<void>) => Promise<void>;
};
const field = "w-full min-w-0 rounded-md border border-border bg-background px-2 py-1.5 text-sm";
const scopeOf = (bot: Bot) => ({ workspaceId: bot.workspaceId, botId: bot.id });

export function BotTemplatePicker({ rpc }: { rpc: CoreRpcClient }) {
  const t = useTranslations();
  const { locale } = useLocale();
  const [templates, setTemplates] = useState<BotTemplate[]>([]);
  useEffect(() => {
    let stale = false;
    void rpc.botLibrary.templates({ language: locale === "en" ? "en" : "zh" }).then(
      (list) => {
        if (!stale) setTemplates(list);
      },
      () => {
        if (!stale) setTemplates([]);
      },
    );
    return () => {
      stale = true;
    };
  }, [rpc, locale]);
  if (!templates.length) return null;
  return (
    <label className="space-y-1">
      <span>{t("library.template")}</span>
      <select
        className={field}
        onChange={(e) => {
          const template = templates.find((item) => item.id === e.currentTarget.value);
          const form = e.currentTarget.form;
          for (const key of ["name", "avatar", "instructions"] as const) {
            const input = form?.elements.namedItem(key);
            if (input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement)
              input.value = template?.[key] ?? "";
          }
        }}
      >
        <option value="">{t("library.blank")}</option>
        {templates.map((item) => (
          <option key={item.id} value={item.id}>
            {item.name}
          </option>
        ))}
      </select>
    </label>
  );
}

export function BotActions({
  bot,
  busy,
  rpc,
  perform,
  onChanged,
}: { onChanged: (next?: Bot) => Promise<void> } & Base) {
  const t = useTranslations();
  const [action, setAction] = useState<"copy" | "disable" | "remove">();
  const scope = scopeOf(bot);
  const confirm = (name: string) =>
    void perform(async () => {
      if (action === "copy") await onChanged(await rpc.botLibrary.copy({ ...scope, name }));
      if (action === "disable")
        await onChanged(await rpc.botLibrary.disable({ ...scope, confirm: true }));
      if (action === "remove") {
        await rpc.botLibrary.remove({ ...scope, confirm: true });
        await onChanged();
      }
      setAction(undefined);
    });
  return (
    <div className="mx-auto w-full max-w-xl px-6 pt-3 text-sm">
      {bot.disabled && <p className="mb-2">{t("library.blocked")}</p>}
      {action ? (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            confirm(String(new FormData(e.currentTarget).get("copy") ?? ""));
          }}
        >
          {action === "copy" ? (
            <>
              <p>{t("library.copyText")}</p>
              <input
                aria-label={t("library.copyName")}
                className={field}
                placeholder={t("library.copyName")}
                name="copy"
                required
                maxLength={72}
              />
            </>
          ) : (
            <p className="break-words">
              {t(action === "remove" ? "library.removeText" : "library.disableText", {
                name: bot.name,
              })}
            </p>
          )}
          <div className="flex gap-1">
            <Button type="submit" size="sm" disabled={busy}>
              {t("library.confirm")}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={busy}
              variant="ghost"
              onClick={() => setAction(undefined)}
            >
              {t("common.cancel")}
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap gap-1">
          <Button size="sm" disabled={busy} variant="secondary" onClick={() => setAction("copy")}>
            {t("library.copy")}
          </Button>
          {bot.disabled ? (
            <Button
              size="sm"
              disabled={busy}
              onClick={() =>
                void perform(async () => onChanged(await rpc.botLibrary.enable(scope)))
              }
            >
              {t("library.enable")}
            </Button>
          ) : (
            <Button size="sm" disabled={busy} variant="ghost" onClick={() => setAction("disable")}>
              {t("library.disable")}
            </Button>
          )}
          <Button
            size="sm"
            disabled={busy}
            variant="ghost"
            className="text-destructive"
            onClick={() => setAction("remove")}
          >
            {t("library.remove")}
          </Button>
        </div>
      )}
    </div>
  );
}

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

export function BotMemoriesPanel({ rpc, bot, busy, perform }: Base) {
  const t = useTranslations();
  const [data, setData] = useState<BotMemories>();
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState<BotMemory>();
  const scope = scopeOf(bot);
  useEffect(() => {
    let stale = false;
    void rpc.botLibrary.memories(scopeOf(bot)).then(
      (items) => {
        if (!stale) setData(items);
      },
      () => {
        if (!stale) setFailed(true);
      },
    );
    return () => {
      stale = true;
    };
  }, [rpc, bot]);
  const change = (fn: () => Promise<unknown>) =>
    void perform(async () => {
      await fn();
      setEditing(undefined);
      setData(await rpc.botLibrary.memories(scope));
      setFailed(false);
    });
  const label = (id: string | null) =>
    id ? (bot.folders.find((f) => f.id === id)?.name ?? t("library.detached")) : t("library.all");
  return (
    <section className="space-y-3 border-t border-border pt-5 text-sm">
      <h2 className="text-lg font-semibold">{t("library.longMemory")}</h2>
      <p className="text-muted-foreground">{t("library.help")}</p>
      {failed && <p role="alert">{t("bot.error")}</p>}
      {!!data?.suggestions.length && <h3 className="font-semibold">{t("library.suggestions")}</h3>}
      {data?.suggestions.map((item) => (
        <div key={item.turnId} className="space-y-1 border-b border-border pb-3">
          <p className="text-xs text-muted-foreground">{label(item.projectId)}</p>
          <p className="break-words">{item.text}</p>
          {[true, false].map((accept) => (
            <Button
              disabled={busy}
              key={String(accept)}
              size="sm"
              variant={accept ? "secondary" : "ghost"}
              onClick={() =>
                change(() => rpc.botLibrary.decideMemory({ ...scope, turnId: item.turnId, accept }))
              }
            >
              {t(accept ? "library.accept" : "library.reject")}
            </Button>
          ))}
        </div>
      ))}
      <form
        className="space-y-2"
        key={editing?.id ?? data?.memories.length ?? "new"}
        onSubmit={(e) => {
          e.preventDefault();
          const input = new FormData(e.currentTarget);
          change(() =>
            rpc.botLibrary.saveMemory({
              ...scope,
              id: editing?.id,
              text: String(input.get("text")),
              projectId: String(input.get("project")) || null,
            }),
          );
        }}
      >
        <textarea
          className={field}
          name="text"
          required
          maxLength={512}
          defaultValue={editing?.text}
          aria-label={t("library.text")}
          placeholder={t("library.text")}
        />
        <select
          className={field}
          aria-label={t("library.scope")}
          name="project"
          defaultValue={editing?.projectId ?? ""}
        >
          <option value="">{t("library.all")}</option>
          {bot.folders.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name} · {f.rootPath}
            </option>
          ))}
        </select>
        <Button disabled={busy} size="sm" type="submit">
          {t(editing ? "bot.update" : "library.add")}
        </Button>
        {editing && (
          <Button
            type="button"
            size="sm"
            disabled={busy}
            variant="ghost"
            onClick={() => setEditing(undefined)}
          >
            {t("common.cancel")}
          </Button>
        )}
      </form>
      {data?.memories.map((item) => (
        <div key={item.id} className="flex items-center gap-2 border-t border-border pt-2">
          <div className="min-w-0 flex-1 break-words">
            <p className="text-xs text-muted-foreground">{label(item.projectId)}</p>
            {item.text}
          </div>
          <Button
            size="sm"
            variant="secondary"
            disabled={
              busy || (!!item.projectId && !bot.folders.some((f) => f.id === item.projectId))
            }
            onClick={() => setEditing(item)}
          >
            {t("library.edit")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => change(() => rpc.botLibrary.removeMemory({ ...scope, id: item.id }))}
          >
            {t("library.delete")}
          </Button>
        </div>
      ))}
    </section>
  );
}
