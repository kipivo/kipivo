import { conversation, emptyChat } from "@kipivo/client/agent";
import { desktopErrorCode, desktopErrorKey } from "@kipivo/i18n/desktop";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { agent, type AgentKind, type Turn } from "../../lib/agent.ts";

type Notice = ReturnType<typeof desktopErrorKey> | "promptCopied" | "copyPromptManually";

type Startup = "opening" | "ready" | "CHAT_BUSY" | "CHAT_UNAVAILABLE" | "STOP_FAILED";

function useChatStartup() {
  const [startup, setStartup] = useState<Startup>(agent ? "opening" : "ready");
  const opening = useRef(false);
  const open = useCallback(async (stopPrevious: boolean) => {
    // Strict Mode can replay the effect before the first IPC call resolves.
    if (!agent || opening.current) return;
    opening.current = true;
    setStartup("opening");
    try {
      if (stopPrevious) {
        try {
          await agent.stopPrevious();
        } catch {
          setStartup("STOP_FAILED");
          return;
        }
      }
      // A reload loses all visible context. Clear both the native thread and its folder.
      const folder = await agent.newChat(true, "codex");
      setStartup(folder === null ? "ready" : "CHAT_UNAVAILABLE");
    } catch (reason) {
      setStartup(reason === "CHAT_BUSY" ? "CHAT_BUSY" : "CHAT_UNAVAILABLE");
    } finally {
      opening.current = false;
    }
  }, []);
  useEffect(() => {
    void open(false);
  }, [open]);
  const stopPrevious = startup === "CHAT_BUSY" || startup === "STOP_FAILED";
  return { startup, stopPrevious, retry: () => void open(stopPrevious) };
}

export function useChat() {
  const { startup, stopPrevious, retry } = useChatStartup();
  const [transcript, dispatch] = useReducer(conversation, emptyChat);
  const [kind, setKind] = useState<AgentKind>("codex");
  const [folder, setFolder] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const draftRevision = useRef(0);
  const [choosing, setChoosing] = useState(false);
  const [copied, setCopied] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const history = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const active = useRef<Turn | null>(null);
  const stopping = useRef<Turn | null>(null);
  const resetting = useRef(false);
  const { messages, phase } = transcript;
  const busy = phase !== "idle";
  const blocked = startup !== "ready" || choosing;

  useEffect(() => {
    const element = history.current;
    if (element && follow.current) element.scrollTop = element.scrollHeight;
  }, [messages, phase]);

  function write(value: string) {
    draftRevision.current++;
    setDraft(value);
    setCopied(false);
    setNotice(null);
    input.current?.focus();
  }

  async function reset(mode: "new" | "choose" | "clear" | "switch", nextKind = kind) {
    if (busy || blocked || active.current || resetting.current) return;
    const revision = draftRevision.current;
    resetting.current = true;
    setChoosing(true);
    try {
      const next = !agent
        ? null
        : mode === "choose"
          ? await agent.chooseFolder()
          : await agent.newChat(mode === "clear", nextKind);
      if (mode === "choose" && next === null) return;
      dispatch({ type: "reset" });
      setKind(nextKind);
      setFolder(next);
      // The editor remains usable while the host resets the previous conversation.
      if (mode === "new" && draftRevision.current === revision) write("");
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
    if (!agent) {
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
      const turn = agent.sendMessage(prompt, dispatch);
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
    if (!agent || !turn || stopping.current === turn) return;
    stopping.current = turn;
    setNotice(null);
    dispatch({ type: "stop" });
    try {
      if (await turn.stop()) return;
    } catch (reason) {
      if (active.current === turn) setNotice(desktopErrorKey(reason, "STOP_FAILED"));
    }
    // A late stop response must never affect the next turn.
    if (active.current === turn) {
      stopping.current = null;
      dispatch({ type: "resume" });
    }
  }

  return {
    canChat: !!agent,
    choices: agent?.choices ?? [],
    kind,
    startup,
    stopPrevious,
    retry,
    blocked,
    folder,
    notice,
    reset,
    transcript,
    history,
    follow,
    composer: { input, draft, copied, write, send, stop },
  };
}
