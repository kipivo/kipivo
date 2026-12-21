import { conversation, emptyChat } from "@kipivo/client/agent";
import { desktopErrorCode, desktopErrorKey, useLocale } from "@kipivo/i18n/desktop";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import {
  agent,
  builtinModel,
  providerSettings,
  defaultModel,
  discoverModels,
  selectModel,
  sourceKey,
  type ChatAccess,
  type ModelSelection,
  type ProviderInfo,
  type Turn,
} from "../../lib/agent.ts";
import { isDesktop } from "../../lib/runtime.ts";

type Notice = ReturnType<typeof desktopErrorKey> | "promptCopied" | "copyPromptManually";

type Startup = "opening" | "ready" | "CHAT_BUSY" | "CHAT_UNAVAILABLE" | "STOP_FAILED";

function useChatStartup() {
  const [startup, setStartup] = useState<Startup>(agent ? "opening" : "ready");
  const [profiles, setProfiles] = useState<ProviderInfo[]>([]);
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
      if (isDesktop && folder === null) {
        // An unavailable local runtime must not block external models.
        const saved = await providerSettings({ type: "list" }).catch(() => []);
        if (saved?.[0]) {
          await agent.switchSource(builtinModel(saved[0]));
          setProfiles(saved);
        }
      }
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
  return { startup, stopPrevious, retry: () => void open(stopPrevious), profiles, setProfiles };
}

function useModelCatalog(ready: boolean) {
  const [groups, setGroups] = useState(
    () => agent?.choices.map((kind) => [defaultModel(kind)]) ?? [],
  );
  const [refreshing, setRefreshing] = useState(false);
  const pending = useRef(false);
  const refreshModels = useCallback(async () => {
    if (!agent || pending.current) return;
    pending.current = true;
    setRefreshing(true);
    try {
      await Promise.all(
        agent.choices.map(async (kind, index) => {
          const found = await discoverModels(kind);
          setGroups((current) => current.with(index, found));
        }),
      );
    } finally {
      pending.current = false;
      setRefreshing(false);
    }
  }, []);
  useEffect(() => {
    if (ready) void refreshModels();
  }, [ready, refreshModels]);
  return { models: groups.flat(), refreshing, refreshModels };
}

export function useChat() {
  const { locale } = useLocale();
  const { startup, stopPrevious, retry, profiles, setProfiles } = useChatStartup();
  const [transcript, dispatch] = useReducer(conversation, emptyChat);
  const external = useModelCatalog(startup === "ready");
  const catalog = { ...external, models: [...profiles.map(builtinModel), ...external.models] };
  const [chosen, setChosen] = useState<ModelSelection | null>(null);
  const selection = chosen ?? selectModel(catalog.models[0] ?? defaultModel("codex"));
  const kind = selection.model.kind;
  const [access, setAccess] = useState<ChatAccess>("readOnly");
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

  function changeAccess(next: ChatAccess) {
    return change(async () => {
      if (!agent || kind === "acp" || next === access) return;
      if (kind === "kipivo") dispatch({ type: "forgetUsage" });
      if (await agent.requestAccess(next, locale)) {
        setAccess(next);
        setNotice(null);
        input.current?.focus();
      }
    }, "ACCESS_REQUIRED");
  }

  function changeModel(next: ModelSelection) {
    if (busy || blocked || active.current || changePending.current) return;
    if (sourceKey(next.model) === sourceKey(selection.model)) {
      setChosen(next);
      return;
    }
    void change(async () => {
      if (!agent) return;
      await agent.switchSource(next.model);
      dispatch({ type: "forgetUsage" });
      setChosen(next);
      setNotice(null);
      input.current?.focus();
    }, "CHAT_UNAVAILABLE");
  }

  async function applyProfiles(items: ProviderInfo[], useFirst: boolean) {
    if (!agent || busy || blocked || changePending.current || active.current) throw "CHAT_BUSY";
    const removed =
      kind === "kipivo" && !items.some((item) => item.id === selection.model.connectionId);
    if (useFirst || removed) {
      const model = items[0]
        ? builtinModel(items[0])
        : (external.models[0] ?? defaultModel("codex"));
      await agent.switchSource(model);
      dispatch({ type: "forgetUsage" });
      setChosen(selectModel(model));
    }
    setProfiles(items);
    setNotice(null);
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
        { access: kind === "acp" ? "readOnly" : access, selection },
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

  async function compact() {
    if (
      !agent ||
      !transcript.usage?.canCompact ||
      busy ||
      blocked ||
      active.current ||
      changePending.current
    )
      return;
    setNotice(null);
    try {
      const turn = agent.compact(dispatch);
      active.current = turn;
      dispatch({ type: "compacting" });
      await turn.finished;
    } catch (reason) {
      setNotice(desktopErrorKey(reason, "KIPIVO_COMPACTION_FAILED"));
    } finally {
      active.current = null;
      stopping.current = null;
      dispatch({ type: "done" });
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
    applyProfiles,
    compact,
    catalog: {
      ...catalog,
      refreshModels() {
        // A manual scan must not select a different first result under a draft.
        setChosen(selection);
        return catalog.refreshModels();
      },
    },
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
    transcript,
    history,
    follow,
    composer: { input, draft, copied, write, send, stop },
  };
}
