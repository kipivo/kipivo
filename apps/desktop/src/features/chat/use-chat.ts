import type { conversation } from "@kipivo/client/agent";
import { desktopErrorCode, desktopErrorKey, useLocale } from "@kipivo/i18n/desktop";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  createAgent,
  fail,
  type Agent,
  builtinModel,
  providerSettings,
  defaultModel,
  discoverModels,
  modelKey,
  saveModel,
  workspace,
  selectModel,
  sourceKey,
  type ChatAccess,
  type ModelSelection,
  type ProviderInfo,
} from "../../lib/agent.js";
import { isDesktop } from "../../lib/runtime.js";
import { blankThread, completedExchanges, type Task, type Thread } from "./library.js";
import { proposals, outstanding } from "./proposals.js";
import { newTask, buildContext } from "./tasks.js";
import { createTurnGate } from "./turn-gate.js";
import { useBackground } from "./use-background.js";
import { useDraft, type Draft } from "./use-draft.js";
import { useModelPreference } from "./use-model-preference.js";
import { useTaskScheduler, type Ticket } from "./use-task-scheduler.js";
import { useWorkbench } from "./use-workbench.js";

type Notice =
  | "studio.wrongFolder"
  | "tasks.paused"
  | "tasks.scopeChanged"
  | "tasks.reviewOnly"
  | ReturnType<typeof desktopErrorKey>
  | "promptCopied"
  | "copyPromptManually";

type Startup = "opening" | "ready" | "CHAT_BUSY" | "CHAT_UNAVAILABLE" | "STOP_FAILED";

function useChatStartup(agent: Agent | null, entry: string | null) {
  const [startup, setStartup] = useState<Startup>(agent ? "opening" : "ready");
  const [profiles, setProfiles] = useState<ProviderInfo[]>([]);
  const opening = useRef(false);
  const open = useCallback(
    async (stopPrevious: boolean) => {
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
        // Account switches also retire old native connections and folder grants.
        const folder =
          isDesktop && entry ? await workspace.enter(entry) : await agent.newChat(true, "codex");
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
    },
    [agent, entry],
  );
  useEffect(() => {
    void open(false);
  }, [open]);
  const stopPrevious = startup === "CHAT_BUSY" || startup === "STOP_FAILED";
  return { startup, stopPrevious, retry: () => void open(stopPrevious), profiles, setProfiles };
}

function useModelCatalog(agent: Agent | null, ready: boolean) {
  const [chosen, setChosen] = useState<ModelSelection | null>(null);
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
          if (kind === "pi") {
            setChosen((current) => {
              if (current?.model.kind !== "pi") return current;
              const key = modelKey(current.model);
              const model = found.find((item) => modelKey(item) === key);
              if (!model) return current;
              const effort = current.effort;
              return {
                ...current,
                model,
                effort: effort && model.levels.includes(effort) ? effort : null,
              };
            });
          }
        }),
      );
    } finally {
      pending.current = false;
      setRefreshing(false);
    }
  }, [agent]);
  useEffect(() => {
    if (ready) void refreshModels();
  }, [ready, refreshModels]);
  return { chosen, setChosen, models: groups.flat(), refreshing, refreshModels };
}

export function useChat(owner: string | null, switched: boolean) {
  const { locale } = useLocale();
  const mounted = useRef(false);
  const [agent] = useState(() => createAgent(() => mounted.current));
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const { startup, stopPrevious, retry, profiles, setProfiles } = useChatStartup(
    agent,
    switched ? (owner ?? "temporary") : null,
  );
  const { chosen, setChosen, ...external } = useModelCatalog(agent, startup === "ready");
  const background = useBackground(owner, startup === "ready");
  const catalog = { ...external, models: [...profiles.map(builtinModel), ...external.models] };
  const work = useWorkbench(owner);
  const { current, transcript, paused } = work.desk;
  const dispatch = (action: Parameters<typeof conversation>[1]) =>
    work.dispatch({ type: "event", action });
  const reviews = useMemo(() => proposals(current), [current]);
  const otherAttention = useMemo(
    () =>
      work.desk.others
        .filter((thread) => !thread.hidden)
        .map((thread) => ({ thread, count: outstanding(thread) }))
        .filter((item) => item.count > 0)
        .sort((a, b) => b.thread.updated - a.thread.updated),
    [work.desk.others],
  );
  const drafts = useRef(new Map<string, Draft>());
  const selection = chosen ?? selectModel(catalog.models[0] ?? defaultModel("codex"));
  const kind = selection.model.kind;
  const [access, setAccess] = useState<ChatAccess>("readOnly");
  const [folder, setFolder] = useState<string | null>(null);
  const editor = useDraft(!!selection.model.supportsImages);
  const { text: draft } = editor.draft;
  const { input, revision: draftRevision } = editor;
  const detached = !!current.project && !folder;
  const [changing, setChanging] = useState(false);
  const [gate] = useState(() => createTurnGate(setChanging));
  const [copied, setCopied] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const history = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const { messages, phase } = transcript;
  const busy = phase !== "idle";
  const blocked = startup !== "ready" || changing || work.storage.status === "opening";

  useEffect(() => {
    const element = history.current;
    if (element && follow.current) element.scrollTop = element.scrollHeight;
  }, [messages, phase]);

  const { edit: editDraft } = editor;
  const write = useCallback(
    (value: string) => {
      editDraft((d) => ({ ...d, text: value }));
      setCopied(false);
      setNotice(null);
      input.current?.focus();
    },
    [editDraft, input],
  );

  async function change(
    update: () => Promise<void>,
    fallback: "CHAT_UNAVAILABLE" | "FOLDER_OPEN_FAILED" | "ACCESS_REQUIRED",
  ) {
    if (busy || blocked || gate.isBusy()) return;
    try {
      await gate.runChange(update);
    } catch (reason) {
      if (reason === "ACCESS_REQUIRED" || fallback === "ACCESS_REQUIRED") setAccess("readOnly");
      setNotice(desktopErrorKey(reason, fallback));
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

  function changeModel(next: ModelSelection, remember = true) {
    function select() {
      setChosen(next);
      if (remember) saveModel(owner, next);
    }
    if (busy || blocked || gate.isBusy()) return;
    if (sourceKey(next.model) === sourceKey(selection.model)) {
      select();
      return;
    }
    void change(async () => {
      if (!agent) return;
      await agent.switchSource(next.model);
      dispatch({ type: "forgetUsage" });
      select();
      setNotice(null);
      input.current?.focus();
    }, "CHAT_UNAVAILABLE");
  }

  useModelPreference({
    owner,
    chosen,
    blocked,
    busy,
    access,
    models: catalog.models,
    draftRevision,
    isGateBusy: () => gate.isBusy(),
    apply: (next) => changeModel(next, false),
  });

  async function applyProfiles(items: ProviderInfo[], useFirst: boolean) {
    if (!agent || busy || blocked || gate.isBusy()) fail("CHAT_BUSY");
    const removed =
      kind === "kipivo" && !items.some((item) => item.id === selection.model.connectionId);
    if (useFirst || removed) {
      const model = items[0]
        ? builtinModel(items[0])
        : (external.models[0] ?? defaultModel("codex"));
      await agent.switchSource(model);
      dispatch({ type: "forgetUsage" });
      const next = selectModel(model);
      setChosen(next);
      saveModel(owner, next);
    }
    setProfiles(items);
    setNotice(null);
  }

  function reset(mode: "new" | "choose" | "clear", discard = false) {
    return change(
      async () => {
        const revision = draftRevision.current;
        const next = !agent
          ? null
          : mode === "choose"
            ? await agent.chooseFolder()
            : await agent.newChat(mode === "clear" || detached, kind);
        if (mode === "choose" && next === null) return;
        let key = next ? current.project : null;
        if (next && mode === "choose") {
          key = isDesktop
            ? ((await workspace.selected().catch(() => null)) ?? crypto.randomUUID())
            : next;
        }
        const reconnect = detached && key === current.project;
        const thread = reconnect ? current : blankThread(key);
        setAccess("readOnly");
        setFolder(next);
        if (mounted.current && reconnect && agent)
          await agent.newChat(false, kind, completedExchanges(thread));
        work.dispatch({
          type: "open",
          thread,
          project: key && next ? { key, label: next } : undefined,
          discard,
        });
        if (!reconnect) {
          releaseTickets();
          if (!discard && current.messages.length) drafts.current.set(current.id, editor.draft);
          if (discard) drafts.current.delete(current.id);
          if (draftRevision.current === revision && mode === "new") editor.replace();
          else if (current.project || current.messages.length || mode === "clear")
            editor.replace({ text: input.current?.value ?? draft, parts: [], review: false });
        }
        setNotice(detached && mode === "choose" && !reconnect ? "studio.wrongFolder" : null);
        setCopied(false);
        follow.current = true;
        input.current?.focus();
      },
      mode === "choose" ? "FOLDER_OPEN_FAILED" : "CHAT_UNAVAILABLE",
    );
  }

  function openThread(thread: Thread) {
    if (thread.id === current.id) return;
    return change(async () => {
      if (!agent) return;
      const revision = draftRevision.current;
      const keep = !!folder && thread.project === current.project;
      let next = await agent.newChat(!keep, kind, completedExchanges(thread));
      if (!mounted.current) return;
      if (thread.project && !keep) {
        next = isDesktop
          ? await workspace.reopen(thread.project).catch(() => null)
          : thread.project;
      }
      releaseTickets();
      drafts.current.set(current.id, editor.draft);
      if (draftRevision.current === revision) editor.replace(drafts.current.get(thread.id));
      else editor.replace({ text: input.current?.value ?? "", parts: [], review: false });
      setAccess("readOnly");
      setFolder(next);
      setChosen(selection);
      setNotice(null);
      setCopied(false);
      follow.current = true;
      work.dispatch({ type: "open", thread });
    }, "CHAT_UNAVAILABLE");
  }

  function removeThread(thread: Thread) {
    if (thread.id === current.id) return reset("new", true);
    drafts.current.delete(thread.id);
    work.update((state) => ({ ...state, others: state.others.filter((t) => t.id !== thread.id) }));
  }

  async function run(ticket: Ticket, task?: Task) {
    if (!mounted.current || !agent || busy || blocked || gate.isBusy() || detached) return;
    const { selection: target, draft: payload, access: profile } = ticket;
    const prompt = task?.goal ?? payload?.text.trim() ?? "";
    if (!prompt) return;
    if (
      (payload?.review || task?.review) &&
      (target.model.kind === "acp" || profile !== "readOnly" || !folder)
    ) {
      if (task) blockTask(task);
      setNotice("tasks.reviewOnly");
      return;
    }
    // A queued turn cannot inherit a later grant, change folders or run on a
    // substitute model. Review and verification can only lower access.
    const downgrade =
      profile === "readOnly" &&
      access !== "readOnly" &&
      task &&
      !!task.after &&
      (task.role === "review" || task.role === "verify");
    if (
      task &&
      (task.model !== modelKey(target.model) ||
        (isDesktop && !catalog.models.some((m) => modelKey(m) === task.model)) ||
        (profile !== access && !downgrade && target.model.kind !== "acp"))
    ) {
      blockTask(task);
      return;
    }
    const parts = payload?.parts ?? [];
    const review = task?.review ?? payload?.review ?? false;
    const context = buildContext({
      memory: work.project?.memory,
      task,
      review,
      parts: parts.filter((p) => p.kind !== "image"),
    });
    const image = parts.find((p) => p.kind === "image")?.image;
    const assigned = task && task.role !== "message";
    let release: (() => Promise<void>) | undefined;
    let started = false;
    function start() {
      if (started) return;
      started = true;
      follow.current = true;
      work.dispatch({
        type: "begin",
        prompt,
        run: {
          task: task?.id,
          at: messages.length,
          started: Date.now(),
          steps: [],
          status: "running",
          model: target.model.name || target.model.kind,
          review,
          references: parts.map((p) => p.name),
        },
      });
      if (!task) editor.replace();
      setNotice(null);
    }
    try {
      // An updated development worker can give up the native slot between turns.
      if (
        agent.needsRefresh ||
        (task && (assigned || sourceKey(selection.model) !== sourceKey(target.model)))
      ) {
        await gate.withChange(async () => {
          if (downgrade) {
            if (!(await agent.requestAccess("readOnly", locale))) fail("ACCESS_REQUIRED");
            setAccess("readOnly");
          }
          if (assigned) release = await agent.assign(target.model);
          else await agent.switchSource(target.model);
          dispatch({ type: "forgetUsage" });
        });
      }
      // A queued assignment may have been awaiting a source change during sign-out.
      if (!mounted.current) return;
      setChosen(assigned ? selection : target);
      try {
        const turn = agent.sendMessage(
          prompt,
          (event) => {
            if (assigned && event.type === "usage") return;
            start();
            dispatch(event);
          },
          {
            access: target.model.kind === "acp" ? "readOnly" : profile,
            selection: target,
            context,
            image,
          },
        );
        start();
        gate.beginTurn(turn);
        await turn.finished;
      } finally {
        await release?.();
      }
      work.dispatch({ type: "finish", now: Date.now(), unread: !document.hasFocus() });
    } catch (reason) {
      if (reason === "ACCESS_REQUIRED") setAccess("readOnly");
      if (started)
        work.dispatch({
          type: "finish",
          error: desktopErrorCode(reason),
          now: Date.now(),
          unread: !document.hasFocus(),
          interrupt: gate.isInterrupted(),
        });
      else {
        if (task) blockTask(task);
        setNotice(desktopErrorKey(reason));
      }
    } finally {
      if (task && started) consumeTicket(task.id);
      gate.finishTurn();
    }
  }

  const { releaseTickets, consumeTicket, blockTask, enqueue, updateTask } = useTaskScheduler({
    current,
    reviews,
    models: catalog.models,
    access,
    busy,
    blocked,
    paused,
    detached,
    isGateBusy: () => gate.isBusy(),
    editCurrent: work.editCurrent,
    pause: work.pause,
    onNotice: setNotice,
    onRun: run,
  });

  useEffect(() => {
    if (!current.unread) return;
    const read = () => work.editCurrent((t) => ({ ...t, unread: false }));
    if (document.hasFocus()) read();
    else window.addEventListener("focus", read, { once: true });
    return () => window.removeEventListener("focus", read);
  }, [current.id, current.unread]);

  async function send(priority = false) {
    const prompt = draft.trim();
    if (blocked || detached || gate.changing || !prompt || editor.reading || editor.error) return;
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
    const ticket: Ticket = { selection, access, draft: editor.draft };
    if (busy || gate.active) {
      if (phase === "stopping") return;
      const task = newTask({
        goal: prompt,
        selection,
        temporary: !!editor.draft.parts.length,
        review: editor.draft.review,
      });
      enqueue([{ task, ticket }], priority);
      editor.replace();
      if (priority) await stop(true);
      return;
    }
    await run(ticket);
  }

  async function compact() {
    if (!agent || !transcript.usage?.canCompact || busy || blocked || gate.isBusy()) return;
    setNotice(null);
    try {
      const turn = agent.compact(dispatch);
      gate.beginTurn(turn);
      dispatch({ type: "compacting" });
      await turn.finished;
    } catch (reason) {
      setNotice(desktopErrorKey(reason, "KIPIVO_COMPACTION_FAILED"));
    } finally {
      gate.finishTurn();
      dispatch({ type: "done" });
    }
  }

  async function stop(priority = false) {
    const turn = agent ? gate.beginStop(priority) : null;
    if (!turn) return;
    if (!priority && current.tasks.some((t) => t.status === "queued")) work.pause(true);
    setNotice(null);
    dispatch({ type: "stop" });
    try {
      if (await turn.stop()) return;
    } catch (reason) {
      if (gate.isActive(turn)) setNotice(desktopErrorKey(reason, "STOP_FAILED"));
    }
    // A late stop response must never affect the next turn.
    if (gate.cancelStop(turn, priority)) {
      if (priority) work.pause(true);
      dispatch({ type: "resume" });
    }
  }

  return {
    applyProfiles,
    profiles,
    background,
    compact,
    canChat: !!agent,
    work,
    busy,
    reviews,
    otherAttention,
    detached,
    openThread,
    removeThread,
    enqueue,
    updateTask,
    startIn: (key: string) => openThread(blankThread(key)),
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
    composer: { input, draft, copied, write, send, stop, editor },
  };
}

export type ChatController = ReturnType<typeof useChat>;
