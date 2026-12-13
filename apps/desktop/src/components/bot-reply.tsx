import { useTranslations } from "@kipivo/i18n/desktop";
import type { BotHistoryEntry } from "@kipivo/protocol/domain";
import { Button } from "@kipivo/ui/web";
import { Component, memo, useEffect, useRef, useState, type ReactNode } from "react";
import Markdown from "react-markdown";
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
      <div className="bot-markdown">
        <Markdown {...replyMarkdown}>{text}</Markdown>
      </div>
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
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const start = performance.now();
    const timer = setInterval(
      () => setSeconds(Math.floor((performance.now() - start) / 1000)),
      1000,
    );
    return () => clearInterval(timer);
  }, []);
  return (
    <div className="mx-auto w-full max-w-3xl space-y-2 text-sm">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span
          aria-hidden
          className="size-2 shrink-0 rounded-full bg-primary motion-safe:animate-pulse"
        />
        <span className="min-w-0 truncate">{target}</span>
        <span className="shrink-0">{t(partial ? "studio.writing" : "studio.waiting")}</span>
        <span aria-hidden className="shrink-0 tabular-nums">
          {t("studio.elapsed", { seconds })}
        </span>
      </div>
      {partial && <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{partial}</p>}
    </div>
  );
}

function Attribution({ turn }: { turn: BotHistoryEntry }) {
  const t = useTranslations();
  const date = new Date(turn.createdAt);
  return (
    <>
      {turn.answeredBy && (
        <span
          className="max-w-full truncate rounded-md bg-muted px-2 py-0.5 text-xs font-medium"
          title={turn.answeredBy}
        >
          {turn.answeredBy}
        </span>
      )}
      {turn.autoRoute && <span className="text-xs text-muted-foreground">{t("studio.route")}</span>}
      <time
        className="text-xs tabular-nums text-muted-foreground"
        dateTime={turn.createdAt}
        title={date.toLocaleString()}
      >
        {date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}
      </time>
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
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <strong className="max-w-full truncate">{botName}</strong>
        <Attribution turn={turn} />
        <div className="ml-auto flex items-center gap-2">
          {compare && (
            <button
              type="button"
              className="rounded px-1.5 py-1 text-xs text-primary hover:bg-muted"
              aria-haspopup="dialog"
              onClick={() => {
                setOpen(true);
                dialog.current?.showModal();
              }}
            >
              {t("studio.compare")}
            </button>
          )}
          <CopyReply text={turn.answer} />
        </div>
      </div>
      <ReplyText text={turn.answer} />
      {compare && (
        <dialog
          ref={dialog}
          aria-label={t("studio.compare")}
          onClose={() => setOpen(false)}
          className="m-auto max-h-[88vh] w-[min(68rem,94vw)] overflow-auto rounded-xl border border-border bg-background text-sm text-foreground shadow-xl backdrop:bg-black/30"
        >
          <header className="sticky top-0 flex items-center justify-between border-b border-border bg-background px-5 py-3">
            <strong>{t("studio.compare")}</strong>
            <Button variant="secondary" size="sm" onClick={() => dialog.current?.close()}>
              {t("settings.close")}
            </Button>
          </header>
          {open && (
            <div className="space-y-4 p-5">
              <p className="max-h-32 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]">
                {turn.question}
              </p>
              <p className="text-xs text-muted-foreground">{t("studio.compareNote")}</p>
              <div className="grid gap-4 md:grid-cols-2">
                {[previous, turn].map((item) => (
                  <section
                    key={item.id}
                    className="min-w-0 space-y-3 rounded-lg border border-border p-4"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <Attribution turn={item} />
                      <div className="ml-auto">
                        <CopyReply text={item.answer} />
                      </div>
                    </div>
                    <ReplyText text={item.answer} />
                  </section>
                ))}
              </div>
            </div>
          )}
        </dialog>
      )}
    </>
  );
}
