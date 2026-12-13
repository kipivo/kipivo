import { BotReviewPanel } from "./bot-review";
import type { CoreRpcClient } from "@kipivo/client";
import { useTranslations } from "@kipivo/i18n/desktop";
import type { Bot, BotLessonDraft, BotLessonRun, BotMemory } from "@kipivo/protocol/domain";
import { Select, Button } from "@kipivo/ui/web";
import { useEffect, useState } from "react";
import { botField as field } from "./bot-settings";

type Props = {
  rpc: CoreRpcClient;
  bot: Bot;
  busy: boolean;
  perform: (action: () => Promise<void>) => Promise<void>;
  onChange: (next: Bot) => void;
  onMemory: () => void;
  onAutomations: () => void;
  onRun: (id: string) => void;
};
type Skill = Awaited<ReturnType<CoreRpcClient["skills"]["list"]>>[number];

function Catalog({
  rpc,
  bot,
  busy,
  perform,
  onChange,
  query,
  setQuery,
}: Props & { query: string; setQuery: (v: string) => void }) {
  const t = useTranslations();
  const [items, setItems] = useState<Skill[]>();
  const [error, setError] = useState(false);

  const [selected, setSelected] = useState(bot.skills);
  useEffect(() => {
    let active = true;
    void rpc.skills.list().then(
      (list) => {
        if (active) setItems(list);
      },
      () => {
        if (active) setError(true);
      },
    );
    return () => {
      active = false;
    };
  }, [rpc]);
  const missing = items ? selected.filter((name) => !items.some((item) => item.name === name)) : [];
  const shown = items?.filter((item) =>
    (item.name + " " + item.description).toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">{t("learning.catalog", { count: selected.length })}</h2>
        <Button
          size="sm"
          disabled={
            busy ||
            !items ||
            missing.length > 0 ||
            JSON.stringify(selected) === JSON.stringify(bot.skills)
          }
          onClick={() =>
            void perform(async () => {
              const next = await rpc.bots.update({
                workspaceId: bot.workspaceId,
                botId: bot.id,
                skills: selected,
                expectedSkills: bot.skills,
              });
              onChange(next);
              setSelected(next.skills);
            })
          }
        >
          {t("learning.apply")}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">{t("learning.help")}</p>
      {missing.map((name) => (
        <div key={name} className="flex items-center justify-between gap-2">
          <span className="break-all">
            {name} · {t("learning.missing")}
          </span>
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() => setSelected(selected.filter((x) => x !== name))}
          >
            {t("learning.deselect")}
          </Button>
        </div>
      ))}
      {!items?.length ? (
        <p className="text-muted-foreground">
          {t(error ? "bot.skillsError" : items ? "bot.noSkills" : "bot.syncing")}
        </p>
      ) : (
        <>
          <input
            type="search"
            aria-label={t("learning.search")}
            placeholder={t("learning.search")}
            className={field}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="max-h-60 space-y-1 overflow-auto">
            {!shown?.length && <p>{t("learning.noMatch")}</p>}
            {shown?.map(({ name, description, scope }) => {
              const checked = selected.includes(name);
              return (
                <label
                  key={name}
                  className="flex cursor-pointer items-start gap-3 rounded-md p-2 hover:bg-muted"
                >
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={checked}
                    disabled={busy || (!checked && selected.length >= 64)}
                    onChange={() =>
                      setSelected(
                        checked ? selected.filter((x) => x !== name) : [...selected, name],
                      )
                    }
                  />
                  <span className="min-w-0 break-words">
                    <strong>{name}</strong> ·{" "}
                    <span className="text-xs text-muted-foreground">{t(`learning.${scope}`)}</span>
                    <span className="block text-xs text-muted-foreground">{description}</span>
                  </span>
                </label>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}

export function BotSkillsPane(props: Props) {
  const { rpc, bot, busy, perform, onRun, onMemory } = props;
  const t = useTranslations();
  const [query, setQuery] = useState("");
  const [review, setReview] = useState(false);
  const [project, setProject] = useState("");
  const [revision, setRevision] = useState(0);
  const [runs, setRuns] = useState<BotLessonRun[]>();
  const [saved, setSaved] = useState<BotMemory[]>();
  const [failed, setFailed] = useState(false);
  const [draft, setDraft] = useState<BotLessonDraft>();
  const [text, setText] = useState("");
  const [notice, setNotice] = useState(false);
  const scope = { workspaceId: bot.workspaceId, botId: bot.id };
  const api = rpc.botLibrary;
  const folder = (id: string | null) => {
    const current = bot.folders.find((f) => f.id === id);
    if (!current) return t("library.detached");
    return bot.folders.some((f) => f.id !== id && f.name === current.name)
      ? current.rootPath
      : current.name;
  };
  useEffect(() => {
    let stale = false;
    const input = { workspaceId: bot.workspaceId, botId: bot.id, projectId: project || undefined };
    setFailed(false);
    setRuns(undefined);
    setSaved(undefined);
    void Promise.all([api.lessonRuns(input), api.memories({ ...input, source: "run" })]).then(
      ([sources, notes]) => {
        if (!stale) {
          setRuns(sources);
          setSaved(notes.memories);
        }
      },
      () => {
        if (!stale) setFailed(true);
      },
    );
    return () => {
      stale = true;
    };
  }, [rpc, bot.workspaceId, bot.id, project, revision]);
  const status = (run: BotLessonRun) => (
    <div className="min-w-0 grow break-words">
      <strong>{folder(run.projectId)}</strong> · {t(`status.${run.status}`)} ·{" "}
      {t(`learning.${run.check}`)}
      <p className="break-all text-xs text-muted-foreground">
        {new Date(run.updatedAt).toLocaleString()} · {run.runId}
      </p>
    </div>
  );
  return (
    <div className="mx-auto w-full max-w-2xl space-y-5 overflow-auto p-6 text-sm">
      <div className="flex gap-2 border-b border-border pb-3">
        <Button
          size="sm"
          variant={!review ? "secondary" : "ghost"}
          aria-pressed={!review}
          disabled={busy}
          onClick={() => setReview(false)}
        >
          {t("recap.library")}
        </Button>
        <Button
          size="sm"
          variant={review ? "secondary" : "ghost"}
          aria-pressed={review}
          disabled={busy || !!draft}
          onClick={() => setReview(true)}
        >
          {t("recap.title")}
        </Button>
      </div>
      {review && (
        <BotReviewPanel
          {...props}
          folder={folder}
          onSkill={(name) => {
            setQuery(name);
            setReview(false);
          }}
        />
      )}
      <div className={review ? "hidden" : "space-y-5"}>
        <Catalog {...props} query={query} setQuery={setQuery} />
        <section className="space-y-3 border-t border-border pt-5">
          <h2 className="font-semibold">{t("learning.learn")}</h2>
          <p className="text-xs text-muted-foreground">{t("learning.about")}</p>
          {draft ? (
            <form
              className="space-y-3 rounded-lg border border-border p-4"
              onSubmit={(event) => {
                event.preventDefault();
                const key =
                  String(new FormData(event.currentTarget).get("key") ?? "").trim() || undefined;
                void perform(async () => {
                  await api.saveLesson({
                    ...scope,
                    confirm: true,
                    digest: draft.digest,
                    runId: draft.runId,
                    text,
                    key,
                  });
                  setDraft(undefined);
                  setNotice(true);
                  setRevision((x) => x + 1);
                });
              }}
            >
              {status(draft)}
              <input
                className={field}
                name="key"
                disabled={busy}
                aria-label={t("library.memoryKey")}
                placeholder={t("library.memoryKey")}
                maxLength={64}
              />
              <textarea
                rows={4}
                disabled={busy}
                className={field}
                aria-label={t("learning.guidance")}
                placeholder={t("learning.guidance")}
                required
                maxLength={512}
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                {t("learning.review", { folder: folder(draft.projectId) })} · {text.length}/512
              </p>
              <div className="flex flex-wrap justify-end gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => setDraft(undefined)}
                >
                  {t("common.cancel")}
                </Button>
                <Button size="sm" type="submit" disabled={busy || !text.trim()}>
                  {t("learning.confirm")}
                </Button>
              </div>
            </form>
          ) : (
            <>
              <div className="flex gap-2">
                <Select
                  size="sm"
                  className="w-full"
                  aria-label={t("library.memoryFilter")}
                  disabled={busy}
                  value={project}
                  onChange={(nextValue) => {
                    setProject(nextValue);
                    setNotice(false);
                  }}
                  options={[
                    { value: "", label: t("library.everyScope") },
                    ...bot.folders.map((f) => ({
                      value: f.id,
                      label: `${f.name} · ${f.rootPath}`,
                    })),
                  ]}
                />
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => setRevision((x) => x + 1)}
                >
                  {t("learning.refresh")}
                </Button>
              </div>
              {notice && <p role="status">{t("learning.saved")}</p>}
              {!runs?.length && (
                <p className="text-muted-foreground">
                  {t(failed ? "bot.error" : runs ? "learning.empty" : "bot.syncing")}
                </p>
              )}
              <div className="max-h-64 overflow-auto">
                {runs?.map((run) => (
                  <article
                    key={run.runId}
                    className="flex flex-wrap items-center gap-2 border-b border-border py-3"
                  >
                    {status(run)}
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => onRun(run.runId)}
                    >
                      {t("learning.view")}
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busy}
                      onClick={() =>
                        void perform(async () => {
                          const next = await api.lessonDraft({ ...scope, runId: run.runId });
                          setNotice(false);
                          setText(next.text);
                          setDraft(next);
                        })
                      }
                    >
                      {t("learning.extract")}
                    </Button>
                  </article>
                ))}
              </div>
            </>
          )}
        </section>
        {!!saved?.length && (
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="font-semibold">{t("learning.notes", { count: saved.length })}</h2>
              <Button size="sm" variant="secondary" disabled={busy} onClick={onMemory}>
                {t("learning.manage")}
              </Button>
            </div>
            {saved.map((note) => (
              <article className="break-words rounded-lg bg-muted p-3" key={note.id}>
                <div className="flex items-center justify-between gap-2">
                  <strong>
                    {folder(note.projectId)}
                    {note.key && " · " + note.key}
                  </strong>
                  {note.sourceRunId && bot.folders.some((f) => f.id === note.projectId) && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => onRun(note.sourceRunId!)}
                    >
                      {t("learning.view")}
                    </Button>
                  )}
                </div>
                <p className="whitespace-pre-wrap">{note.text}</p>
              </article>
            ))}
          </section>
        )}
      </div>
    </div>
  );
}
