import { botRequestError } from "./bot-request-error";
import type { CoreRpcClient } from "@kipivo/client";
import { useTranslations } from "@kipivo/i18n/desktop";
import { Button } from "@kipivo/ui/web";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState, useRef } from "react";

type Choices = Awaited<ReturnType<CoreRpcClient["botWorkbench"]["choices"]>>;

export function BotFloatChat({ rpc, userId }: { rpc: CoreRpcClient; userId: string }) {
  const t = useTranslations();
  const [bots, setBots] = useState<Choices>();
  const [current, setCurrent] = useState("");
  const [turns, setTurns] = useState<{ question: string; answer: string }[]>([]);
  const [threadId, setThreadId] = useState<string>();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<
    ReturnType<typeof botRequestError> | "desk.failed" | "desk.failedChat"
  >();
  const [attempt, retry] = useState(0);
  const area = useRef<HTMLTextAreaElement>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const active = bots?.find((bot) => bot.botId === current);
  const clear = () => {
    setTurns([]);
    setText("");
    setThreadId(undefined);
    setError(undefined);
  };
  useEffect(() => {
    let live = true;
    const refresh = async () => {
      try {
        const rows = await rpc.botWorkbench.choices({});
        if (!live) return;
        setBots(rows);
        if (!rows.some((b) => b.botId === current)) {
          setCurrent(rows[0]?.botId ?? "");
          clear();
        }
      } catch {
        if (live) setError("desk.failed");
      }
    };
    void refresh();
    const focus = () => {
      void refresh();
      area.current?.focus();
    };
    window.addEventListener("focus", focus);
    return () => {
      live = false;
      window.removeEventListener("focus", focus);
    };
  }, [current, rpc, attempt]);
  useEffect(() => {
    if (!busy) area.current?.focus();
    bottom.current?.scrollIntoView();
  }, [busy, turns, current]);
  async function ask() {
    if (!active || busy || !text.trim()) return;
    const { workspaceId, botId } = active;
    setBusy(true);
    setError(undefined);
    try {
      const result = await rpc.botWorkbench.chat({
        workspaceId,
        botId,
        threadId,
        requestId: crypto.randomUUID(),
        question: text.trim(),
      });
      setTurns((prev) => [...prev, { question: text, answer: result.answer }]);
      setThreadId(result.threadId);
      setText("");
    } catch (cause) {
      setError(botRequestError(cause) ?? "desk.failedChat");
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="flex h-screen flex-col gap-3 bg-background p-4 text-sm text-foreground">
      <div className="flex items-center gap-2 border-b border-border pb-3">
        <select
          value={current}
          aria-label={t("desk.choose")}
          className="min-w-0 flex-1 truncate rounded border border-border bg-background p-1.5"
          disabled={busy}
          onChange={(e) => {
            clear();
            setCurrent(e.target.value);
          }}
        >
          {bots?.map((item) => (
            <option value={item.botId} key={item.botId}>
              {item.name} · {item.modelProfile}
            </option>
          ))}
        </select>
        <Button variant="ghost" size="sm" disabled={busy} onClick={clear}>
          {t("bot.new")}
        </Button>
      </div>
      <div
        role="log"
        className="min-h-0 flex-1 space-y-3 overflow-y-auto break-words whitespace-pre-wrap"
      >
        {!turns.length && (
          <p className="text-xs leading-relaxed text-muted-foreground">
            {bots?.length === 0 ? t("desk.noBots") : t("desk.intro")}
          </p>
        )}
        {turns.map((item, index) => (
          <div key={index} className="space-y-2">
            <p className="ml-auto w-fit max-w-[88%] rounded-lg bg-muted px-3 py-2">
              {item.question}
            </p>
            <p className="leading-relaxed">{item.answer}</p>
          </div>
        ))}
        {busy && <p>{t("bot.wait")}</p>}
        {error && <p role="alert">{t(error)}</p>}
        <div ref={bottom} />
      </div>
      <form
        className="space-y-1 rounded-lg border border-border p-2 focus-within:border-primary"
        onSubmit={(e) => {
          e.preventDefault();
          void ask();
        }}
      >
        <textarea
          className="w-full resize-none bg-transparent p-1 outline-none"
          maxLength={8000}
          ref={area}
          rows={3}
          value={text}
          placeholder={t("bot.prompt")}
          aria-label={t("bot.prompt")}
          disabled={busy || !active}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void ask();
            }
          }}
        />
        <div className="flex items-center justify-between">
          {active ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() =>
                void invoke("kipivo_open_main", {
                  userId,
                  workspaceId: active.workspaceId,
                  botId: active.botId,
                  threadId,
                }).catch(() => setError("desk.failed"))
              }
            >
              {t("desk.open")}
            </Button>
          ) : (
            <Button size="sm" type="button" onClick={() => retry((n) => n + 1)}>
              {t("desk.refresh")}
            </Button>
          )}
          <Button type="submit" disabled={!active || busy || !text.trim()} size="sm">
            {t("bot.send")}
          </Button>
        </div>
      </form>
    </main>
  );
}
