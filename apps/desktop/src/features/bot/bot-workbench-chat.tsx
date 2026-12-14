import { useFallback, FallbackPicker, FallbackNotice, RetryReply } from "./bot-fallback";
import { startReplyTimer, type ReplySample } from "../../lib/bot-timings";
import { botSelectionKey } from "../../lib/bot-drafts";
import { ReplyTiming } from "./bot-timings";
import { useReplyStop } from "./use-reply-stop";
import { BotComposer, StopReply } from "./bot-chat-controls";
import { CopyReply, ReplyText, WaitingForReply } from "./bot-reply";
import { BotChatModel } from "./bot-chat-model";
import { saveFloatingThread } from "../../lib/bot-drafts";
import { chatTarget } from "../../lib/bot-chat-model";
import { botRequestError } from "../../lib/bot-request-error";
import type { CoreRpcClient } from "@kipivo/client";
import { useLocale, useTranslations } from "@kipivo/i18n/desktop";
import { Alert, Badge, Button, Select, MessageList, MessageBubble } from "@kipivo/ui/web";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState, useRef } from "react";

type Choices = Awaited<ReturnType<CoreRpcClient["botWorkbench"]["choices"]>>;

export function BotFloatChat({ rpc, userId }: { rpc: CoreRpcClient; userId: string }) {
  const t = useTranslations();
  const { locale } = useLocale();
  const [bots, setBots] = useState<Choices>();
  const [current, setCurrent] = useState("");
  const [selection, setSelection] = useState("");
  const [turns, setTurns] = useState<
    { question: string; answer: string; answeredBy?: string; sample?: ReplySample }[]
  >([]);
  const lastRequest = useRef<{ key: string; id: string } | null>(null);
  const [threadId, setThreadId] = useState<string>();
  const [text, setText] = useState("");
  const [pending, setPending] = useState<{
    target: string;
    onFirst: () => void;
    requestId: string;
    botId: string;
    workspaceId: string;
  }>();
  const cancellation = useReplyStop(pending, ({ workspaceId, botId, requestId }) =>
    rpc.botWorkbench.stop({ workspaceId, botId, requestId }),
  );
  const busy = !!pending;
  const [error, setError] = useState<
    ReturnType<typeof botRequestError> | "desk.failed" | "desk.failedChat"
  >();
  const [attempt, retry] = useState(0);
  const area = useRef<HTMLTextAreaElement>(null);
  // A new conversation may have the same Bot and no thread ID yet. Reset
  // AgentComposer's internal retry state even when both values are unchanged.
  const [conversation, newConversation] = useState(0);

  const active = bots?.find((bot) => bot.botId === current);
  const chat = chatTarget(active?.models ?? [], active?.modelProfile ?? "", selection);
  const backup = useFallback(
    JSON.stringify([userId, current, conversation, threadId]),
    chat.model,
    active?.models ?? [],
  );
  const clear = () => {
    newConversation((n) => n + 1);
    setSelection("");
    lastRequest.current = null;
    setTurns([]);
    setText("");
    setThreadId(undefined);
    setError(undefined);
  };
  useEffect(() => {
    let live = true;
    let loading = false;
    const refresh = async () => {
      if (loading) return;
      loading = true;
      try {
        const rows = await rpc.botWorkbench.choices({});
        if (!live) return;
        setBots(rows);
        setError((prev) => (prev === "desk.failed" ? undefined : prev));
        if (!rows.some((b) => b.botId === current)) {
          setCurrent(rows[0]?.botId ?? "");
          clear();
        }
      } catch {
        if (live) setError("desk.failed");
      } finally {
        loading = false;
      }
    };
    void refresh();
    const focus = () => {
      void refresh();
      area.current?.focus();
    };
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, 8000);
    window.addEventListener("focus", focus);
    return () => {
      live = false;
      clearInterval(timer);
      window.removeEventListener("focus", focus);
    };
  }, [current, rpc, attempt]);
  useEffect(() => {
    if (!busy) area.current?.focus();
  }, [busy, current, conversation, selection]);
  async function ask() {
    if (!active || !chat.model || busy || !text.trim() || backup.stale) return false;
    const { workspaceId, botId } = active;

    setError(undefined);
    const key = JSON.stringify([
      workspaceId,
      botId,
      threadId,
      text.trim(),
      locale,
      chat.model.modelRevision,
      backup.selected,
    ]);
    if (lastRequest.current?.key !== key) lastRequest.current = { key, id: crypto.randomUUID() };
    const request = lastRequest.current;
    const timer = startReplyTimer(
      botSelectionKey(userId),
      botId,
      request.id,
      chat.model.name,
      backup.backup?.name,
    );
    try {
      setPending({
        botId,
        workspaceId,
        requestId: request.id,
        onFirst: timer.onFirst,
        target:
          chat.model.name +
          " · " +
          chat.model.modelId +
          (backup.backup ? " → " + backup.backup.name : ""),
      });
      const result = await rpc.botWorkbench.chat({
        ...chat.input,
        ...backup.input,
        workspaceId,
        botId,
        threadId,
        requestId: request.id,
        question: text.trim(),
        uiLocale: locale,
      });
      const sample = timer.success(result.answeredBy);
      // A choices refresh may have removed the Bot while awaiting its reply.
      if (lastRequest.current !== request) return false;
      lastRequest.current = null;
      backup.choose("");
      setText("");
      setTurns((prev) => [
        ...prev,
        { question: text, answer: result.answer, answeredBy: result.answeredBy, sample },
      ]);
      try {
        saveFloatingThread(localStorage, userId, botId, result.threadId, selection);
      } catch {
        // Keep the successful answer even when webview storage is unavailable.
      }
      setThreadId(result.threadId);
      return true;
    } catch (cause) {
      timer.failure(cause);
      if (lastRequest.current === request) setError(botRequestError(cause) ?? "desk.failedChat");
      return false;
    } finally {
      setPending(undefined);
    }
  }
  return (
    <main className="flex h-screen w-full min-w-0 flex-col gap-3 bg-background p-4 text-sm text-foreground">
      <div className="flex items-center gap-2 border-b border-border pb-3">
        <Select
          className="min-w-0 flex-1"
          size="sm"
          aria-label={t("desk.choose")}
          value={current || null}
          disabled={busy || !bots?.length}
          onChange={(id) => {
            clear();
            setCurrent(id);
          }}
          options={(bots ?? []).map((item) => ({ value: item.botId, label: item.name }))}
        />
        <Button variant="ghost" size="sm" disabled={busy} onClick={clear}>
          {t("bot.new")}
        </Button>
      </div>
      {active && (
        <button
          type="button"
          className="flex flex-wrap items-center gap-1.5 rounded-control border border-border/70 bg-card/70 px-2.5 py-1.5 text-xs text-muted-foreground transition-colors hover:border-border hover:text-foreground"
          title={t("assistant.ops.main")}
          onClick={() =>
            void invoke("kipivo_open_main", {
              userId,
              workspaceId: active.workspaceId,
              botId: active.botId,
              threadId,
            }).catch(() => setError("desk.failed"))
          }
        >
          {(["active", "approvals", "failed", "unread"] as const).map((k) => {
            const count = active.progress[k];
            const tone =
              count === 0
                ? "neutral"
                : k === "failed"
                  ? "danger"
                  : k === "approvals"
                    ? "warning"
                    : "info";
            return (
              <Badge key={k} size="sm" tone={tone}>
                {t(`assistant.ops.float.${k}`)} {count}
              </Badge>
            );
          })}
          <span className="ml-auto">↗</span>
        </button>
      )}
      <MessageList
        key={current}
        follow={!pending}
        className="min-h-0 flex-1 space-y-3 overflow-y-auto break-words whitespace-pre-wrap"
      >
        {!turns.length && !busy && (
          <p className="text-xs leading-relaxed text-muted-foreground">
            {bots?.length === 0 ? t("desk.noBots") : t("desk.intro")}
          </p>
        )}
        {turns.map((item, index) => (
          <div key={index} className="space-y-2">
            <MessageBubble role="user">
              <span dir="auto">{item.question}</span>
            </MessageBubble>
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-xs text-muted-foreground">{item.answeredBy}</span>
              <CopyReply text={item.answer} />
            </div>
            <ReplyTiming sample={item.sample} />
            <ReplyText text={item.answer} />
          </div>
        ))}
        {pending && (
          <div className="min-w-0 space-y-2">
            <MessageBubble role="user" className="max-h-28 overflow-auto">
              <span dir="auto">{text}</span>
            </MessageBubble>
            <WaitingForReply
              key={pending.requestId}
              request={pending}
              rpc={rpc}
              target={pending.target}
              floating
            />
          </div>
        )}
      </MessageList>
      {pending && <StopReply key={pending.requestId} {...cancellation} />}
      <div hidden={busy} className="min-w-0 max-h-[62%] space-y-1 overflow-y-auto">
        {active && (
          <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-1">
            <BotChatModel
              primary={active.modelProfile}
              models={active.models}
              value={selection}
              onChange={(v) => {
                setSelection(v);
                setError(undefined);
              }}
              disabled={busy}
            />
            <FallbackPicker value={backup} disabled={busy} />
          </div>
        )}
        {backup.backup && <FallbackNotice backup={backup.backup} />}
        {(error === "bot.modelBusy" || error === "bot.modelTimeout") && (
          <RetryReply
            disabled={busy || !text.trim() || !chat.model || backup.stale}
            onRetry={() => void ask()}
          />
        )}
        {active && !chat.model && !chat.stale && (
          <Alert tone="error" className="text-xs">
            {t("bot.configureModel")}
          </Alert>
        )}
        {chat.input.modelProfile && (
          <p className="text-xs text-muted-foreground">{t("studio.shareHistory")}</p>
        )}
        <BotComposer
          key={JSON.stringify([conversation, selection, busy])}
          inputRef={area}
          value={text}
          onValueChange={(v) => {
            setText(v);
            if (!v) backup.choose("");
          }}
          onSend={ask}
          disabled={busy || !active}
          sendDisabled={!chat.model || backup.stale}
          error={error && t(error)}
          actions={
            active ? (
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
            )
          }
        />
      </div>
    </main>
  );
}
