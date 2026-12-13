import { useTranslations } from "@kipivo/i18n/desktop";
import type { BotHistoryEntry } from "@kipivo/protocol/domain";
import {
  Dialog,
  MessageActions,
  MessageAttribution,
  ResponseComparison,
  ThinkingIndicator,
} from "@kipivo/ui/web";
import { Component, memo, useEffect, useState, type ReactNode } from "react";
import { Markdown, StreamingMarkdown } from "@voidmix/ui/integrations/markdown";
import { replyMarkdown } from "../lib/bot-markdown";
import { canCompare } from "../lib/bot-chat-model";

class ReplyBoundary extends Component<{ text: string; children: ReactNode }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? (
      <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{this.props.text}</p>
    ) : (
      this.props.children
    );
  }
}

export const ReplyText = memo(function ReplyText({ text }: { text: string }) {
  return (
    <ReplyBoundary text={text}>
      <Markdown {...replyMarkdown}>{text}</Markdown>
    </ReplyBoundary>
  );
});

export function CopyReply({ text }: { text: string }) {
  const t = useTranslations();
  const [status, setStatus] = useState<"copied" | "copyFailed">();
  useEffect(() => {
    if (!status) return;
    const timeout = setTimeout(() => setStatus(undefined), 2400);
    return () => clearTimeout(timeout);
  }, [status]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setStatus("copied");
    } catch {
      setStatus("copyFailed");
    }
  }
  return (
    <button
      type="button"
      className="rounded px-1.5 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
      aria-live="polite"
      onClick={() => void copy()}
    >
      {t(status ? `studio.${status}` : "studio.copyAnswer")}
    </button>
  );
}

export function WaitingForReply({ target, partial }: { target: string; partial?: string }) {
  const t = useTranslations();
  return (
    <div className="mx-auto w-full max-w-3xl space-y-2 text-sm">
      <ThinkingIndicator target={target} label={t(partial ? "studio.writing" : "studio.waiting")} />
      {partial && (
        <ReplyBoundary text={partial}>
          <StreamingMarkdown {...replyMarkdown}>{partial}</StreamingMarkdown>
        </ReplyBoundary>
      )}
    </div>
  );
}

function Attribution({ turn }: { turn: BotHistoryEntry }) {
  const t = useTranslations();
  return (
    <MessageAttribution model={turn.answeredBy} time={turn.createdAt}>
      {turn.autoRoute && <span className="text-xs text-muted-foreground">{t("studio.route")}</span>}
    </MessageAttribution>
  );
}

function answer(item: BotHistoryEntry) {
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Attribution turn={item} />
        <MessageActions>
          <CopyReply text={item.answer} />
        </MessageActions>
      </div>
      <ReplyText text={item.answer} />
    </>
  );
}

export function BotReply({
  botName,
  turn,
  previous,
}: {
  botName: string;
  turn: BotHistoryEntry;
  previous?: BotHistoryEntry;
}) {
  const t = useTranslations();
  const compare = previous && canCompare(previous, turn);

  const [open, setOpen] = useState(false);
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <strong className="max-w-full truncate">{botName}</strong>
        <Attribution turn={turn} />
        <MessageActions>
          {compare && (
            <button
              type="button"
              className="rounded px-1.5 py-1 text-xs text-primary hover:bg-muted"
              aria-haspopup="dialog"
              onClick={() => {
                setOpen(true);
              }}
            >
              {t("studio.compare")}
            </button>
          )}
          <CopyReply text={turn.answer} />
        </MessageActions>
      </div>
      <ReplyText text={turn.answer} />
      {compare && (
        <Dialog
          open={open}
          onOpenChange={setOpen}
          title={t("studio.compare")}
          closeLabel={t("settings.close")}
          width="min(68rem,94vw)"
        >
          {open && (
            <div className="space-y-4 p-5">
              <p className="max-h-32 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]">
                {turn.question}
              </p>
              <p className="text-xs text-muted-foreground">{t("studio.compareNote")}</p>
              <ResponseComparison left={answer(previous)} right={answer(turn)} />
            </div>
          )}
        </Dialog>
      )}
    </>
  );
}
