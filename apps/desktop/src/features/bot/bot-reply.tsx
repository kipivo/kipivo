import { ReplyTiming } from "./bot-timings";
import type { ReplySample } from "../../lib/bot-timings";
import type { CoreRpcClient } from "@kipivo/client";
import { useStore } from "zustand";
import { createReplyProgress, type ReplyRequest } from "../../lib/bot-reply-progress";
import { useTranslations } from "@kipivo/i18n/desktop";
import type { BotHistoryEntry } from "@kipivo/protocol/domain";
import {
  Dialog,
  MessageActions,
  MessageAttribution,
  ResponseComparison,
  ThinkingIndicator,
} from "@kipivo/ui/web";
import {
  Component,
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Markdown, StreamingMarkdown } from "@voidmix/ui/integrations/markdown";
import { replyMarkdown } from "./bot-markdown";
import { canCompare } from "../../lib/bot-chat-model";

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
    <div dir="auto" className="min-w-0 [&_pre]:[direction:ltr]">
      <ReplyBoundary text={text}>
        <Markdown {...replyMarkdown}>{text}</Markdown>
      </ReplyBoundary>
    </div>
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

function useReplyScroll() {
  const bubble = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = bubble.current;
    const log = node?.closest<HTMLElement>('[role="log"]');
    if (!node || !log) return;
    let pinned = true;
    let top = log.scrollTop;
    const scroll = () => {
      // A previous automatic scroll event may arrive after the next chunk
      // has already increased scrollHeight. Only upward movement unpins.
      if (log.scrollHeight - log.scrollTop - log.clientHeight < 32) pinned = true;
      else if (log.scrollTop < top) pinned = false;
      top = log.scrollTop;
    };
    const observer = new ResizeObserver(() => {
      if (pinned) {
        log.scrollTop = log.scrollHeight;
        top = log.scrollTop;
      }
    });
    log.addEventListener("scroll", scroll);
    observer.observe(node);
    observer.observe(log);
    return () => {
      log.removeEventListener("scroll", scroll);
      observer.disconnect();
    };
  }, []);
  return bubble;
}

export function WaitingForReply({
  target,
  request,
  rpc,
  floating = false,
}: {
  target: string;
  request: ReplyRequest & { onFirst: () => void };
  rpc: CoreRpcClient;
  floating?: boolean;
}) {
  const t = useTranslations();
  const bubble = useReplyScroll();
  const [progress] = useState(createReplyProgress);
  const { partial, slow } = useStore(progress.store);
  useEffect(
    () =>
      progress.watch(
        request,
        (input) => (floating ? rpc.botWorkbench.progress(input) : rpc.bots.progress(input)),
        request.onFirst,
      ),
    [progress, rpc, request, floating],
  );
  return (
    <div ref={bubble} className="mx-auto w-full max-w-3xl space-y-2 text-sm">
      <ThinkingIndicator target={target} label={t(partial ? "studio.writing" : "studio.waiting")} />
      {partial && (
        <div dir="auto" className="min-w-0 [&_pre]:[direction:ltr]">
          <ReplyBoundary text={partial}>
            <StreamingMarkdown {...replyMarkdown}>{partial}</StreamingMarkdown>
          </ReplyBoundary>
        </div>
      )}
      {slow && (
        <p role="status" className="text-xs leading-relaxed text-muted-foreground">
          {t(partial ? "studio.pausedStream" : "studio.slowReply")}
        </p>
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
  sample,
}: {
  sample?: ReplySample;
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
        <ReplyTiming sample={sample} />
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
