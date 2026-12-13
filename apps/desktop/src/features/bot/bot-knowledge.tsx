import type { CoreRpcClient } from "@kipivo/client";
import type { Bot, KnowledgeIndex, KnowledgeHit, KnowledgeMode } from "@kipivo/protocol/domain";
import { useTranslations } from "@kipivo/i18n/desktop";
import { Button } from "@kipivo/ui/web";
import { useState, useEffect } from "react";
import { KnowledgeLinksPane, Mode } from "./bot-knowledge-links";
import { botField } from "./bot-settings";

type Action = "build" | "clear" | "watch" | "unwatch";
export function BotKnowledgePane({ bot, rpc }: { bot: Bot; rpc: CoreRpcClient }) {
  const t = useTranslations();
  const scope = { workspaceId: bot.workspaceId, botId: bot.id };
  const api = rpc.botKnowledge;
  const [indexes, setIndexes] = useState<KnowledgeIndex[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [view, setView] = useState<"library" | "graph" | "sharing">("library");
  const [mode, setMode] = useState<KnowledgeMode>("hybrid");
  const [query, setQuery] = useState("");
  const [pending, setPending] = useState<{ projectId: string; action: Action }>();
  const [newer, setNewer] = useState(false);
  const [result, setResult] = useState<{ hits: KnowledgeHit[]; staleProjectIds: string[] }>();
  useEffect(() => {
    let live = true;
    setBusy(true);
    api
      .list({ workspaceId: bot.workspaceId, botId: bot.id })
      .then((items) => {
        if (!live) return;
        setIndexes(items);
        setSelected(items.map((i) => i.projectId));
      })
      .catch(() => {
        if (live) setError(true);
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [api, bot.id, bot.workspaceId]);
  useEffect(() => {
    if (busy || pending || error || !indexes.some((i) => i.nextCheckAt)) return;
    let live = true;
    const timer = setTimeout(async () => {
      try {
        const items = await api.list({ workspaceId: bot.workspaceId, botId: bot.id });
        if (!live) return;
        if (
          result &&
          selected.some(
            (id) =>
              items.find((i) => i.projectId === id)?.indexedAt !==
              indexes.find((i) => i.projectId === id)?.indexedAt,
          )
        ) {
          setResult(undefined);
          setNewer(true);
        }
        setIndexes(items);
        setSelected((old) => old.filter((id) => items.some((i) => i.projectId === id)));
      } catch {
        if (live) setError(true);
      }
    }, 30000);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [busy, pending, error, indexes, selected, result, api, bot.id, bot.workspaceId]);
  async function perform(operation: () => Promise<void>) {
    setNewer(false);
    setBusy(true);
    setError(false);
    setResult(undefined);
    setPending(undefined);
    try {
      await operation();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  function change(projectId: string, action: Action) {
    if (pending?.projectId !== projectId || pending.action !== action) {
      setPending({ projectId, action });
      return;
    }
    void perform(async () => {
      if (action === "watch" || action === "unwatch")
        await api.autoRefresh({ ...scope, projectId, enabled: action === "watch", confirm: true });
      else await api[action]({ ...scope, projectId, confirm: true });
      const items = await api.list(scope);
      setIndexes(items);
      setSelected((old) =>
        items
          .filter(
            (i) => old.includes(i.projectId) || (action === "build" && i.projectId === projectId),
          )
          .map((i) => i.projectId),
      );
    });
  }
  const folder = (id: string) => bot.folders.find((p) => p.id === id);
  return (
    <div className="mx-auto w-full max-w-2xl space-y-5 overflow-auto p-6 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold tracking-tight">{t("bot.knowledge")}</h2>
        <div className="flex flex-wrap items-center gap-0.5 rounded-lg border border-border/70 bg-muted/65 p-0.5">
          {(["library", "graph", "sharing"] as const).map((tab) => {
            const active = view === tab;
            return (
              <Button
                key={tab}
                size="sm"
                variant="ghost"
                className={
                  active
                    ? "h-7 bg-card px-2.5 text-foreground shadow-xs hover:bg-card"
                    : "h-7 px-2.5 text-muted-foreground hover:text-foreground"
                }
                aria-pressed={active}
                disabled={busy}
                onClick={() => {
                  setView(tab);
                  setPending(undefined);
                  setResult(undefined);
                }}
              >
                {t(`knowledge.${tab}`)}
              </Button>
            );
          })}
        </div>
      </div>
      {view !== "library" ? (
        <KnowledgeLinksPane bot={bot} api={api} indexes={indexes} view={view} />
      ) : (
        <>
          <p className="text-muted-foreground">{t("tools.intro")}</p>
          {!bot.folders.length && <p>{t("tools.none")}</p>}
          {bot.folders.map((p) => {
            const index = indexes.find((i) => i.projectId === p.id);
            const confirm = pending?.projectId === p.id ? pending.action : undefined;
            return (
              <div
                key={p.id}
                className="flex flex-wrap items-center gap-2 border-b border-border pb-3"
              >
                <label className="flex min-w-48 flex-1 items-start gap-2">
                  <input
                    className="mt-1"
                    type="checkbox"
                    disabled={!index || busy}
                    checked={selected.includes(p.id)}
                    onChange={(e) => {
                      setResult(undefined);
                      setSelected(
                        e.target.checked
                          ? [...selected, p.id]
                          : selected.filter((id) => id !== p.id),
                      );
                    }}
                  />
                  <span className="min-w-0">
                    <strong>{p.name}</strong>
                    <span
                      className="block truncate text-xs text-muted-foreground"
                      title={p.rootPath}
                    >
                      {p.rootPath}
                    </span>
                    <span className="text-xs">
                      {index
                        ? `${index.files} ${t("tools.files")} · ${index.chunks} ${t("tools.chunks")} · ${new Date(index.indexedAt).toLocaleString()}`
                        : t("tools.empty")}
                    </span>
                    {index?.nextCheckAt && (
                      <span className="block text-xs text-muted-foreground">
                        {t("tools.checked")} {new Date(index.checkedAt).toLocaleString()} ·{" "}
                        {t("tools.nextCheck")} {new Date(index.nextCheckAt).toLocaleString()}
                      </span>
                    )}
                    {index?.pausedReason && (
                      <span className="block text-xs font-semibold">
                        {t(`tools.${index.pausedReason}`)}
                      </span>
                    )}
                    {index?.truncated && (
                      <span className="block text-xs font-semibold">{t("tools.partial")}</span>
                    )}
                  </span>
                </label>
                {confirm ? (
                  <>
                    {confirm === "clear" && (
                      <p className="w-full text-xs text-muted-foreground">
                        {t("knowledge.clearWarning")}
                      </p>
                    )}
                    {confirm === "watch" && (
                      <p className="w-full text-xs text-muted-foreground">{t("tools.consent")}</p>
                    )}
                    <Button size="sm" disabled={busy} onClick={() => change(p.id, confirm)}>
                      {t("tools.confirm")} ·{" "}
                      {t(confirm === "build" && index ? "tools.rebuild" : `tools.${confirm}`)}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setPending(undefined)}>
                      {t("tools.cancel")}
                    </Button>
                  </>
                ) : (
                  <>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busy}
                      onClick={() => change(p.id, "build")}
                    >
                      {t(index ? "tools.rebuild" : "tools.build")}
                    </Button>
                    {index && index.pausedReason !== "folder_changed" && (
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busy}
                        onClick={() => change(p.id, index.nextCheckAt ? "unwatch" : "watch")}
                      >
                        {t(index.nextCheckAt ? "tools.unwatch" : "tools.watch")}
                      </Button>
                    )}
                    {index && (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => change(p.id, "clear")}
                      >
                        {t("tools.clear")}
                      </Button>
                    )}
                  </>
                )}
              </div>
            );
          })}
          <p className="text-xs text-muted-foreground">{t("knowledge.semantics")}</p>
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (busy || !selected.length || !query.trim()) return;
              void perform(async () => {
                const matches = await api.search({ ...scope, query, mode, projectIds: selected });
                const items = await api.list(scope);
                setIndexes(items);
                setSelected((old) => old.filter((id) => items.some((i) => i.projectId === id)));
                setResult(matches);
              });
            }}
          >
            <fieldset disabled={busy}>
              <Mode
                mode={mode}
                onChange={(value) => {
                  setMode(value);
                  setResult(undefined);
                }}
              />
            </fieldset>
            <input
              type="search"
              className={botField}
              maxLength={240}
              value={query}
              disabled={busy}
              aria-label={t("tools.query")}
              placeholder={t("tools.query")}
              onChange={(e) => {
                setQuery(e.target.value);
                setResult(undefined);
              }}
            />
            <Button type="submit" disabled={busy || !selected.length || !query.trim()}>
              {t("tools.search")}
            </Button>
          </form>
          {newer && <p role="status">{t("tools.newer")}</p>}
          {busy && <p role="status">{t("tools.busy")}</p>}
          {error && (
            <p role="alert">
              {t("tools.error")}{" "}
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() => void perform(async () => setIndexes(await api.list(scope)))}
              >
                {t("tools.reload")}
              </Button>
            </p>
          )}
          {!!result?.staleProjectIds.length && (
            <p role="status">
              {t("tools.stale")}{" "}
              {result.staleProjectIds.map((id) => folder(id)?.rootPath).join(", ")}
            </p>
          )}
          {result && !result.hits.length && <p>{t("tools.noHits")}</p>}
          {result?.hits.map((hit) => (
            <article key={JSON.stringify([hit.projectId, hit.path, hit.line])}>
              <div className="break-all text-xs text-muted-foreground">
                {folder(hit.projectId)?.rootPath} · {hit.path}:{hit.line}
              </div>
              <pre className="mt-1 whitespace-pre-wrap break-all rounded-md bg-muted p-3 text-xs">
                {hit.excerpt}
              </pre>
            </article>
          ))}
        </>
      )}
    </div>
  );
}
