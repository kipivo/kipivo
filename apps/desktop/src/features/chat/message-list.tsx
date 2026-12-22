import type { Conversation } from "@kipivo/client/agent";
import { desktopErrorKey, useTranslations } from "@kipivo/i18n/desktop";
import { KipivoIcon } from "@kipivo/ui";
import { ArrowDown, FileDiff, Quote } from "lucide-react";
import { lazy, memo, Suspense, useEffect, useState, type RefObject } from "react";
import type { AgentKind } from "../../lib/agent.js";
import { isDesktop, isDesktopWeb } from "../../lib/runtime.js";
import type { Run, Task } from "./library.js";
import type { Proposal } from "./proposals.js";
import { Timeline } from "./timeline.js";

const Response = lazy(() => import("./response.js"));

export const chatWidth = "w-[calc(100%-3rem)] max-w-2xl max-sm:w-[calc(100%-2rem)]";

interface MessageListProps {
  messages: Conversation["messages"];
  phase: Conversation["phase"];
  error: Conversation["error"];
  kind: AgentKind;
  runs: Map<number, Run>;
  roles: Map<string, Task["role"]>;
  reviews: Proposal[];
  busy: boolean;
  blocked: boolean;
  detached: boolean;
  docked?: boolean;
  history: RefObject<HTMLDivElement | null>;
  follow: RefObject<boolean>;
  quote: (text: string) => void;
  onReview: (proposal: Proposal) => void;
  onEditPrompt: (text: string) => void;
}

export const MessageList = memo(function MessageList({
  messages,
  phase,
  error,
  kind,
  runs,
  roles,
  reviews,
  busy,
  blocked,
  detached,
  docked,
  history,
  follow,
  quote,
  onReview,
  onEditPrompt,
}: MessageListProps) {
  const t = useTranslations("app");
  const [away, setAway] = useState(false);

  useEffect(() => {
    const box = history.current;
    if (!box || box.scrollHeight - box.scrollTop - box.clientHeight < 60) {
      setAway(false);
    }
  }, [history, messages]);

  if (messages.length === 0) {
    return (
      <section
        className={
          docked
            ? "mb-4 flex items-center gap-2.5 short:hidden"
            : "mb-6.5 flex min-h-14 flex-col items-center gap-1.25 text-center short:mb-4.5"
        }
      >
        <KipivoIcon className={docked ? "size-10" : "min-h-0 short:size-17"} />
        <h1
          className={`leading-tight font-[570] tracking-[-0.032em] ${docked ? "text-[21px]" : "text-[clamp(24px,4vw,33px)]"}`}
        >
          {t("heading")}
        </h1>
      </section>
    );
  }

  return (
    <div className="relative flex min-h-0 w-full flex-1 flex-col">
      <div
        ref={history}
        className="min-h-0 w-full flex-1 overflow-y-auto"
        onScroll={(event) => {
          const box = event.currentTarget;
          const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
          follow.current = nearBottom;
          setAway(!nearBottom);
        }}
      >
        <div
          className={`${chatWidth} mx-auto space-y-6 py-4.5 text-[15px]`}
          role="log"
          aria-label={t("conversation")}
        >
          {messages.map((message, index) => (
            <article
              id={"message-" + index}
              tabIndex={-1}
              key={index}
              className="group/message outline-offset-4 focus-visible:rounded-md focus-visible:outline-1 focus-visible:outline-accent"
            >
              {message.role === "user" ? (
                <>
                  <div className="flex items-center justify-end gap-1.5">
                    {isDesktop && (
                      <button
                        className="tool shrink-0 px-1.5 opacity-0 group-hover/message:opacity-100 focus-visible:opacity-100"
                        aria-label={t("timeline.quoteUser")}
                        title={t("timeline.quoteUser")}
                        onClick={() => quote(message.text)}
                      >
                        <Quote />
                      </button>
                    )}
                    <p className="w-fit max-w-[86%] rounded-[15px] bg-ink/6 px-3.5 py-2 wrap-anywhere whitespace-pre-wrap">
                      <span className="sr-only">{t("you")} </span>
                      {message.text}
                    </p>
                  </div>
                  {isDesktop && runs.has(index) && (
                    <Timeline
                      run={runs.get(index)!}
                      role={roles.get(runs.get(index)?.task ?? "")}
                    />
                  )}
                </>
              ) : (
                <>
                  <h2 className="sr-only">{t(isDesktopWeb ? "preview" : "assistant")}</h2>
                  <Suspense fallback={<p className="whitespace-pre-wrap">{message.text}</p>}>
                    <Response text={message.text} quote={isDesktop ? quote : undefined} />
                    {reviews
                      .filter((p) => p.at === index)
                      .map((p) => (
                        <button
                          key={p.key}
                          className="tool mt-1 text-accent"
                          disabled={!!p.decision || busy || blocked || detached}
                          onClick={() => onReview(p)}
                        >
                          <FileDiff />
                          {t(p.decision ? `changes.${p.decision}` : "changes.pending")}
                          <bdi className="truncate">{p.patch.split("\n")[0]?.slice(6)}</bdi>
                        </button>
                      ))}
                  </Suspense>
                </>
              )}
            </article>
          ))}
          {phase !== "idle" && (
            <p className="text-[13px] text-secondary motion-safe:animate-breathe" role="status">
              {t(
                (kind === "acp" || kind === "kipivo") && phase === "working"
                  ? "activity.usingTool"
                  : `activity.${phase}`,
              )}
            </p>
          )}
          {error && (
            <p role="alert" className="text-sm text-accent">
              {t(desktopErrorKey(error))}
              <button
                className="tool mt-1 -ml-2.5 underline"
                onClick={() =>
                  onEditPrompt(messages.findLast((m) => m.role === "user")?.text ?? "")
                }
              >
                {t("editPrompt")}
              </button>
            </p>
          )}
        </div>
      </div>
      {away && (
        <button
          type="button"
          className="absolute bottom-3 left-1/2 z-10 grid size-8 -translate-x-1/2 place-items-center rounded-full border border-line bg-surface/95 text-secondary shadow-md backdrop-blur-xs transition-colors hover:bg-hover hover:text-ink"
          aria-label={t("scrollToBottom")}
          title={t("scrollToBottom")}
          onClick={() => {
            follow.current = true;
            setAway(false);
            const box = history.current;
            if (!box) return;
            const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
            box.scrollTo({ top: box.scrollHeight, behavior: reduce ? "auto" : "smooth" });
          }}
        >
          <ArrowDown size={15} />
        </button>
      )}
    </div>
  );
});
