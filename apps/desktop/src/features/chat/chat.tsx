import { conversation, emptyChat } from "@kipivo/client/agent";
import { KipivoIcon, ThemePicker } from "@kipivo/ui";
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
import { useEffect, useReducer, useRef, useState } from "react";
import { chooseFolder, isDesktop, newChat, sendMessage, stopReply } from "../../lib/agent.ts";
import { Response } from "./response.tsx";

const ideas = [
  {
    icon: CodeXml,
    label: "Explain code",
    draft: "Explain how this code works and point out the important parts:\n\n",
  },
  {
    icon: GitCompare,
    label: "Review changes",
    draft:
      "Review the current diff for bugs and missing tests. Include file names and line numbers.",
  },
  {
    icon: ListTree,
    label: "Plan a feature",
    draft: "Help me plan a small, testable implementation of ",
  },
];
const activity = { waiting: "Thinking", working: "Reading the project", stopping: "Stopping" };

export function Chat() {
  const [{ messages, phase, error }, dispatch] = useReducer(conversation, emptyChat);
  const [folder, setFolder] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [choosing, setChoosing] = useState(false);
  const [copied, setCopied] = useState(false);
  const [notice, setNotice] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const history = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const busy = phase !== "idle";
  const empty = messages.length === 0;

  useEffect(() => {
    // The native host can outlive a webview reload. Never resume an invisible conversation.
    void newChat().then(setFolder, () => setNotice("Stop the active chat or reopen Kipivo."));
  }, []);

  useEffect(() => {
    const element = history.current;
    if (element && follow.current) element.scrollTop = element.scrollHeight;
  }, [messages, phase]);

  function write(value: string) {
    setDraft(value);
    setCopied(false);
    setNotice("");
    input.current?.focus();
  }

  async function reset(mode: "new" | "choose" | "clear") {
    if (busy || choosing) return;
    setChoosing(true);
    try {
      const next = mode === "choose" ? await chooseFolder() : await newChat(mode === "clear");
      if (mode === "choose" && next === null) return;
      dispatch({ type: "reset" });
      setFolder(next);
      write(mode === "new" ? "" : draft);
    } catch {
      setNotice("Couldn’t open a new chat. Check the folder and try again.");
    } finally {
      setChoosing(false);
    }
  }

  async function send() {
    const prompt = draft.trim();
    if (busy || choosing || !prompt) return;
    if (!isDesktop) {
      try {
        await navigator.clipboard.writeText(prompt);
        setCopied(true);
        setNotice("Prompt copied. Paste it in the desktop app.");
      } catch {
        setNotice("Select the prompt to copy it manually.");
      }
      return;
    }
    follow.current = true;
    dispatch({ type: "send", prompt });
    write("");
    try {
      await sendMessage(prompt, dispatch);
      dispatch({ type: "done" });
    } catch (reason) {
      dispatch({
        type: "failed",
        reason: typeof reason === "string" ? reason : "The reply was interrupted.",
      });
    }
  }

  async function stop() {
    if (!busy || phase === "stopping") return;
    dispatch({ type: "stop" });
    try {
      await stopReply();
    } catch {
      setNotice("Couldn’t stop the reply. Try reopening Kipivo.");
    }
  }

  return (
    <div className={empty ? "workspace welcome" : "workspace talking"}>
      <header>
        <button
          className="tool"
          title="Start a new conversation"
          disabled={busy || choosing || (empty && !draft && !error)}
          onClick={() => void reset("new")}
        >
          <PenSquare /> New chat
        </button>
        <ThemePicker />
      </header>
      <main>
        {empty ? (
          <section className="intro">
            <KipivoIcon size={96} />
            <h1>Ask about your code</h1>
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
            <div className="stream" role="log" aria-label="Conversation">
              {messages.map((message, index) => (
                <article key={index} className={message.role}>
                  {message.role === "user" ? (
                    <p>
                      <span className="sr-only">You said </span>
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
                  {activity[phase]}…
                </p>
              )}
              {error && (
                <p role="alert" className="problem">
                  {error}
                  <button
                    className="tool"
                    onClick={() => write(messages.findLast((m) => m.role === "user")?.text ?? "")}
                  >
                    Edit prompt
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
            aria-label="Message Codex"
            placeholder={empty ? "Ask Codex a question or paste code…" : "Ask a follow-up…"}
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
                  disabled={busy || choosing}
                  title={folder ? "Start a chat in another folder" : "Choose a project folder"}
                  onClick={() => void reset("choose")}
                >
                  <FolderOpen />
                  <span>{folder ?? "Choose folder"}</span>
                </button>
                {folder && (
                  <button
                    className="tool"
                    type="button"
                    aria-label="Remove folder and start a new chat"
                    disabled={busy || choosing}
                    onClick={() => void reset("clear")}
                  >
                    <X />
                  </button>
                )}
              </div>
            ) : (
              <span className="preview">Browser preview</span>
            )}
            <span className="mode">
              <LockKeyhole /> Read-only
            </span>
            {busy ? (
              <button
                key="stop"
                className="send"
                type="button"
                title="Stop reply"
                aria-label="Stop reply"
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
                title={isDesktop ? "Send message" : "Copy prompt"}
                aria-label={isDesktop ? "Send message" : "Copy prompt"}
                disabled={!draft.trim() || choosing}
              >
                {isDesktop ? <ArrowUp /> : copied ? <Check size={17} /> : <Copy size={17} />}
              </button>
            )}
          </div>
        </form>
        {empty && (
          <nav aria-label="Prompt ideas">
            {ideas.map(({ label, draft: idea, icon: Icon }) => (
              <button className="tool" key={label} onClick={() => write(idea)}>
                <Icon />
                {label}
              </button>
            ))}
          </nav>
        )}
        <p role="status" className="notice">
          {notice}
        </p>
      </main>
      <footer>
        {isDesktop
          ? "Codex CLI can read local files and sends relevant context to your model provider."
          : "Draft a prompt here. Open the Kipivo desktop app to chat with Codex."}
      </footer>
    </div>
  );
}
