import { botMemoryKey, type BotMemorySave, type BotMemorySource } from "@kipivo/protocol/domain";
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
import { useEffect, useRef, useState } from "react";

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

type Confirmation = NonNullable<BotMemorySave["replace"]>;
type MemoryConflict = {
  existing: BotMemory;
  nextLabel: string;
  resetForm: boolean;
  text: string;
  write: (replace?: Confirmation) => Promise<unknown>;
};

function ReplaceMemory({
  conflict,
  busy,
  label,
  onConfirm,
  onCancel,
}: {
  conflict: MemoryConflict;
  busy: boolean;
  label: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const t = useTranslations();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const current = dialog.current;
    current?.showModal();
    return () => current?.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      aria-labelledby="replace-memory-title"
      className="m-auto w-96 max-w-[90vw] space-y-4 rounded-xl border border-border bg-card p-5 text-foreground backdrop:bg-black/30"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onCancel();
      }}
    >
      <h3 id="replace-memory-title" className="text-base font-semibold">
        {t("library.conflict")}
      </h3>
      <dl className="space-y-1 break-words whitespace-pre-wrap">
        <dt className="text-xs text-muted-foreground">
          {t("library.before")} · {label}
        </dt>
        <dd>{conflict.existing.text}</dd>
        <dt className="pt-1 text-xs text-muted-foreground">
          {t("library.after")} · {conflict.nextLabel}
        </dt>
        <dd>{conflict.text}</dd>
      </dl>
      <div className="flex justify-end gap-2">
        <Button disabled={busy} size="sm" variant="ghost" onClick={onCancel}>
          {t("common.cancel")}
        </Button>
        <Button disabled={busy} size="sm" onClick={onConfirm}>
          {t("library.replace")}
        </Button>
      </div>
    </dialog>
  );
}

function MemoryOrigin({
  item,
  rpc,
  perform,
  busy,
}: Pick<Base, "rpc" | "perform" | "busy"> & { item: BotMemory }) {
  const t = useTranslations();
  const [origin, setOrigin] = useState<BotMemorySource>();
  return (
    <div>
      <Button
        size="sm"
        variant="ghost"
        disabled={busy}
        aria-expanded={!!origin}
        onClick={() => {
          if (origin) {
            setOrigin(undefined);
            return;
          }
          void perform(async () => {
            const value = await rpc.botLibrary.memorySource({
              workspaceId: item.workspaceId,
              botId: item.botId,
              id: item.id,
            });
            if (value) setOrigin(value);
          });
        }}
      >
        {t("library.memorySource")}
      </Button>
      {origin && (
        <div className="my-1 space-y-1 break-words rounded-md bg-muted p-2">
          <strong>{origin.title}</strong>
          <p className="whitespace-pre-wrap">{origin.question}</p>
          <time className="text-xs text-muted-foreground" dateTime={origin.createdAt}>
            {new Date(origin.createdAt).toLocaleString()}
          </time>
          <p className="font-mono text-xs">
            {origin.threadId} · {origin.turnId}
          </p>
        </div>
      )}
    </div>
  );
}

export function BotMemoriesPanel({ rpc, bot, busy, perform }: Base) {
  const t = useTranslations();
  const { locale } = useLocale();
  const scope = scopeOf(bot);
  const api = rpc.botLibrary;
  const [data, setData] = useState<BotMemories>();
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState<BotMemory>();
  const [conflict, setConflict] = useState<MemoryConflict>();
  const [notice, setNotice] = useState<
    "library.unchanged" | "library.conflictRetry" | "library.keyInUse"
  >();
  const [filter, setFilter] = useState("all");
  const [origin, setOrigin] = useState("all");
  const [query, setQuery] = useState("");
  const [preview, setPreview] = useState<BotMemory[]>();
  const [formVersion, setFormVersion] = useState(0);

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

  const label = (id: string | null) => {
    if (!id) return t("library.all");
    const folder = bot.folders.find((f) => f.id === id);
    if (!folder) return t("library.detached");
    return bot.folders.some((f) => f.id !== id && f.name === folder.name)
      ? folder.rootPath
      : folder.name;
  };
  const isDetached = (id: string | null) => !!id && !bot.folders.some((f) => f.id === id);
  const keyLabel = (item: Pick<BotMemory, "key" | "projectId">) =>
    [label(item.projectId), item.key].filter(Boolean).join(" · ");
  const projectId = filter === "all" ? undefined : filter === "global" ? null : filter.slice(2);
  const matches = (item: Pick<BotMemory, "key" | "text" | "projectId">, source: string) => {
    const needle = query.trim().normalize("NFKC").toLowerCase();
    return (
      (origin === "all" || origin === source) &&
      (projectId === undefined || projectId === item.projectId) &&
      (!needle ||
        [item.key, item.text].some((value) =>
          value?.normalize("NFKC").toLowerCase().includes(needle),
        ))
    );
  };
  const notes =
    data?.memories.filter((item) =>
      matches(item, item.sourceRunId ? "run" : item.sourceTurnId ? "chat" : "manual"),
    ) ?? [];
  const suggestions = data?.suggestions.filter((item) => matches(item, "chat")) ?? [];
  const reset = () => {
    setEditing(undefined);
    setFormVersion((v) => v + 1);
  };
  const change = (fn: () => Promise<unknown>, resetForm = false) =>
    void perform(async () => {
      setNotice(undefined);
      try {
        await fn();
        if (resetForm) reset();
      } catch (e) {
        if (!(e instanceof Error)) throw e;
        if (e.message === "BOT_MEMORY_DUPLICATE") setNotice("library.unchanged");
        else if (e.message === "BOT_MEMORY_CONFLICT" || e.message === "BOT_MEMORY_STALE") {
          if (editing) reset();
          setNotice("library.conflictRetry");
        } else throw e;
      } finally {
        setConflict(undefined);
      }
      setPreview(undefined);
      setData(await api.memories(scope));
      setFailed(false);
    });
  function review(input: BotMemorySave, write: MemoryConflict["write"], fromForm = false) {
    if (!data) return;
    setNotice(undefined);
    const existing = data.memories.find((item) => item.id === input.id);
    const key = botMemoryKey(input.text, input.key ?? existing?.key ?? undefined);
    const scoped = data.memories.filter((item) => item.projectId === input.projectId);
    const same = scoped.find((item) => item.text === input.text);
    if (same && (!input.id || input.id !== same.id || same.key === key)) {
      setNotice("library.unchanged");
      return;
    }
    const keyed = key ? scoped.find((item) => item.key === key) : undefined;
    if (keyed && existing && existing.id !== keyed.id) {
      setNotice("library.keyInUse");
      return;
    }
    const collision = keyed ?? (existing?.key ? existing : undefined);
    if (collision)
      setConflict({
        existing: collision,
        resetForm: fromForm || collision.id === editing?.id,
        nextLabel: keyLabel({ projectId: input.projectId, key }),
        text: input.text,
        write,
      });
    else change(() => write(), fromForm);
  }
  return (
    <section className="space-y-3 border-t border-border pt-5 text-sm">
      <h2 className="text-lg font-semibold">{t("library.longMemory")}</h2>
      <p className="text-xs text-muted-foreground">{t("assist.memoryHelp")}</p>
      <p className="text-muted-foreground">{t("library.help")}</p>
      {failed && <p role="alert">{t("bot.error")}</p>}
      {conflict && (
        <ReplaceMemory
          conflict={conflict}
          busy={busy}
          label={keyLabel(conflict.existing)}
          onCancel={() => setConflict(undefined)}
          onConfirm={() =>
            change(
              () =>
                conflict.write({
                  id: conflict.existing.id,
                  version: conflict.existing.version,
                  confirm: true,
                }),
              conflict.resetForm,
            )
          }
        />
      )}
      <form
        className="space-y-2"
        key={editing?.id ?? formVersion}
        onSubmit={(event) => {
          event.preventDefault();
          const values = new FormData(event.currentTarget);
          const input = {
            ...scope,
            id: editing?.id,
            version: editing?.version,
            key: String(values.get("key") ?? "").trim() || undefined,
            text: String(values.get("text") ?? "").trim(),
            projectId:
              editing?.sourceTurnId || editing?.sourceRunId
                ? editing.projectId
                : String(values.get("project") ?? "") || null,
          };
          review(input, (replace) => api.saveMemory({ ...input, replace }), true);
        }}
      >
        <input
          name="key"
          className={field}
          maxLength={64}
          placeholder={t("library.memoryKey")}
          aria-label={t("library.memoryKey")}
          defaultValue={editing?.key ?? ""}
        />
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
          disabled={!!editing?.sourceTurnId || !!editing?.sourceRunId}
        >
          <option value="">{t("library.all")}</option>
          {bot.folders.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name} · {f.rootPath}
            </option>
          ))}
        </select>
        <Button disabled={busy || !data} size="sm" type="submit">
          {t(editing ? "bot.update" : "library.add")}
        </Button>
        {editing && (
          <Button type="button" size="sm" disabled={busy} variant="ghost" onClick={reset}>
            {t("common.cancel")}
          </Button>
        )}
      </form>
      {notice && (
        <p role="status" className="text-sm text-muted-foreground">
          {t(notice)}
        </p>
      )}
      <div className="space-y-2 border-t border-border pt-3">
        <input
          className={field}
          type="search"
          placeholder={t("library.memoryQuery")}
          aria-label={t("library.memoryQuery")}
          value={query}
          maxLength={160}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="flex gap-2">
          <select
            className={field}
            aria-label={t("library.memoryFilter")}
            value={filter}
            disabled={busy}
            onChange={(e) => {
              setFilter(e.target.value);
              setPreview(undefined);
            }}
          >
            <option value="all">{t("library.everyScope")}</option>
            <option value="global">{t("library.all")}</option>
            {bot.folders.map((f) => (
              <option key={f.id} value={`p:${f.id}`}>
                {f.name} · {f.rootPath}
              </option>
            ))}
          </select>
          <select
            className={field}
            aria-label={t("library.memoryOrigin")}
            value={origin}
            onChange={(e) => setOrigin(e.target.value)}
          >
            <option value="all">{t("library.everySource")}</option>
            <option value="manual">{t("library.manual")}</option>
            <option value="run">{t("learning.fromRun")}</option>
            <option value="chat">{t("library.chat")}</option>
          </select>
        </div>
      </div>
      <details className="space-y-2">
        <summary className="cursor-pointer font-medium">{t("library.preview")}</summary>
        <p className="text-xs text-muted-foreground">{t("library.previewHelp")}</p>
        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const query = String(new FormData(e.currentTarget).get("query") ?? "");
            const projectIds =
              projectId === undefined ? bot.folders.map((f) => f.id) : projectId ? [projectId] : [];
            void perform(async () =>
              setPreview(await api.memoryPreview({ ...scope, query, projectIds })),
            );
          }}
        >
          <input
            name="query"
            className={field}
            maxLength={8000}
            disabled={busy}
            onChange={() => setPreview(undefined)}
            placeholder={t("library.previewQuery")}
            aria-label={t("library.previewQuery")}
          />
          <Button size="sm" disabled={busy} type="submit">
            {t("library.previewRun")}
          </Button>
        </form>
        {preview &&
          (!preview.length ? (
            <p>{t("library.memoryEmpty")}</p>
          ) : (
            <ol className="list-decimal space-y-1 pl-5">
              {preview.map((item) => (
                <li className="break-words" key={item.id}>
                  <strong>{keyLabel(item)}</strong> · {item.text}
                </li>
              ))}
            </ol>
          ))}
      </details>
      {data && !notes.length && !suggestions.length && (
        <p className="text-muted-foreground">{t("library.memoryEmpty")}</p>
      )}
      {!!suggestions.length && <h3 className="font-semibold">{t("library.suggestions")}</h3>}
      {suggestions.map((item) => (
        <div key={item.turnId} className="space-y-1 border-b border-border pb-3">
          <p className="text-xs text-muted-foreground">{keyLabel(item)}</p>
          <p className="break-words">{item.text}</p>
          <Button
            disabled={busy}
            size="sm"
            variant="secondary"
            onClick={() =>
              review(
                {
                  ...scope,
                  text: item.text,
                  key: item.key ?? undefined,
                  projectId: item.projectId,
                },
                (replace) =>
                  api.decideMemory({ ...scope, turnId: item.turnId, accept: true, replace }),
              )
            }
          >
            {t("library.accept")}
          </Button>
          <Button
            disabled={busy}
            size="sm"
            variant="ghost"
            onClick={() =>
              change(() => api.decideMemory({ ...scope, turnId: item.turnId, accept: false }))
            }
          >
            {t("library.reject")}
          </Button>
        </div>
      ))}
      {notes.map((item) => (
        <div key={item.id} className="space-y-1 border-t border-border pt-2">
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1 break-words">
              <p className="text-xs text-muted-foreground">
                {keyLabel(item)} ·{" "}
                {t(
                  item.sourceRunId
                    ? "learning.fromRun"
                    : item.sourceTurnId
                      ? "library.chat"
                      : "library.manual",
                )}
              </p>
              <p className="whitespace-pre-wrap">{item.text}</p>
              <p className="text-xs text-muted-foreground">
                {t("library.memoryVersion", {
                  version: item.version,
                  date: new Date(item.updatedAt).toLocaleString(locale),
                })}
              </p>
            </div>
            <Button
              size="sm"
              variant="secondary"
              disabled={busy || isDetached(item.projectId)}
              onClick={() => {
                setEditing(item);
                setNotice(undefined);
              }}
            >
              {t("library.edit")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() =>
                change(() => api.removeMemory({ ...scope, id: item.id }), editing?.id === item.id)
              }
            >
              {t("library.delete")}
            </Button>
          </div>
          {(item.sourceTurnId || item.sourceRunId) && !isDetached(item.projectId) && (
            <MemoryOrigin key={item.version} item={item} rpc={rpc} busy={busy} perform={perform} />
          )}
        </div>
      ))}
    </section>
  );
}
