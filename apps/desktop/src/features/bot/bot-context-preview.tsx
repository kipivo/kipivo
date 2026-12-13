import type { CoreRpcClient } from "@kipivo/client";
import type { Bot, BotQuestion } from "@kipivo/protocol/domain";
import { useTranslations } from "@kipivo/i18n/desktop";
import { Button } from "@kipivo/ui/web";
import { useState, useEffect } from "react";
type API = CoreRpcClient["assistant"];
type Preview = Awaited<ReturnType<API["context"]>>;

export function ContextPreview({
  rpc,
  question,
  send,
}: {
  rpc: CoreRpcClient;
  question: Omit<BotQuestion, "requestId">;
  send: (digest: string) => void;
}) {
  const t = useTranslations();
  const [data, set] = useState<Preview>();
  const [busy, wait] = useState(false);
  const [error, fail] = useState(false);
  async function load() {
    wait(true);
    fail(false);
    try {
      set(await rpc.assistant.context({ ...question, requestId: crypto.randomUUID() }));
    } catch {
      fail(true);
      set(undefined);
    } finally {
      wait(false);
    }
  }
  return (
    <div className="space-y-2 text-xs">
      <Button
        type="button"
        size="sm"
        variant="ghost"
        disabled={busy}
        onClick={() => (data ? set(undefined) : void load())}
      >
        {t(data ? "assistant.ops.hide" : "assistant.ops.preview")}
      </Button>
      {error && <span role="alert">{t("assistant.error")}</span>}
      {data && (
        <section className="space-y-2 rounded-lg border border-border p-3 break-words">
          <strong>
            {data.profile} · {data.model} · {data.origin}
          </strong>
          <p>
            {t("assistant.ops.size", {
              recent: data.history,
              older: data.older,
              chars: data.chars,
            })}
          </p>
          {(
            [
              "projects",
              "attachments",
              "skills",
              "guides",
              "memories",
              "references",
              "runs",
              "goal",
              "instructions",
              "memory",
            ] as const
          ).map((key) => {
            const values =
              key === "references"
                ? data.references.map((r) => r.projectName + " · " + r.path + ":" + r.line)
                : key === "runs"
                  ? data.runs.map((r) => r.id + " · " + r.status)
                  : key === "goal" || key === "instructions" || key === "memory"
                    ? [data[key]].filter(Boolean)
                    : data[key];
            return (
              values.length > 0 && (
                <div key={key} className="grid grid-cols-[7rem_1fr] gap-1">
                  <span className="text-muted-foreground">{t(`assistant.ops.${key}`)}</span>
                  <div className="max-h-32 min-w-0 overflow-auto whitespace-pre-wrap">
                    {values.join("\n")}
                  </div>
                </div>
              )
            );
          })}
          <p className="text-muted-foreground">{t("assistant.ops.lock")}</p>
          <Button type="button" size="sm" onClick={() => send(data.digest)}>
            {t("assistant.ops.send")}
          </Button>
        </section>
      )}
    </div>
  );
}

export function ExecutorTest({
  rpc,
  bot,
  projectId,
  turnId,
  choice,
  modelRevision,
  run,
}: {
  rpc: CoreRpcClient;
  bot: Bot;
  projectId: string;
  modelRevision?: string;
  turnId: string;
  choice?: Awaited<ReturnType<API["executors"]>>[number];
  run: (id: string) => void;
}) {
  const t = useTranslations();
  const [confirm, setConfirm] = useState(false);
  const [pending, setPending] = useState(!!choice?.probeRunId);
  const [runId, setRun] = useState(choice?.probeRunId ?? "");
  const [state, setState] = useState<
    "running" | "approval" | NonNullable<Awaited<ReturnType<API["health"]>>["result"]>
  >();
  const { workspaceId, id: botId } = bot;
  useEffect(() => {
    if (!runId) return;
    let live = true,
      timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const { status, result } = await rpc.assistant.health({ workspaceId, botId, runId });
        if (!live) return;
        if (
          result ||
          ["succeeded", "failed", "cancelled", "interrupted", "unknown"].includes(status)
        ) {
          setState(result ?? "failed");
          setPending(false);
          return;
        }
        setState(status === "awaiting_approval" ? "approval" : "running");
        timer = setTimeout(() => void poll(), 2000);
      } catch {
        if (live) {
          setState("failed");
          setPending(false);
        }
      }
    }
    void poll();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [rpc, runId, workspaceId, botId]);
  async function test() {
    setPending(true);
    setConfirm(false);
    setState("running");
    setRun("");
    try {
      if (choice) {
        const result = await rpc.assistant.probe({
          workspaceId,
          botId,
          turnId,
          projectId,
          environment: bot.environment,
          executor: choice.id,
          revision: choice.revision,
          requestId: crypto.randomUUID(),
          confirm: true,
        });
        setRun(result.runId);
      } else {
        setState(
          modelRevision
            ? await rpc.assistant.probeModel({ workspaceId, botId, modelRevision, confirm: true })
            : "failed",
        );
        setPending(false);
      }
    } catch {
      setState("failed");
      setPending(false);
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <Button
        size="sm"
        variant="secondary"
        type="button"
        disabled={pending}
        onClick={() => setConfirm(!confirm)}
      >
        {t("assistant.ops.probe")}
      </Button>
      {state && <span role="status">{t(`assistant.ops.health.${state}`)}</span>}
      {runId && (
        <Button type="button" size="sm" variant="ghost" onClick={() => run(runId)}>
          {t("learning.view")}
        </Button>
      )}
      {confirm && (
        <>
          <p>{t(choice ? "assistant.ops.probeHelp" : "assistant.ops.piHelp")}</p>
          <Button type="button" size="sm" onClick={() => void test()}>
            {t("jobs.confirm")}
          </Button>
        </>
      )}
    </div>
  );
}
