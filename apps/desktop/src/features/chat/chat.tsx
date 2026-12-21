import { desktopErrorKey, usePreferences, useTranslations } from "@kipivo/i18n/desktop";
import { KipivoIcon, Preferences } from "@kipivo/ui";
import {
  ArrowUp,
  Check,
  CodeXml,
  Copy,
  FileSearch,
  FolderOpen,
  GitCompare,
  ListTree,
  LockKeyhole,
  PenSquare,
  Plug,
  Square,
  X,
} from "lucide-react";
import { lazy, Suspense, type ReactNode } from "react";
import { isDesktop, isDesktopWeb } from "../../lib/runtime.ts";
import { useChat } from "./use-chat.ts";

const CodexAccessMenu = lazy(() => import("./codex-access-menu.tsx"));
const Response = lazy(() => import("./response.tsx"));

const chatWidth = "w-[calc(100%-3rem)] max-w-2xl max-sm:w-[calc(100%-2rem)]";
const sendButton =
  "grid size-8.75 shrink-0 place-items-center rounded-full bg-ink text-canvas transition-colors duration-120 enabled:hover:bg-accent disabled:bg-ink/10 disabled:text-secondary";
const noticeStyle = "mt-2.5 min-h-4.5 flex-none text-center text-xs/4.5 text-secondary";

const agents = {
  codex: {
    name: "Codex",
    composer: "composer",
    question: "question",
    icon: LockKeyhole,
    mode: "readOnly",
    hint: "disclaimer",
  },
  pi: {
    name: "Pi",
    composer: "piComposer",
    question: "piQuestion",
    icon: FileSearch,
    mode: "piTools",
    hint: "piDisclaimer",
  },
  acp: {
    name: "ACP",
    composer: "acpComposer",
    question: "acpQuestion",
    icon: Plug,
    mode: "external",
    hint: "acpDisclaimer",
  },
} as const;

const ideas = [
  { icon: CodeXml, label: "explain", draft: "explainDraft" },
  { icon: GitCompare, label: "review", draft: "reviewDraft" },
  { icon: ListTree, label: "plan", draft: "planDraft" },
] as const;

type ChatProps = {
  account: ReactNode;
  terminal: { visible: boolean; maximized: boolean; toggle: ReactNode; panel: ReactNode } | null;
};

export function Chat({ account, terminal }: ChatProps) {
  const t = useTranslations("app");
  const preferences = usePreferences();
  const {
    canChat,
    choices,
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
    transcript: { messages, phase, error },
    history,
    follow,
    composer: { input, draft, copied, write, send, stop },
  } = useChat();
  const current = agents[kind];
  const busy = phase !== "idle";
  const empty = messages.length === 0;
  const docked = terminal?.visible;
  const maximized = docked && terminal.maximized;
  const inputHeight = docked
    ? "max-h-[14dvh]"
    : empty
      ? "max-h-[min(28vh,240px)] short:max-h-[22vh]"
      : "max-h-[min(28vh,240px)]";
  const sendLabel = t(canChat ? "send" : "copyPrompt");
  const hints = {
    readOnly: current.hint,
    workspaceWrite: "permissions.workspaceHint",
    fullAccess: "permissions.fullHint",
  } as const;
  const hint = !canChat ? "previewHint" : isDesktopWeb ? "demoHint" : hints[access];
  const modeLabel = (
    <span className="ml-auto flex items-center gap-1.25 text-xs/5 font-medium whitespace-nowrap text-secondary">
      <current.icon size={14} strokeWidth={1.7} /> {t(current.mode)}
    </span>
  );

  return (
    <div className="flex h-dvh flex-col text-sm leading-[1.55]">
      <header className="flex flex-wrap items-center justify-between pt-4.5 pr-6 pb-2.5 pl-4 max-sm:px-2 narrow:px-1 short:pt-2.5 short:pb-0 max-sm:[&_.tool]:px-1.5 narrow:[&_button.tool]:px-1.25">
        <div className="flex items-center gap-1">
          <button
            className="tool"
            title={t("startChat")}
            disabled={busy || blocked || (empty && !draft && !error && access === "readOnly")}
            onClick={() => void reset("new")}
          >
            <PenSquare /> <span className="max-[540px]:sr-only">{t("newChat")}</span>
          </button>
          {choices.length > 1 && (
            <select
              className="tool bg-surface text-ink enabled:hover:bg-hover"
              value={kind}
              aria-label={t("agent")}
              title={t("switchAgent")}
              disabled={busy || blocked}
              onChange={(event) => {
                const next = choices.find((value) => value === event.currentTarget.value);
                if (next) void reset("switch", next);
              }}
            >
              {choices.map((value) => (
                <option key={value} value={value}>
                  {agents[value].name}
                </option>
              ))}
            </select>
          )}
        </div>
        <div className="flex items-center gap-2 max-sm:gap-1 sm:min-w-0 sm:flex-1 sm:justify-end">
          {terminal?.toggle}
          <Preferences {...preferences} />
          {account}
        </div>
      </header>
      <main
        hidden={maximized}
        className={`flex min-h-0 flex-1 flex-col items-center ${empty ? "justify-center-safe overflow-y-auto [@media(height<=440px)]:justify-start" : ""}`}
      >
        {empty ? (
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
        ) : (
          <div
            ref={history}
            className="min-h-0 w-full flex-1 overflow-y-auto"
            onScroll={(event) => {
              const box = event.currentTarget;
              follow.current = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
            }}
          >
            <div
              className={`${chatWidth} mx-auto space-y-5 py-4.5 text-[15px]`}
              role="log"
              aria-label={t("conversation")}
            >
              {messages.map((message, index) => (
                <article key={index}>
                  {message.role === "user" ? (
                    <p className="ml-auto w-fit max-w-[86%] rounded-[17px] bg-ink/6 px-4 py-2.5 wrap-anywhere whitespace-pre-wrap">
                      <span className="sr-only">{t("you")} </span>
                      {message.text}
                    </p>
                  ) : (
                    <>
                      <h2 className="mb-1.75 -ml-1.25 flex items-center gap-1 font-semibold">
                        <KipivoIcon size={29} />
                        {isDesktopWeb
                          ? t("preview")
                          : kind === "acp"
                            ? t("acpAgent")
                            : current.name}
                      </h2>
                      <Suspense fallback={<p className="whitespace-pre-wrap">{message.text}</p>}>
                        <Response text={message.text} />
                      </Suspense>
                    </>
                  )}
                </article>
              ))}
              {busy && (
                <p className="text-[13px] text-secondary motion-safe:animate-breathe" role="status">
                  {t(
                    kind === "acp" && phase === "working"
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
                    onClick={() => write(messages.findLast((m) => m.role === "user")?.text ?? "")}
                  >
                    {t("editPrompt")}
                  </button>
                </p>
              )}
            </div>
          </div>
        )}
        <form
          className={`${chatWidth} flex-none rounded-[21px] border border-ink/15 bg-surface px-3.25 pt-4 pb-3 shadow-composer transition-colors focus-within:border-ink/40`}
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          <textarea
            ref={input}
            className={`block min-h-14.5 w-full resize-none field-sizing-content px-1.5 text-base outline-none placeholder:text-secondary ${inputHeight}`}
            rows={2}
            maxLength={16000}
            aria-label={t(current.composer)}
            placeholder={t(empty ? current.question : "followUp")}
            value={draft}
            onChange={(event) => write(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void send();
              }
              if (event.key === "Escape") void stop();
            }}
          />
          <div className="mt-2.5 flex items-center gap-3.5 max-sm:gap-2">
            {canChat ? (
              <div className="flex min-w-0 items-center">
                <button
                  type="button"
                  className="tool min-w-0"
                  disabled={busy || blocked}
                  title={t(folder ? "changeFolder" : "chooseFolder")}
                  onClick={() => void reset("choose")}
                >
                  <FolderOpen />
                  <span className="truncate">{folder ?? t("folder")}</span>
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
            {isDesktop && kind === "codex" ? (
              <Suspense fallback={modeLabel}>
                <CodexAccessMenu
                  access={access}
                  disabled={busy || blocked}
                  hasFolder={folder !== null}
                  onChange={changeAccess}
                  onChooseFolder={() => void reset("choose")}
                />
              </Suspense>
            ) : (
              modeLabel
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
                disabled={!draft.trim() || blocked}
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
      </main>
      <footer
        hidden={maximized}
        className="px-5 pt-3.25 pb-4 text-center text-xs/4.5 text-secondary short:py-2"
      >
        {t(hint)}
      </footer>
      {terminal?.panel}
    </div>
  );
}
