import type { CoreRpcClient } from "@kipivo/client";
import type {
  Bot,
  KnowledgeIndex,
  KnowledgeMode,
  KnowledgeGraph,
  KnowledgeNoteInput,
  KnowledgeShare,
  KnowledgePartner,
} from "@kipivo/protocol/domain";
import { useTranslations } from "@kipivo/i18n/desktop";
import { Button } from "@kipivo/ui/web";
import { useEffect, useState } from "react";
import { botField } from "./bot-settings";

type Props = { bot: Bot; api: CoreRpcClient["botKnowledge"]; indexes: KnowledgeIndex[] };
const scopeOf = (bot: Bot) => ({ workspaceId: bot.workspaceId, botId: bot.id });
export function Mode({
  mode,
  onChange,
}: {
  mode: KnowledgeMode;
  onChange: (mode: KnowledgeMode) => void;
}) {
  const t = useTranslations();
  return (
    <select
      className={botField + " w-auto"}
      aria-label={t("knowledge.mode")}
      value={mode}
      onChange={(e) => onChange(e.target.value as KnowledgeMode)}
    >
      {(["hybrid", "keyword", "semantic"] as const).map((value) => (
        <option key={value} value={value}>
          {t(`knowledge.${value}`)}
        </option>
      ))}
    </select>
  );
}
function Folder({
  bot,
  indexes,
  value,
  change,
}: {
  bot: Bot;
  indexes: KnowledgeIndex[];
  value: string;
  change: (id: string) => void;
}) {
  const t = useTranslations();
  return (
    <label>
      {t("knowledge.choose")}
      <select className={botField} value={value} onChange={(e) => change(e.target.value)}>
        {indexes.map((index) => (
          <option key={index.projectId} value={index.projectId}>
            {bot.folders.find((f) => f.id === index.projectId)?.rootPath} ·{" "}
            {index.revision.slice(-10)}
          </option>
        ))}
      </select>
    </label>
  );
}
type GraphNode = KnowledgeGraph["nodes"][number];
function Graph({ bot, api, projectId }: { bot: Bot; api: Props["api"]; projectId: string }) {
  const t = useTranslations();
  const [graph, setGraph] = useState<KnowledgeGraph>();
  const [current, setCurrent] = useState("project");
  const [filter, setFilter] = useState("");
  const [revision, setRevision] = useState(0);
  const [kind, setKind] = useState<KnowledgeNoteInput["kind"]>("decision");
  const [text, setText] = useState("");
  const [task, setTask] = useState("");
  const [doc, setDoc] = useState("");
  const [forget, setForget] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState(false);
  useEffect(() => {
    let live = true;
    setBusy(true);
    setError(false);
    api
      .graph({ botId: bot.id, workspaceId: bot.workspaceId, projectId })
      .then((result) => {
        if (live) setGraph(result);
      })
      .catch(() => {
        if (live) {
          setError(true);
          setGraph(undefined);
        }
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [bot.id, bot.workspaceId, api, projectId, revision]);
  const focus = graph?.nodes.find((n) => n.id === current) ?? graph?.nodes[0];
  const related = new Set(
    graph?.edges
      .filter((e) => e.from === focus?.id || e.to === focus?.id)
      .flatMap((e) => [e.from, e.to]),
  );
  const filtered = graph?.nodes.filter(
    (n) =>
      n !== focus &&
      related.has(n.id) &&
      (n.label + t(`knowledge.${n.kind}`))
        .toLocaleLowerCase()
        .includes(filter.trim().toLocaleLowerCase()),
  );
  const select = (node: GraphNode) => {
    setForget(false);
    setFilter("");
    setCurrent(node.id);
    if (node.document) setDoc(node.id);
    if (node.taskId) setTask(node.taskId);
  };
  const reload = () => {
    setForget(false);
    setRevision((prev) => prev + 1);
  };
  const save = async (remove?: string) => {
    setBusy(true);
    setError(false);
    const target = { ...scopeOf(bot), projectId, confirm: true as const };
    try {
      if (remove) {
        await api.forgetNote({ ...target, id: remove });
        setCurrent("project");
      } else {
        const id = await api.addNote({
          ...target,
          note: {
            text,
            kind,
            taskId: task || undefined,
            document: graph?.nodes.find((n) => n.id === doc)?.document,
          },
        });
        setCurrent("note:" + id);
        setText("");
        setTask("");
        setDoc("");
      }
      setFilter("");
      reload();
    } catch {
      setBusy(false);
      setError(true);
    }
  };
  const badge = (node: GraphNode) => (
    <span className="rounded bg-muted px-2 py-1 text-xs text-muted-foreground">
      {t(`knowledge.${node.kind}`)}
    </span>
  );
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <p className="text-muted-foreground">{t("knowledge.graphHint")}</p>
        <Button variant="secondary" size="sm" disabled={busy} onClick={reload}>
          {t("tools.reload")}
        </Button>
      </div>
      {error && <p role="alert">{t("knowledge.failed")}</p>}
      {busy && <p role="status">{t("tools.busy")}</p>}
      {graph && focus && (
        <>
          <div className="rounded-lg border border-border p-3">
            <div className="flex items-center gap-2">
              {badge(focus)}
              <strong className="min-w-0 flex-1 break-all">{focus.label}</strong>
              {focus.noteId && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => (forget ? void save(focus.noteId) : setForget(true))}
                >
                  {t(forget ? "tools.confirm" : "knowledge.forget")}
                </Button>
              )}
              {forget && (
                <Button size="sm" variant="ghost" onClick={() => setForget(false)}>
                  {t("tools.cancel")}
                </Button>
              )}
            </div>
            {focus.stale && <p role="status">{t("knowledge.sourceChanged")}</p>}
            <div className="my-3 flex items-center justify-between gap-2">
              <span className="shrink-0 text-xs text-muted-foreground">
                {t(focus.kind === "project" ? "knowledge.home" : "knowledge.related")} ·{" "}
                {filtered?.length}
              </span>
              <input
                className={botField}
                aria-label={t("knowledge.find")}
                type="search"
                placeholder={t("knowledge.find")}
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
            </div>
            <div className="ml-2 max-h-56 space-y-1 overflow-auto border-l border-border pl-3">
              {filtered?.map((node) => (
                <button
                  type="button"
                  key={node.id}
                  className="flex w-full items-center gap-2 rounded-md p-2 text-left hover:bg-muted"
                  onClick={() => select(node)}
                  disabled={busy}
                >
                  {badge(node)}
                  <span className="min-w-0 truncate" title={node.label}>
                    {node.label}
                  </span>
                </button>
              ))}
              {!filtered?.length && <p>{t("knowledge.noNodes")}</p>}
            </div>
            {graph.truncated && <p className="pt-2 text-xs">{t("knowledge.partial")}</p>}
          </div>
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (text.trim() && !busy) void save();
            }}
          >
            <h3 className="font-semibold">{t("knowledge.record")}</h3>
            <div className="grid grid-cols-3 gap-2">
              <select
                className={botField}
                aria-label={t("knowledge.noteType")}
                value={kind}
                onChange={(e) => setKind(e.target.value as KnowledgeNoteInput["kind"])}
              >
                <option value="decision">{t("knowledge.decision")}</option>
                <option value="experience">{t("knowledge.experience")}</option>
              </select>
              <select
                className={botField}
                aria-label={t("knowledge.document")}
                value={doc}
                onChange={(e) => setDoc(e.target.value)}
              >
                <option value="">{t("knowledge.noDoc")}</option>
                {graph.nodes
                  .filter((n) => n.document)
                  .map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.label}
                    </option>
                  ))}
              </select>
              <select
                className={botField}
                aria-label={t("knowledge.task")}
                value={task}
                onChange={(e) => setTask(e.target.value)}
              >
                <option value="">{t("knowledge.noTask")}</option>
                {graph.nodes
                  .filter((n) => n.taskId)
                  .map((n) => (
                    <option key={n.id} value={n.taskId}>
                      {n.label}
                    </option>
                  ))}
              </select>
            </div>
            <textarea
              className={botField}
              disabled={busy}
              placeholder={t("knowledge.noteText")}
              aria-label={t("knowledge.noteText")}
              value={text}
              maxLength={500}
              onChange={(e) => setText(e.target.value)}
            />
            <div className="flex items-center justify-between gap-3">
              <p className="text-xs text-muted-foreground">{t("knowledge.localOnly")}</p>
              <Button type="submit" disabled={!text.trim() || busy}>
                {t("knowledge.save")}
              </Button>
            </div>
          </form>
        </>
      )}
    </div>
  );
}

type SearchResult = Awaited<ReturnType<Props["api"]["sharedSearch"]>>;
function SharedSearch({ api, bot, share }: { api: Props["api"]; bot: Bot; share: KnowledgeShare }) {
  const t = useTranslations();
  const [mode, setMode] = useState<KnowledgeMode>("hybrid");
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<SearchResult>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const search = async () => {
    setBusy(true);
    setError(false);
    setResult(undefined);
    try {
      setResult(await api.sharedSearch({ ...scopeOf(bot), id: share.id, query, mode }));
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (query.trim() && !busy) void search();
        }}
      >
        <fieldset disabled={busy} className="flex min-w-0 flex-1 gap-2">
          <Mode
            mode={mode}
            onChange={(m) => {
              setMode(m);
              setResult(undefined);
            }}
          />
          <input
            className={botField}
            type="search"
            aria-label={t("knowledge.sharedQuery")}
            placeholder={t("knowledge.sharedQuery")}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setResult(undefined);
            }}
            maxLength={240}
          />
        </fieldset>
        <Button type="submit" disabled={!query.trim() || busy}>
          {t("tools.search")}
        </Button>
      </form>
      {error && <p role="alert">{t("knowledge.failed")}</p>}
      {!!result?.staleProjectIds.length && <p role="status">{t("knowledge.stale")}</p>}
      {result && !result.hits.length && <p>{t("tools.noHits")}</p>}
      {result?.hits.map((hit) => (
        <article key={hit.path + ":" + hit.line}>
          <span className="break-all text-xs">
            {hit.path}:{hit.line}
          </span>
          <pre className="whitespace-pre-wrap break-all rounded-md bg-muted p-3 text-xs">
            {hit.excerpt}
          </pre>
        </article>
      ))}
    </>
  );
}

const partnerKey = (partner: KnowledgePartner) =>
  JSON.stringify([partner.jobId, partner.recipientId]);
function Sharing({
  bot,
  api,
  indexes,
  projectId,
  change,
}: Props & { projectId: string; change: (id: string) => void }) {
  const t = useTranslations();
  const [shares, setShares] = useState<KnowledgeShare[]>([]);
  const [partners, setPartners] = useState<KnowledgePartner[]>([]);
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState("");
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  const index = indexes.find((i) => i.projectId === projectId);
  const partner = partners.find((p) => partnerKey(p) === selected);
  const reload = () => {
    setPending("");
    setRevision((v) => v + 1);
  };
  useEffect(() => {
    if (busy) return;
    let live = true;
    const scope = { workspaceId: bot.workspaceId, botId: bot.id };
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const [items, people] = await Promise.all([api.shares(scope), api.partners(scope)]);
        if (!live) return;
        setShares(items);
        setPartners(people);
        timer = setTimeout(refresh, 15000);
      } catch {
        if (live) {
          setShares([]);
          setPartners([]);
          setError(true);
        }
      }
    }
    void refresh();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [api, bot.id, bot.workspaceId, busy, revision]);
  const confirm = async (action: string, operation: () => Promise<unknown>) => {
    if (pending !== action) {
      setPending(action);
      return;
    }
    setPending("");
    setBusy(true);
    setError(false);
    try {
      await operation();
      setSelected("");
      setShares([]);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  const cancel = (
    <Button variant="ghost" size="sm" onClick={() => setPending("")}>
      {t("tools.cancel")}
    </Button>
  );
  const scope = { ...scopeOf(bot), confirm: true as const };
  return (
    <div className="space-y-3">
      <div className="flex items-start justify-between gap-3">
        <p className="text-muted-foreground">
          {t("knowledge.shareHint")} {t("knowledge.expires")}
        </p>
        <Button
          size="sm"
          variant="secondary"
          disabled={busy}
          onClick={() => {
            setError(false);
            reload();
          }}
        >
          {t("tools.reload")}
        </Button>
      </div>
      {error && <p role="alert">{t("knowledge.failed")}</p>}
      {busy && <p role="status">{t("tools.busy")}</p>}
      {index &&
        (partners.length ? (
          <fieldset className="space-y-2 rounded-lg border border-border p-3" disabled={busy}>
            <Folder
              bot={bot}
              indexes={indexes}
              value={projectId}
              change={(id) => {
                change(id);
                setPending("");
              }}
            />
            <label className="block">
              {t("knowledge.partners")}
              <select
                className={botField}
                value={partner ? selected : ""}
                onChange={(e) => {
                  setSelected(e.target.value);
                  setPending("");
                }}
              >
                <option value="">{t("knowledge.choosePartner")}</option>
                {partners.map((p) => (
                  <option key={partnerKey(p)} value={partnerKey(p)}>
                    {p.jobTitle} → {p.recipientName} · {p.recipientId.slice(-8)}
                  </option>
                ))}
              </select>
            </label>
            <div className="flex gap-2">
              <Button
                size="sm"
                disabled={
                  !partner ||
                  shares.some((s) => s.projectId === projectId && partnerKey(s) === selected)
                }
                onClick={() =>
                  partner &&
                  void confirm("invite", () =>
                    api.share({
                      ...scope,
                      projectId,
                      revision: index.revision,
                      jobId: partner.jobId,
                      recipientId: partner.recipientId,
                    }),
                  )
                }
              >
                {pending === "invite" ? t("tools.confirm") + " · " : ""}
                {t("knowledge.invite")}
              </Button>
              {pending === "invite" && cancel}
            </div>
          </fieldset>
        ) : (
          <p>{t("knowledge.noPartners")}</p>
        ))}
      {!shares.length && <p>{t("knowledge.noShares")}</p>}
      {shares.map((share) => {
        const incoming = share.recipientId === bot.id;
        const request = { ...scope, id: share.id };
        const action = incoming ? (share.accepted ? "leave" : "decline") : "revoke";
        return (
          <article key={share.id} className="space-y-2 rounded-lg border border-border p-3">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="min-w-0 flex-1 break-all font-semibold">
                {share.projectName} · {share.revision.slice(-10)}
              </h3>
              <span className="rounded bg-muted px-2 py-1 text-xs">
                {t(share.accepted ? "knowledge.accepted" : "knowledge.pending")}
              </span>
            </div>
            <p className="break-words text-muted-foreground">
              {share.jobTitle} · {t(incoming ? "knowledge.incoming" : "knowledge.outgoing")}{" "}
              {incoming ? share.ownerName : share.recipientName} ·{" "}
              {(incoming ? share.ownerId : share.recipientId).slice(-8)}
            </p>
            {incoming && share.accepted && <SharedSearch api={api} bot={bot} share={share} />}
            <div className="flex gap-2">
              {incoming && !share.accepted && (
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() => void confirm("accept" + share.id, () => api.accept(request))}
                >
                  {pending === "accept" + share.id ? t("tools.confirm") + " · " : ""}
                  {t("knowledge.accept")}
                </Button>
              )}
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() => void confirm("revoke" + share.id, () => api.revoke(request))}
              >
                {pending === "revoke" + share.id ? t("tools.confirm") + " · " : ""}
                {t(`knowledge.${action}`)}
              </Button>
              {pending.endsWith(share.id) && cancel}
            </div>
          </article>
        );
      })}
    </div>
  );
}

export function KnowledgeLinksPane(props: Props & { view: "sharing" | "graph" }) {
  const t = useTranslations();
  const [id, setId] = useState("");
  const index = props.indexes.find((i) => i.projectId === id) ?? props.indexes[0];
  if (props.view === "sharing")
    return <Sharing {...props} projectId={index?.projectId ?? ""} change={setId} />;
  if (!index) return <p>{t("knowledge.noIndex")}</p>;
  return (
    <>
      <Folder {...props} value={index.projectId} change={setId} />
      <Graph
        key={index.projectId + index.revision}
        api={props.api}
        bot={props.bot}
        projectId={index.projectId}
      />
    </>
  );
}
