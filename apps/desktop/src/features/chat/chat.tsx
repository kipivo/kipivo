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
  LockKeyhole,
  PenSquare,
  Square,
  X,
} from "lucide-react";
import type { ReactNode } from "react";
import { isDesktopWeb } from "../../lib/runtime.ts";
import { Response } from "./response.tsx";
import { useChat } from "./use-chat.ts";

const ideas = [
  { icon: CodeXml, label: "explain", draft: "explainDraft" },
  { icon: GitCompare, label: "review", draft: "reviewDraft" },
  { icon: ListTree, label: "plan", draft: "planDraft" },
] as const;

export function Chat({ account }: { account: ReactNode }) {
  const t = useTranslations("app");
  const preferences = usePreferences();
  const {
    canChat,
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
  const busy = phase !== "idle";
  const empty = messages.length === 0;
  const sendLabel = t(canChat ? "send" : "copyPrompt");

  return (
    <div className={empty ? "workspace welcome" : "workspace talking"}>
      <header>
        <button
          className="tool"
          title={t("startChat")}
          disabled={busy || blocked || (empty && !draft && !error)}
          onClick={() => void reset("new")}
        >
          <PenSquare /> <span className="max-[440px]:sr-only">{t("newChat")}</span>
        </button>
        <div className="flex items-center gap-2">
          <Preferences {...preferences} />
          {account}
        </div>
      </header>
      <main>
        {empty ? (
          <section className="intro">
            <KipivoIcon size={96} />
            <h1>{t("heading")}</h1>
          </section>
        ) : (
          <div
            ref={history}
            className="history"
            onScroll={(event) => {
              const box = event.currentTarget;
              follow.current = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
            }}
          >
            <div className="stream" role="log" aria-label={t("conversation")}>
              {messages.map((message, index) => (
                <article key={index} className={message.role}>
                  {message.role === "user" ? (
                    <p>
                      <span className="sr-only">{t("you")} </span>
                      {message.text}
                    </p>
                  ) : (
                    <>
                      <h2>
                        <KipivoIcon size={29} />
                        {isDesktopWeb ? t("preview") : "Codex"}
                      </h2>
                      <Response text={message.text} />
                    </>
                  )}
                </article>
              ))}
              {busy && (
                <p className="activity" role="status">
                  {t(`activity.${phase}`)}
                </p>
              )}
              {error && (
                <p role="alert" className="problem">
                  {t(desktopErrorKey(error))}
                  <button
                    className="tool"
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
          className="composer"
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          <textarea
            ref={input}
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
          <div className="actions">
            {canChat ? (
              <div className="folder">
                <button
                  type="button"
                  className="tool"
                  disabled={busy || blocked}
                  title={t(folder ? "changeFolder" : "chooseFolder")}
                  onClick={() => void reset("choose")}
                >
                  <FolderOpen />
                  <span>{folder ?? t("folder")}</span>
                </button>
                {folder && (
                  <button
                    className="tool"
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
              <span className="preview">{t("preview")}</span>
            )}
            <span className="mode">
              <LockKeyhole /> {t("readOnly")}
            </span>
            {busy ? (
              <button
                key="stop"
                className="send"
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
                className="send"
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
          <nav aria-label={t("ideas.label")}>
            {ideas.map(({ label, draft: idea, icon: Icon }) => (
              <button className="tool" key={label} onClick={() => write(t(`ideas.${idea}`))}>
                <Icon />
                {t(`ideas.${label}`)}
              </button>
            ))}
          </nav>
        )}
        {startup === "ready" || startup === "opening" ? (
          <p role="status" className="notice">
            {startup === "opening" ? t("opening") : notice && t(notice)}
          </p>
        ) : (
          <div className="notice">
            <p role="alert">
              {t(startup === "CHAT_BUSY" ? "previousReply" : desktopErrorKey(startup))}
            </p>
            <button
              type="button"
              className="tool mx-auto underline underline-offset-4"
              onClick={retry}
            >
              {t(stopPrevious ? "stopAndRetry" : "retry")}
            </button>
          </div>
        )}
      </main>
      <footer>{t(isDesktopWeb ? "demoHint" : canChat ? "disclaimer" : "previewHint")}</footer>
    </div>
  );
}
