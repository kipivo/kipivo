import type { CoreRpcClient } from "@kipivo/client";
import type { BotConsultContext, BotUsage } from "@kipivo/protocol/domain";
import { useTranslations } from "@kipivo/i18n/desktop";
import { Button } from "@kipivo/ui/web";
import { useEffect, useRef, useState } from "react";
import type { ChatModel } from "../../lib/bot-chat-model";
import { botRequestError } from "../../lib/bot-request-error";
type Scope = { workspaceId: string; botId: string };
type Base = { rpc: CoreRpcClient; scope: Scope };
type Props = Base & {
  question: string;
  threadId?: string;
  projectIds: string[];
  models: ChatModel[];
  primary?: ChatModel;
  disabled: boolean;
  onDraft: (text: string) => void;
};
export function UsageLine({ rpc, scope, revision }: Base & { revision?: number }) {
  const [usage, set] = useState<BotUsage>();
  const t = useTranslations();
  const { botId, workspaceId } = scope;
  useEffect(() => {
    let live = true;
    set(undefined);
    void rpc.botStudio.usage({ botId, workspaceId }).then(
      (u) => {
        if (live) set(u);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [rpc, botId, workspaceId, revision]);
  if (!usage) return null;
  const today = usage.rows.filter((row) => row.day === usage.today);
  const total = today.reduce((n, r) => n + r.input + r.output, 0);
  const usd = today.reduce((n, r) => n + r.usd, 0);
  const unpriced = today.some((r) => r.unpriced);
  return (
    <p className="text-xs text-muted-foreground">
      {t("preview.usage", {
        count: today.reduce((n, r) => n + r.requests, 0),
        tokens: total,
        cost: unpriced ? t("preview.unpriced") : "$" + usd.toFixed(4),
      })}
      {usage.policy.dailyTokens !== null &&
        " · " + t("preview.tokensLeft", { tokens: Math.max(0, usage.policy.dailyTokens - total) })}
      {usage.policy.dailyUsd !== null &&
        !unpriced &&
        " · " + t("preview.usdLeft", { usd: Math.max(0, usage.policy.dailyUsd - usd).toFixed(4) })}
    </p>
  );
}
export function BotConsult(props: Props) {
  const t = useTranslations();
  const [open, set] = useState(false);
  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        disabled={props.disabled || !props.question.trim() || !props.models.length}
        onClick={() => set(true)}
      >
        {t("preview.compare")}
      </Button>
      {open && <ConsultDialog {...props} close={() => set(false)} />}
    </>
  );
}
type Results = Awaited<ReturnType<CoreRpcClient["bots"]["consult"]>>;
function ConsultDialog({
  rpc,
  scope,
  question,
  threadId,
  projectIds,
  models,
  primary,
  onDraft,
  close,
}: Props & { close: () => void }) {
  const t = useTranslations();
  const dialog = useRef<HTMLDialogElement>(null);
  const [context, set] = useState<BotConsultContext>();
  const [picked, pick] = useState<string[]>(primary ? [primary.modelRevision] : []);
  const [notes, choose] = useState<string[]>([]);
  const [summary, include] = useState(false);
  const [pending, wait] = useState<string>();
  const [error, fail] = useState("");
  const [results, show] = useState<Results>();
  const [input] = useState(() => ({ ...scope, question: question.trim(), threadId, projectIds }));
  useEffect(() => {
    let live = true;
    const panel = dialog.current!;
    panel.showModal();
    void rpc.bots.consultPreview(input).then(
      (x) => {
        if (live) set(x);
      },
      () => {
        if (live) fail(t("bot.stale"));
      },
    );
    return () => {
      live = false;
      panel.close();
    };
  }, [rpc, input]);
  const targets = models.filter((m) => picked.includes(m.modelRevision));
  const memories = context?.memories.filter((m) => notes.includes(m.id)) ?? [];
  const history = summary
    ? context?.summary.notes.map(({ question, answer }) => ({ question, answer }))
    : [];
  const size = JSON.stringify({
    question: context?.question,
    history,
    memories: memories.map((m) => m.text),
  }).length;
  async function send() {
    if (!context || !targets.length || pending) return;
    const requestId = crypto.randomUUID();
    wait(requestId);
    fail("");
    try {
      show(
        await rpc.bots.consult({
          ...input,
          requestId,
          digest: context.digest,
          models: targets.map((m) => ({ profileName: m.name, modelRevision: m.modelRevision })),
          summary,
          memoryIds: notes,
          confirm: true,
        }),
      );
    } catch (e) {
      fail(t(botRequestError(e) ?? "bot.error"));
    } finally {
      wait(undefined);
    }
  }
  function toggle(items: string[], id: string) {
    return items.includes(id) ? items.filter((x) => x !== id) : [...items, id];
  }
  const answers = results?.filter((r) => r.answer) ?? [];
  return (
    <dialog
      ref={dialog}
      aria-label={t("preview.compare")}
      onCancel={(e) => {
        e.preventDefault();
        if (!pending) close();
      }}
      className="m-auto max-h-[85vh] w-[90vw] max-w-4xl space-y-4 overflow-auto rounded-xl border border-border bg-card p-5 text-sm text-foreground shadow-xl backdrop:bg-black/40"
    >
      <header className="flex items-center justify-between">
        <h2 className="font-semibold">{t("preview.compare")}</h2>
        <Button size="sm" variant="ghost" disabled={!!pending} onClick={close}>
          {t("settings.close")}
        </Button>
      </header>
      <p className="text-xs text-muted-foreground">{t("preview.explain")}</p>
      <UsageLine rpc={rpc} scope={scope} revision={results?.length} />
      {error && <p role="alert">{error}</p>}
      {context && (
        <>
          <p className="max-h-32 overflow-auto rounded-lg bg-muted/40 p-3 whitespace-pre-wrap [overflow-wrap:anywhere]">
            {context.question}
          </p>
          {results ? (
            <>
              <div className="grid gap-3 sm:grid-cols-[repeat(auto-fit,minmax(230px,1fr))]">
                {results.map((r) => (
                  <section
                    key={r.name}
                    className="flex min-w-0 flex-col gap-2 rounded-lg border border-border p-3"
                  >
                    <strong className="break-all">{r.name}</strong>
                    {r.answer ? (
                      <>
                        <p className="max-h-80 grow overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]">
                          {r.answer}
                        </p>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => {
                            onDraft(r.answer!.slice(0, 8000));
                            close();
                          }}
                        >
                          {t("preview.adopt")}
                        </Button>
                      </>
                    ) : (
                      <p role="alert">{t(botRequestError(new Error(r.error)) ?? "bot.error")}</p>
                    )}
                  </section>
                ))}
              </div>
              {answers.length > 1 && (
                <Button
                  size="sm"
                  onClick={() => {
                    const length = Math.floor(7200 / answers.length);
                    onDraft(
                      [
                        t("preview.synthesis"),
                        ...answers.map((r) => r.name + "\n" + r.answer!.slice(0, length)),
                      ]
                        .join("\n\n")
                        .slice(0, 8000),
                    );
                    close();
                  }}
                >
                  {t("preview.combine")}
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => show(undefined)}>
                {t("preview.revise")}
              </Button>
            </>
          ) : (
            <>
              <fieldset disabled={!!pending} className="space-y-3">
                <legend className="font-medium">{t("preview.destinations")}</legend>
                {models.map((m) => (
                  <label key={m.modelRevision} className="flex items-center gap-2 break-all">
                    <input
                      type="checkbox"
                      disabled={picked.length >= 3 && !picked.includes(m.modelRevision)}
                      checked={picked.includes(m.modelRevision)}
                      onChange={() => pick(toggle(picked, m.modelRevision))}
                    />
                    {m.name} · {m.modelId} · {m.origin}
                  </label>
                ))}
                {context.summary.notes.length > 0 && (
                  <>
                    <label className="flex gap-2">
                      <input type="checkbox" checked={summary} onChange={() => include(!summary)} />
                      {t("preview.history", {
                        count: context.summary.count,
                        notes: context.summary.notes.length,
                      })}
                    </label>
                    {summary && (
                      <div className="max-h-40 space-y-2 overflow-auto text-xs">
                        {context.summary.notes.map((n) => (
                          <p key={n.turnId} className="break-all">
                            {n.question} · {n.answer}
                          </p>
                        ))}
                      </div>
                    )}
                  </>
                )}
                {!!context.memories.length && <p>{t("preview.memories")}</p>}
                {context.memories.map((m) => (
                  <label key={m.id} className="flex gap-2 break-all">
                    <input
                      type="checkbox"
                      checked={notes.includes(m.id)}
                      onChange={() => choose(toggle(notes, m.id))}
                    />
                    {m.text}
                  </label>
                ))}
              </fieldset>
              <footer className="flex items-center justify-between gap-2">
                <span>{t("preview.size", { size, count: targets.length })}</span>
                {pending ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() =>
                      void rpc.bots
                        .stopConsult({ ...scope, requestId: pending })
                        .catch(() => fail(t("bot.error")))
                    }
                  >
                    {t("preview.stop")}
                  </Button>
                ) : (
                  <Button size="sm" disabled={!targets.length} onClick={() => void send()}>
                    {t("preview.send")}
                  </Button>
                )}
              </footer>
            </>
          )}
        </>
      )}
    </dialog>
  );
}
