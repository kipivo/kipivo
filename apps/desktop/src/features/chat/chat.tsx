import { desktopErrorKey, usePreferences, useTranslations } from "@kipivo/i18n/desktop";
import { KipivoIcon, Preferences } from "@kipivo/ui";
import {
  ArrowUp,
  Check,
  CodeXml,
  Copy,
  FolderOpen,
  GitCompare,
  ListTree,
  PenSquare,
  Settings2,
  Square,
  X,
} from "lucide-react";
import { lazy, Suspense, useState, type ReactNode } from "react";
import { isDesktop, isDesktopWeb } from "../../lib/runtime.ts";
import { useChat } from "./use-chat.ts";

const ContextPanel = lazy(() => import("./context-panel.tsx"));
const ProviderSettings = lazy(() => import("./provider-settings.tsx"));
const ModelPicker = lazy(() => import("./model-picker.tsx"));
const Response = lazy(() => import("./response.tsx"));

const chatWidth = "w-[calc(100%-3rem)] max-w-2xl max-sm:w-[calc(100%-2rem)]";
const sendButton =
  "grid size-8.75 shrink-0 place-items-center rounded-full bg-ink text-canvas transition-colors duration-120 enabled:hover:bg-accent disabled:bg-ink/10 disabled:text-secondary";
const noticeStyle = "mt-2.5 min-h-4.5 flex-none text-center text-xs/4.5 text-secondary";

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
  const [settingsOpen, setSettingsOpen] = useState(false);
  const {
    canChat,
    applyProfiles,
    compact,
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
    transcript: { messages, phase, error, usage },
    history,
    follow,
    composer: { input, draft, copied, write, send, stop },
  } = useChat();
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
    readOnly: "disclaimer",
    workspaceWrite: "permissions.workspaceHint",
    fullAccess: "permissions.fullHint",
  } as const;
  const hint = !canChat
    ? "previewHint"
    : isDesktopWeb
      ? "demoHint"
      : kind === "acp"
        ? "acpDisclaimer"
        : kind === "kipivo" && access !== "readOnly"
          ? "permissions.builtinHint"
          : hints[access];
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
        </div>
        <div className="ml-auto flex items-center gap-2 max-sm:gap-1">
          {kind === "kipivo" && usage && (
            <Suspense fallback={null}>
              <ContextPanel
                model={selection.model}
                usage={usage}
                disabled={blocked || busy}
                compact={compact}
              />
            </Suspense>
          )}
          {isDesktop && (
            <button
              type="button"
              className="tool"
              aria-haspopup="dialog"
              title={t("providers.title")}
              aria-label={t("providers.title")}
              disabled={busy || blocked}
              onClick={() => setSettingsOpen(true)}
            >
              <Settings2 />
            </button>
          )}
        </div>
        <div className="flex items-center gap-2 max-sm:gap-1 sm:min-w-0 sm:pl-2 max-sm:pl-1 narrow:pl-0">
          {terminal?.toggle}
          <Preferences {...preferences} />
          {account}
        </div>
      </header>
      {settingsOpen && (
        <Suspense fallback={null}>
          <ProviderSettings
            selected={selection.model.connectionId}
            apply={applyProfiles}
            close={() => setSettingsOpen(false)}
          />
        </Suspense>
      )}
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
              className={`${chatWidth} mx-auto space-y-6 py-4.5 text-[15px]`}
              role="log"
              aria-label={t("conversation")}
            >
              {messages.map((message, index) => (
                <article key={index}>
                  {message.role === "user" ? (
                    <p className="ml-auto w-fit max-w-[86%] rounded-[15px] bg-ink/6 px-3.5 py-2 wrap-anywhere whitespace-pre-wrap">
                      <span className="sr-only">{t("you")} </span>
                      {message.text}
                    </p>
                  ) : (
                    <>
                      <h2 className="sr-only">{t(isDesktopWeb ? "preview" : "assistant")}</h2>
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
          className={`${chatWidth} flex-none rounded-[17px] border border-line bg-surface px-2.5 pt-3.5 pb-2.5 shadow-composer transition-colors focus-within:border-ink/25`}
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          <textarea
            ref={input}
            className={`block min-h-12 w-full resize-none field-sizing-content px-1.5 text-[15px] outline-none placeholder:text-secondary ${inputHeight}`}
            rows={2}
            maxLength={16000}
            aria-label={t("composer")}
            placeholder={t(empty ? "question" : "followUp")}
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
          <div className="mt-2 flex items-center gap-2 max-sm:gap-1">
            {canChat ? (
              <div className="flex min-w-0 items-center">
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
                <Suspense
                  fallback={
                    <span className="text-[13px] text-secondary">{t("models.choose")}</span>
                  }
                >
                  <ModelPicker
                    {...catalog}
                    selection={selection}
                    onChange={changeModel}
                    onManageProviders={() => setSettingsOpen(true)}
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
                </Suspense>
              )}
            </div>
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
