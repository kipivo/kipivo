import { conversation, emptyChat } from "@kipivo/client/agent";
import {
  desktopErrorCode,
  desktopErrorKey,
  usePreferences,
  useTranslations,
} from "@kipivo/i18n/desktop";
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
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { chooseFolder, isDesktop, newChat, sendMessage, stopReply } from "../../lib/agent.ts";
import { DesktopAccount } from "../account/desktop-account.tsx";
import { Response } from "./response.tsx";

const ideas = [
  { icon: CodeXml, label: "explain", draft: "explainDraft" },
  { icon: GitCompare, label: "review", draft: "reviewDraft" },
  { icon: ListTree, label: "plan", draft: "planDraft" },
] as const;

type Notice = ReturnType<typeof desktopErrorKey> | "promptCopied" | "copyPromptManually";

type Startup = "opening" | "ready" | "CHAT_BUSY" | "CHAT_UNAVAILABLE" | "STOP_FAILED";

function useChatStartup() {
  const [startup, setStartup] = useState<Startup>(isDesktop ? "opening" : "ready");
  const opening = useRef(false);
  const open = useCallback(async (stopPrevious: boolean) => {
    // Strict Mode can replay the effect before the first IPC call resolves.
    if (opening.current) return;
    opening.current = true;
    setStartup("opening");
    try {
      if (stopPrevious) {
        try {
          await stopReply(null);
        } catch {
          setStartup("STOP_FAILED");
          return;
        }
      }
      // A reload loses all visible context. Clear both the native thread and its folder.
      const folder = await newChat(true);
      setStartup(folder === null ? "ready" : "CHAT_UNAVAILABLE");
    } catch (reason) {
      setStartup(reason === "CHAT_BUSY" ? "CHAT_BUSY" : "CHAT_UNAVAILABLE");
    } finally {
      opening.current = false;
    }
  }, []);
  useEffect(() => {
    if (isDesktop) void open(false);
  }, [open]);
  const stopPrevious = startup === "CHAT_BUSY" || startup === "STOP_FAILED";
  return { startup, stopPrevious, retry: () => void open(stopPrevious) };
}

export function Chat() {
  const t = useTranslations("app");
  const preferences = usePreferences();
  const { startup, stopPrevious, retry } = useChatStartup();
  const [{ messages, phase, error }, dispatch] = useReducer(conversation, emptyChat);
  const [folder, setFolder] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [choosing, setChoosing] = useState(false);
  const [copied, setCopied] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const history = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const active = useRef<ReturnType<typeof sendMessage> | null>(null);
  const stopping = useRef<ReturnType<typeof sendMessage> | null>(null);
  const resetting = useRef(false);
  const busy = phase !== "idle";
  const blocked = startup !== "ready" || choosing;
  const empty = messages.length === 0;
  const sendLabel = t(isDesktop ? "send" : "copyPrompt");

  useEffect(() => {
    const element = history.current;
    if (element && follow.current) element.scrollTop = element.scrollHeight;
  }, [messages, phase]);

  function write(value: string) {
    setDraft(value);
    setCopied(false);
    setNotice(null);
    input.current?.focus();
  }

  async function reset(mode: "new" | "choose" | "clear") {
    if (busy || blocked || active.current || resetting.current) return;
    resetting.current = true;
    setChoosing(true);
    try {
      const next = mode === "choose" ? await chooseFolder() : await newChat(mode === "clear");
      if (mode === "choose" && next === null) return;
      dispatch({ type: "reset" });
      setFolder(next);
      if (mode === "new") write("");
      else {
        setNotice(null);
        input.current?.focus();
      }
    } catch (reason) {
      setNotice(
        desktopErrorKey(reason, mode === "choose" ? "FOLDER_OPEN_FAILED" : "CHAT_UNAVAILABLE"),
      );
    } finally {
      resetting.current = false;
      setChoosing(false);
    }
  }

  async function send() {
    const prompt = draft.trim();
    if (busy || blocked || active.current || resetting.current || !prompt) return;
    if (!isDesktop) {
      try {
        await navigator.clipboard.writeText(prompt);
        setCopied(true);
        setNotice("promptCopied");
      } catch {
        setNotice("copyPromptManually");
      }
      return;
    }
    follow.current = true;
    dispatch({ type: "send", prompt });
    write("");
    try {
      const turn = sendMessage(prompt, dispatch);
      active.current = turn;
      await turn.finished;
      dispatch({ type: "done" });
    } catch (reason) {
      dispatch({ type: "failed", reason: desktopErrorCode(reason) });
    } finally {
      active.current = null;
      stopping.current = null;
      setNotice(null);
    }
  }

  async function stop() {
    const turn = active.current;
    if (!turn || stopping.current === turn) return;
    stopping.current = turn;
    setNotice(null);
    dispatch({ type: "stop" });
    try {
      if (await stopReply(turn.channelId)) return;
    } catch (reason) {
      if (active.current === turn) setNotice(desktopErrorKey(reason, "STOP_FAILED"));
    }
    // A late stop response must never affect the next turn.
    if (active.current === turn) {
      stopping.current = null;
      dispatch({ type: "resume" });
    }
  }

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
          {isDesktop && <DesktopAccount />}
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
                        Codex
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
            {isDesktop ? (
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
                {isDesktop ? <ArrowUp /> : copied ? <Check size={17} /> : <Copy size={17} />}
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
      <footer>{t(isDesktop ? "disclaimer" : "previewHint")}</footer>
    </div>
  );
}
