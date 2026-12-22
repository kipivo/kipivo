import { desktopErrorKey, useTranslations } from "@kipivo/i18n/desktop";
import {
  ArrowUp,
  Check,
  CodeXml,
  Copy,
  FolderOpen,
  GitCompare,
  ListPlus,
  ListTree,
  Square,
  StepForward,
  X,
} from "lucide-react";
import { promptLimit } from "../../lib/agent.js";
import { isDesktop } from "../../lib/runtime.js";
import { ContextButton, ContextChips, useMentions } from "./composer-context.js";
import { chatWidth } from "./message-list.js";
import { ModelControls } from "./model-controls.js";
import type { ChatController } from "./use-chat.js";

const sendButton =
  "grid size-8.75 shrink-0 place-items-center rounded-full bg-ink text-canvas transition-colors duration-120 enabled:hover:bg-accent disabled:bg-ink/10 disabled:text-secondary";
const noticeStyle = "mt-2.5 min-h-4.5 flex-none text-center text-xs/4.5 text-secondary";

const ideas = [
  { icon: CodeXml, label: "explain", draft: "explainDraft" },
  { icon: GitCompare, label: "review", draft: "reviewDraft" },
  { icon: ListTree, label: "plan", draft: "planDraft" },
] as const;

interface ChatComposerProps {
  chat: ChatController;
  empty: boolean;
  docked?: boolean;
  onManageProviders: () => void;
}

export function ChatComposer({ chat, empty, docked, onManageProviders }: ChatComposerProps) {
  const t = useTranslations("app");
  const mentions = useMentions(chat);
  const {
    canChat,
    catalog,
    selection,
    changeModel,
    kind,
    access,
    changeAccess,
    startup,
    stopPrevious,
    retry,
    blocked,
    folder,
    notice,
    reset,
    transcript: { phase },
    composer: { input, draft, copied, write, send, stop, editor },
  } = chat;
  const busy = phase !== "idle";
  const readyToSend =
    !!draft.trim() && !blocked && !chat.detached && !editor.error && !editor.reading;
  const inputHeight = docked
    ? "max-h-[14dvh]"
    : empty
      ? "max-h-[min(28vh,240px)] short:max-h-[22vh]"
      : "max-h-[min(28vh,240px)]";
  const sendLabel = t(canChat ? "send" : "copyPrompt");

  return (
    <>
      <form
        className={`${chatWidth} relative flex-none rounded-[17px] border border-line bg-surface px-2.5 pt-3.5 pb-2.5 shadow-composer transition-colors focus-within:border-ink/25`}
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        {isDesktop && (
          <>
            {mentions.menu}
            <ContextChips chat={chat} />
          </>
        )}
        <textarea
          ref={input}
          aria-controls={isDesktop ? mentions.controls : undefined}
          aria-activedescendant={isDesktop ? mentions.selected : undefined}
          onBlur={() => {
            if (isDesktop) mentions.hide();
          }}
          onPaste={(e) => {
            if (!isDesktop || !e.clipboardData.files.length) return;
            e.preventDefault();
            if (!chat.detached) void editor.attach(Array.from(e.clipboardData.files));
          }}
          className={`block min-h-12 w-full resize-none field-sizing-content px-1.5 text-[15px] outline-none placeholder:text-secondary ${inputHeight}`}
          rows={2}
          maxLength={promptLimit}
          aria-label={t("composer")}
          placeholder={t(empty ? "question" : "followUp")}
          value={draft}
          onChange={(event) => write(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (isDesktop && mentions.keydown(event)) return;
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              void send();
            }
            if (event.key === "Escape") void stop();
          }}
        />
        <div className="mt-2 flex items-center gap-2 max-sm:gap-1">
          {canChat ? (
            <div className="flex min-w-0 items-center">
              {isDesktop && <ContextButton chat={chat} mention={mentions.show} />}
              <button
                type="button"
                className="tool min-w-0 px-1.5 narrow:px-1"
                disabled={busy || blocked}
                title={t(folder ? "changeFolder" : "chooseFolder")}
                onClick={() => void reset("choose")}
              >
                <FolderOpen />
                <span className="truncate narrow:sr-only">{folder ?? t("folder")}</span>
              </button>
              {folder && (
                <button
                  className="tool shrink-0 px-1.25"
                  type="button"
                  aria-label={t("removeFolder")}
                  disabled={busy || blocked}
                  onClick={() => void reset("clear")}
                >
                  <X />
                </button>
              )}
            </div>
          ) : (
            <span className="pl-1.5 text-[13px]/5 font-medium whitespace-nowrap text-secondary">
              {t("preview")}
            </span>
          )}
          <div className="ml-auto flex min-w-0 items-center gap-0.5">
            {isDesktop && (
              <ModelControls
                {...catalog}
                selection={selection}
                onChange={changeModel}
                onManageProviders={onManageProviders}
                hasHistory={!empty}
                permissions={{
                  access,
                  builtin: kind === "kipivo",
                  disabled: busy || blocked,
                  hasFolder: folder !== null,
                  onChange: changeAccess,
                  onChooseFolder: () => void reset("choose"),
                }}
              />
            )}
          </div>
          {busy && readyToSend && isDesktop && phase !== "stopping" && (
            <div className="flex shrink-0 items-center">
              <button
                type="submit"
                className="tool px-1.5"
                aria-label={t("tasks.queue")}
                title={t("tasks.queue")}
              >
                <ListPlus />
              </button>
              <button
                type="button"
                className="tool px-1.5"
                aria-label={t("tasks.now")}
                title={t("tasks.now")}
                onClick={() => void send(true)}
              >
                <StepForward />
              </button>
            </div>
          )}
          {busy ? (
            <button
              key="stop"
              className={sendButton}
              type="button"
              title={t("stop")}
              aria-label={t("stop")}
              disabled={phase === "stopping"}
              onClick={() => void stop()}
            >
              <Square size={14} fill="currentColor" />
            </button>
          ) : (
            <button
              key="send"
              className={sendButton}
              type="submit"
              title={sendLabel}
              aria-label={sendLabel}
              disabled={!readyToSend}
            >
              {canChat ? <ArrowUp /> : copied ? <Check size={17} /> : <Copy size={17} />}
            </button>
          )}
        </div>
      </form>
      {empty && startup === "ready" && (
        <nav
          hidden={docked}
          className="mx-3 mt-4 flex flex-wrap items-center justify-center gap-x-3.25 gap-y-1.5 max-sm:gap-x-0"
          aria-label={t("ideas.label")}
        >
          {ideas.map(({ label, draft: idea, icon: Icon }) => (
            <button
              className="tool max-sm:px-1.5 max-sm:text-xs"
              key={label}
              onClick={() => write(t(`ideas.${idea}`))}
            >
              <Icon />
              {t(`ideas.${label}`)}
            </button>
          ))}
        </nav>
      )}
      {startup === "ready" || startup === "opening" ? (
        <p role="status" className={`${noticeStyle} ${docked || !empty ? "empty:hidden" : ""}`}>
          {startup === "opening" ? t("opening") : notice && t(notice)}
        </p>
      ) : (
        <div className={noticeStyle}>
          <p role="alert">
            {t(startup === "CHAT_BUSY" ? "previousReply" : desktopErrorKey(startup))}
          </p>
          <button
            type="button"
            className="tool mx-auto underline underline-offset-4 focus-visible:-outline-offset-2"
            onClick={retry}
          >
            {t(stopPrevious ? "stopAndRetry" : "retry")}
          </button>
        </div>
      )}
    </>
  );
}
