import { conversation, emptyChat } from "@kipivo/client/agent";
import { desktopErrorCode, desktopErrorKey, useLocale } from "@kipivo/i18n/desktop";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import {
  agent,
  defaultModel,
  discoverModels,
  selectModel,
  sourceKey,
  type CodexAccess,
  type ModelSelection,
  type Turn,
} from "../../lib/agent.ts";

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
  const { locale } = useLocale();
  const { startup, stopPrevious, retry } = useChatStartup();
  const [transcript, dispatch] = useReducer(conversation, emptyChat);
  const [models, setModels] = useState(() => agent?.choices.map(defaultModel) ?? []);
  const [chosen, setChosen] = useState<ModelSelection | null>(null);
  const selection = chosen ?? selectModel(models[0] ?? defaultModel("codex"));
  const kind = selection.model.kind;
  const discovered = useRef(false);
  useEffect(() => {
    if (!agent || startup !== "ready" || discovered.current) return;
    discovered.current = true;
    for (const source of agent.choices) {
      void discoverModels(source).then((list) => {
        setModels((current) => current.flatMap((m) => (m.kind === source ? list : [m])));
      });
    }
  }, [startup]);
  const [access, setAccess] = useState<CodexAccess>("readOnly");
  const [folder, setFolder] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const draftRevision = useRef(0);
  const [changing, setChanging] = useState(false);
  const [copied, setCopied] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const history = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const active = useRef<Turn | null>(null);
  const stopping = useRef<Turn | null>(null);
  const changePending = useRef(false);
  const { messages, phase } = transcript;
  const busy = phase !== "idle";
  const blocked = startup !== "ready" || changing;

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

  async function change(
    update: () => Promise<void>,
    fallback: "CHAT_UNAVAILABLE" | "FOLDER_OPEN_FAILED" | "ACCESS_REQUIRED",
  ) {
    if (busy || blocked || active.current || changePending.current) return;
    changePending.current = true;
    setChanging(true);
    try {
      await update();
    } catch (reason) {
      if (reason === "ACCESS_REQUIRED" || fallback === "ACCESS_REQUIRED") setAccess("readOnly");
      setNotice(desktopErrorKey(reason, fallback));
    } finally {
      changePending.current = false;
      setChanging(false);
    }
  }

  function changeAccess(next: CodexAccess) {
    return change(async () => {
      if (!agent || kind !== "codex" || next === access) return;
      if (await agent.requestAccess(next, locale)) {
        setAccess(next);
        setNotice(null);
        input.current?.focus();
      }
    }, "ACCESS_REQUIRED");
  }

  function changeModel(next: ModelSelection, shareHistory = false) {
    if (busy || blocked || active.current || changePending.current) return;
    if (sourceKey(next.model) === sourceKey(selection.model)) {
      setChosen(next);
      return;
    }
    void change(async () => {
      if (!agent) return;
      await agent.switchSource(next.model, shareHistory);
      setChosen(next);
      setAccess("readOnly");
      setNotice(null);
      input.current?.focus();
    }, "CHAT_UNAVAILABLE");
  }

  function reset(mode: "new" | "choose" | "clear") {
    return change(
      async () => {
        const revision = draftRevision.current;
        const next = !agent
          ? null
          : mode === "choose"
            ? await agent.chooseFolder()
            : await agent.newChat(mode === "clear", kind);
        if (mode === "choose" && next === null) return;
        dispatch({ type: "reset" });
        setAccess("readOnly");
        setFolder(next);
        // The editor remains usable while the host resets the previous conversation.
        if (mode === "new" && draftRevision.current === revision) write("");
        else {
          setNotice(null);
          input.current?.focus();
        }
      },
      mode === "choose" ? "FOLDER_OPEN_FAILED" : "CHAT_UNAVAILABLE",
    );
  }

  async function send() {
    const prompt = draft.trim();
    if (busy || blocked || active.current || changePending.current || !prompt) return;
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
    // Keep the draft on local validation failures. A provider can deliver
    // its first event synchronously, before sendMessage returns a turn.
    let started = false;
    function start() {
      if (started) return;
      started = true;
      follow.current = true;
      dispatch({ type: "send", prompt });
      write("");
    }
    try {
      // A slow catalog probe must not change models midway through a conversation.
      setChosen(selection);
      const turn = agent.sendMessage(
        prompt,
        (event) => {
          start();
          dispatch(event);
        },
        { access, selection },
      );
      start();
      active.current = turn;
      await turn.finished;
      dispatch({ type: "done" });
    } catch (reason) {
      if (reason === "ACCESS_REQUIRED") setAccess("readOnly");
      if (started) dispatch({ type: "failed", reason: desktopErrorCode(reason) });
      else setNotice(desktopErrorKey(reason));
    } finally {
      active.current = null;
      stopping.current = null;
      if (started) setNotice(null);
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
    models,
    selection,
    changeModel,
    needsHistoryConsent: agent?.needsHistoryConsent ?? (() => false),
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
    transcript,
    history,
    follow,
    composer: { input, draft, copied, write, send, stop },
  };
}
