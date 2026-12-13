import { StopReply } from "./bot-chat-controls";
import { CopyReply, ReplyText, WaitingForReply } from "./bot-reply";
import { BotChatModel } from "./bot-chat-model";
import { saveFloatingThread } from "../lib/bot-drafts";
import { chatTarget } from "../lib/bot-chat-model";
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
  const [selection, setSelection] = useState("");
  const [turns, setTurns] = useState<{ question: string; answer: string; answeredBy?: string }[]>(
    [],
  );
  const lastRequest = useRef<{ key: string; id: string } | null>(null);
  const [threadId, setThreadId] = useState<string>();
  const [text, setText] = useState("");
  const [pending, setPending] = useState<{
    target: string;
    requestId: string;
    botId: string;
    workspaceId: string;
  }>();
  const busy = !!pending;
  const [error, setError] = useState<
    ReturnType<typeof botRequestError> | "desk.failed" | "desk.failedChat"
  >();
  const [attempt, retry] = useState(0);
  const area = useRef<HTMLTextAreaElement>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const active = bots?.find((bot) => bot.botId === current);
  const chat = chatTarget(active?.models ?? [], active?.modelProfile ?? "", selection);
  const clear = () => {
    setSelection("");
    lastRequest.current = null;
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
    if (!active || !chat.model || busy || !text.trim()) return;
    const { workspaceId, botId } = active;

    setError(undefined);
    try {
      const key = JSON.stringify([botId, threadId, text.trim(), selection]);
      if (lastRequest.current?.key !== key) lastRequest.current = { key, id: crypto.randomUUID() };
      setPending({
        botId,
        workspaceId,
        requestId: lastRequest.current.id,
        target: chat.model.name + " · " + chat.model.modelId,
      });
      const result = await rpc.botWorkbench.chat({
        ...chat.input,
        workspaceId,
        botId,
        threadId,
        requestId: lastRequest.current.id,
        question: text.trim(),
      });
      lastRequest.current = null;
      setTurns((prev) => [
        ...prev,
        { question: text, answer: result.answer, answeredBy: result.answeredBy },
      ]);
      try {
        saveFloatingThread(localStorage, userId, botId, result.threadId, selection);
      } catch {
        // Keep the successful answer even when webview storage is unavailable.
      }
      setThreadId(result.threadId);
      setText("");
    } catch (cause) {
      setError(botRequestError(cause) ?? "desk.failedChat");
    } finally {
      setPending(undefined);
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
              {item.name}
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
        {!turns.length && !busy && (
          <p className="text-xs leading-relaxed text-muted-foreground">
            {bots?.length === 0 ? t("desk.noBots") : t("desk.intro")}
          </p>
        )}
        {turns.map((item, index) => (
          <div key={index} className="space-y-2">
            <p className="ml-auto w-fit max-w-[88%] rounded-lg bg-muted px-3 py-2">
              {item.question}
            </p>
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-xs text-muted-foreground">{item.answeredBy}</span>
              <CopyReply text={item.answer} />
            </div>
            <ReplyText text={item.answer} />
          </div>
        ))}
        {pending && <WaitingForReply target={pending.target} />}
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
        {active && (
          <BotChatModel
            primary={active.modelProfile}
            models={active.models}
            value={selection}
            onChange={(v) => {
              setSelection(v);
              setError(undefined);
              area.current?.focus();
            }}
            disabled={busy}
          />
        )}
        {active && !chat.model && !chat.stale && (
          <p role="alert" className="text-xs">
            {t("bot.configureModel")}
          </p>
        )}
        {chat.input.modelProfile && (
          <p className="text-xs text-muted-foreground">{t("studio.shareHistory")}</p>
        )}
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
          {pending ? (
            <StopReply
              key={pending.requestId}
              stop={() =>
                rpc.botWorkbench.stop({
                  workspaceId: pending.workspaceId,
                  botId: pending.botId,
                  requestId: pending.requestId,
                })
              }
            />
          ) : (
            <Button
              type="submit"
              disabled={!active || !chat.model || busy || !text.trim()}
              size="sm"
            >
              {t("bot.send")}
            </Button>
          )}
        </div>
      </form>
    </main>
  );
}
