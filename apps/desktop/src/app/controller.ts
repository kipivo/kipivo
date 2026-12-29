import { useCallback, useLayoutEffect, useEffect, useRef, useState } from "react";
import {
  Desktop,
  type ImageAttachment,
  type ProviderInput,
  type UserSettings,
  type FileReference,
  type WebSearchCredential,
} from "../bindings.gen.js";
import type { Theme } from "../i18n/index.js";
import { errorKey, preferred, savePreference } from "../i18n/index.js";
import { isAssistantId, type AssistantId } from "./assistant-presets.js";
import {
  blankDraft,
  draftKey,
  insertPrompt,
  mergeReferences,
  referenceKey,
  referenceLabel,
  remainingPrompt,
  useChatDrafts,
} from "./chat-drafts.js";
import { useWorkspaceHotkeys } from "./hotkeys.js";
import { useProjectPanel } from "./project-panel.js";
import { withinWorkLimit } from "./project-work.js";
import { proposedTask, taskFromText, taskInputRoute, type TaskSeed } from "./task-draft.js";
import type { WorkspaceSession } from "./use-desktop-session.js";
import type { LocalePreference } from "./use-preferences.js";
import { useTurn } from "./use-turn.js";

export type Panel = "account" | "models" | "agent" | "appearance" | "data" | "access";
export type WorkMode = "ask" | "review" | "auto";
export type Overlay = "changes" | "tasks" | "notifications";
export function useWorkspace(session: WorkspaceSession) {
  const [panel, setPanel] = useState<Panel>();
  const [overlay, setOverlay] = useState<Overlay>();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [taskDraft, setTaskDraft] = useState<TaskSeed>();
  const [settingTarget, setSettingTarget] = useState("");
  const [taskTarget, setTaskTarget] = useState<{ id: string; review: boolean }>();
  const [diffTarget, setDiffTarget] = useState<FileReference>();
  const [messageTarget, setMessageTarget] = useState<{ chat: number; message: number }>();
  const [assistantId, setAssistantId] = useState<AssistantId>(() => {
    const saved = preferred("assistant");
    return isAssistantId(saved) ? saved : "project";
  });
  const { locale, localePref, theme, setLanguage, setAppearance, t } = session.preferences;
  const {
    state,
    shellEpoch,
    resetShells,
    fail,
    failure,
    busy,
    load,
    action,
    request,
    localTools,
    account,
    cancelLogin,
  } = session;
  const { pending, stopping, submit, stop, steer, suggestion, dismissSuggestion } = useTurn(
    session,
    locale,
  );
  const [patch, setPatch] = useState(false);
  const [images, setImages] = useState<ImageAttachment[]>([]);
  useEffect(() => {
    setPatch(false);
    setImages([]);
  }, [state?.active.id, state?.allowWrite]);
  const addImages = useCallback((next: ImageAttachment[]) => {
    setImages((prev) => [...prev, ...next].slice(0, 4));
  }, []);
  const removeImage = useCallback((index: number) => {
    setImages((prev) => prev.filter((_, i) => i !== index));
  }, []);
  const input = useRef<HTMLTextAreaElement>(null);
  const drafts = useChatDrafts(state, input);
  const { text: draft, references, comments } = drafts.current;
  const remaining = state ? remainingPrompt(state.promptLimits, drafts.current, patch) : 0;
  const [excess, setExcess] = useState(0);
  useLayoutEffect(() => setExcess(0), [drafts.key, draft, references, comments, patch]);
  const referenceLimit =
    excess > 0
      ? t.files.overBudget(excess) + " " + t.files.selectFewerLines
      : t.errors.REFERENCE_LIMIT;
  const [incoming, setIncoming] = useState<{ key: string; text: string }>();
  useLayoutEffect(() => setIncoming(undefined), [drafts.key]);
  const current = useRef({ key: drafts.key, value: drafts.current, patch });
  useLayoutEffect(() => {
    current.current = { key: drafts.key, value: drafts.current, patch };
  }, [drafts.key, drafts.current, patch]);
  const setDraft = drafts.setText;
  const projectPanel = useProjectPanel(state, () => void load());
  const [showSide, setSide] = useState(true);
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const searchOnExpand = useRef(false);
  useLayoutEffect(() => {
    if (showSide && searchOnExpand.current) {
      searchOnExpand.current = false;
      search.current?.focus();
    }
  }, [showSide]);
  const focus = useCallback(() => setTimeout(() => input.current?.focus(), 0), []);
  const modelAvailable =
    !!state &&
    (state.active.source === "acp"
      ? !!state.external
      : state.active.source === "codex"
        ? !!state.codex
        : state.active.source === "pi"
          ? !!state.pi
          : state.profiles.some((p) => p.id === state.active.source));
  const isExternal = state?.active.source === "acp";
  const canSend = !!state?.project && modelAvailable;
  const owner = useRef<number>(undefined);
  useLayoutEffect(() => {
    if (!state) return;
    if (owner.current !== undefined && owner.current !== state.account.epoch) {
      setTaskTarget(undefined);
      setDiffTarget(undefined);
      setMessageTarget(undefined);
      setSettingTarget("");
      setQuery("");
      setPatch(false);
      resetShells((epoch) => epoch + 1);
      setPanel((current) => (current === "account" ? current : undefined));
      setOverlay(undefined);
      setPaletteOpen(false);
      setTaskDraft(undefined);
    }
    owner.current = state.account.epoch;
  }, [state]);
  function openPanel(which?: Panel, target = "") {
    fail(undefined);
    setSettingTarget(target);
    setPanel(which);
  }
  const choose = (recentId?: string) => {
    const unsaved = drafts.unsent || projectPanel.unsaved.length > 0;
    if (
      state?.projectId &&
      state.history &&
      unsaved &&
      !withinWorkLimit(drafts.usage(), projectPanel.editUsage())
    ) {
      fail("UNSAVED_WORK_LIMIT");
      return Promise.resolve(false);
    }
    drafts.rememberCaret();
    return action(
      (s) =>
        recentId === undefined
          ? Desktop.chooseProject(s.revision, locale, unsaved)
          : Desktop.reopenProject(s.revision, recentId, locale),
      (next) => {
        if (next.active.id !== state?.active.id) {
          if (!state?.project) drafts.move(drafts.key, next);
          setQuery("");
        }
        focus();
      },
    );
  };
  const chat = (kind: string, id = 0, source = "", message?: number) => {
    drafts.rememberCaret();
    return action(
      (s) => Desktop.changeChat(s.revision, { action: kind, id, source }),
      (next) => {
        if (kind === "model") drafts.move(drafts.key, next);
        if (kind === "delete" && state) {
          const target = state.chats.find((c) => c.id === id);
          if (target) drafts.discard(draftKey(state, target));
        }
        setMessageTarget(message === undefined ? undefined : { chat: next.active.id, message });
        setQuery("");
        focus();
      },
    );
  };
  const resumeDraft = (key: string) =>
    action(
      (s) => Desktop.changeChat(s.revision, { action: "new", id: 0, source: "" }),
      (next) => {
        drafts.move(key, next);
        setQuery("");
        focus();
      },
    );
  const provider = (p: ProviderInput) =>
    action(
      (s) => Desktop.configure(s.revision, p),
      (next) => {
        if (p.type === "save" && !state?.messages.length) drafts.move(drafts.key, next);
        setPanel(undefined);
        focus();
      },
    );
  const external = (remove: boolean) =>
    action((s) => Desktop.configureACP(s.revision, locale, remove));
  const grant = (kind: string, enabled: boolean, domain = "") =>
    action((s) => Desktop.setAccess(s.revision, { locale, kind, enabled, domain }));
  const setWorkMode = (mode: WorkMode) => {
    if (!state) return Promise.resolve(false);
    const needsWrite = mode === "auto";
    if (state.allowWrite === needsWrite) {
      setPatch(mode === "review");
      return Promise.resolve(true);
    }
    return action(
      (s) =>
        Desktop.setAccess(s.revision, { locale, kind: "write", enabled: needsWrite, domain: "" }),
      () => setPatch(mode === "review"),
    );
  };
  function openDraft(seed: TaskSeed) {
    setTaskDraft(seed);
    setOverlay("tasks");
  }
  function parseTask(text: string) {
    return taskFromText(text, (value) =>
      request(() => Desktop.parseTaskText(value), { background: true }),
    );
  }
  function retry(index: number) {
    const entry = state?.messages[index];
    if (!entry || session.locked()) return;
    return submit(entry.question, false, [], index);
  }
  const steering = useRef(false);
  async function steerActive() {
    const text = draft.trim();
    if (!pending || stopping || steering.current || !text || remaining < 0) return false;
    steering.current = true;
    try {
      const ok = await steer(text);
      if (ok) drafts.update((d) => ({ ...blankDraft, comments: d.comments }));
      return ok;
    } finally {
      steering.current = false;
    }
  }
  async function send(regularChat = false) {
    const text = draft.trim();
    const attachments = references;
    if (!state || session.locked() || !text) return;
    if (!state.project) {
      await choose();
      return;
    }
    const route = regularChat
      ? "chat"
      : taskInputRoute(text, attachments.length > 0, state.account.status === "offline");
    if (route === "SCHEDULE_ATTACHMENTS" || route === "ACCOUNT_UNAVAILABLE") {
      fail(route);
      return;
    }
    if (route === "parse") {
      const plan = await parseTask(text);
      if (plan === false) return;
      if (plan) {
        if (!state.profiles.length) openPanel("models");
        else {
          dismissSuggestion();
          openDraft(plan);
        }
        return;
      }
    }
    if (!modelAvailable) {
      openPanel("models");
      return;
    }
    const original = drafts.current;
    if (remaining < 0) {
      fail("REFERENCE_LIMIT");
      return;
    }
    const originalImages = images;
    drafts.update((d) => ({ ...blankDraft, comments: d.comments }));
    setImages([]);
    const activePath =
      projectPanel.visible && projectPanel.tab === "files" ? projectPanel.target?.path : undefined;
    const ok = await submit(text, patch, attachments, undefined, activePath, originalImages);
    if (ok === undefined) return;
    if (ok) setPatch(false);
    else {
      setImages(originalImages);
      drafts.update((d) => ({
        ...original,
        text: d.text ? original.text + "\n" + d.text : original.text,
        references: mergeReferences(original.references, d.references),
        costs: { ...original.costs, ...d.costs },
        comments: d.comments,
      }));
    }
    focus();
  }
  const compose = (text: string) => {
    if (draft || references.length) {
      setIncoming({ key: drafts.key, text });
      return;
    }
    setDraft(text);
    focus();
  };
  function resolvePrompt(choice: "append" | "replace" | "cancel") {
    if (choice !== "cancel" && incoming?.key === drafts.key) {
      drafts.update((d) => insertPrompt(d, incoming.text, choice === "append"));
    }
    setIncoming(undefined);
    focus();
  }
  async function measure(refs: FileReference[], replacement?: string) {
    setExcess(0);
    if (!state || refs.length > state.promptLimits.references) return "REFERENCE_LIMIT" as const;
    let problem: ReturnType<typeof errorKey> = "BUSY";
    const sizes = await request((s) => Desktop.referenceSizes(s.revision, refs), {
      onFailure: (key) => {
        problem = key;
      },
    });
    if (!sizes) return problem;
    const { key, value: now, patch: review } = current.current;
    // Plain attachments can follow typing. Mentions and comments rewrite the
    // question, so their original text and positions must still be current.
    if (
      key !== drafts.key ||
      now.references !== references ||
      now.comments !== comments ||
      (replacement !== undefined && now.text !== draft)
    )
      return "BUSY" as const;
    const text = replacement ?? now.text;
    const costs = Object.fromEntries(refs.map((ref, i) => [referenceKey(ref), sizes[i]!]));
    const free = remainingPrompt(state.promptLimits, { text, references: refs, costs }, review);
    const required = text.trim() ? 0 : 1;
    if (free < required) {
      setExcess(required - free);
      return "REFERENCE_LIMIT" as const;
    }
    return costs;
  }
  async function attach(refs: FileReference[], replace?: { start: number; end: number }) {
    const combined = mergeReferences(references, refs);
    const text = replace ? draft.slice(0, replace.start) + draft.slice(replace.end) : undefined;
    const costs = await measure(combined, text);
    if (typeof costs === "string") return costs;
    drafts.update((d) => ({
      ...d,
      ...(replace && text !== undefined ? { text, start: replace.start, end: replace.start } : {}),
      references: combined,
      costs,
    }));
    projectPanel.closeDrawer();
    setTimeout(() => {
      if (current.current.key !== drafts.key) return;
      input.current?.focus();
      if (replace && input.current?.value === text)
        input.current?.setSelectionRange(replace.start, replace.start);
    }, 0);
    return undefined;
  }
  async function collectComments() {
    const combined = mergeReferences(
      references,
      comments.map((c) => c.ref),
    );
    if (!comments.length) return;
    const lines = comments.map(
      ({ ref, note }) =>
        "- " +
        referenceLabel(ref) +
        " · " +
        (ref.side === "before" ? t.before : t.after) +
        (ref.taskId ? " · " + t.files.copy : "") +
        " — " +
        note,
    );
    const text = [draft, t.files.feedback, ...lines].filter(Boolean).join("\n");
    const costs = await measure(combined, text);
    if (typeof costs === "string") return costs;
    drafts.update(() => ({
      text,
      references: combined,
      costs,
      start: text.length,
      end: text.length,
      comments: [],
    }));
    setOverlay(undefined);
    setTaskTarget(undefined);
    setDiffTarget(undefined);
    projectPanel.closeDrawer();
    focus();
  }
  function openTask(id: string, review = false) {
    setTaskDraft(undefined);
    setTaskTarget({ id, review });
    setOverlay("tasks");
  }
  function openReference(ref: FileReference) {
    if (!ref.side) {
      projectPanel.files(ref);
      return;
    }
    setDiffTarget(ref);
    if (ref.taskId) openTask(ref.taskId, true);
    else setOverlay("changes");
  }
  useWorkspaceHotkeys({
    stop,
    palette: () => setPaletteOpen(true),
    search() {
      if (showSide) search.current?.focus();
      else {
        searchOnExpand.current = true;
        setSide(true);
      }
    },
    newChat: () => chat("new"),
    choose,
    settings: () => openPanel("models"),
  });
  const saveSettings = (next: UserSettings) =>
    action((s) => Desktop.saveSettings(s.revision, next));
  const syncSettings = () => action((s) => Desktop.syncSettings(s.revision));
  const resetSettings = () => action((s) => Desktop.resetSettings(s.revision, locale));
  const importSettings = (raw: string) => action((s) => Desktop.importSettings(s.revision, raw));
  const clearCompletedTasks = () => action((s) => Desktop.clearCompletedTasks(s.revision, locale));
  // The panel discards stale reads on account changes. A slow lookup must
  // leave the session free to sign out while the credential is loading.
  const webSearchCredential = async (): Promise<WebSearchCredential | false> => {
    if (!state) return false;
    try {
      return await Desktop.webSearchCredential(state.revision);
    } catch {
      return false;
    }
  };
  const saveWebSearchCredential = (key: string) =>
    request((s) => Desktop.saveWebSearchCredential(s.revision, key));
  const removeWebSearchCredential = () =>
    request(async (s) => {
      await Desktop.removeWebSearchCredential(s.revision);
      return true;
    });
  const selectAssistant = (next: AssistantId) => {
    setAssistantId(next);
    savePreference("assistant", next);
  };
  const openAccountPortal = (tab = "profile") => {
    if (!state) return;
    void Desktop.openAccountPortal(state.revision, tab).catch(() => undefined);
  };
  const updateLanguage = (next: LocalePreference) => {
    setLanguage(next);
    if (state) void saveSettings({ ...state.settings, locale: next });
  };
  const updateAppearance = (next: Theme) => {
    setAppearance(next);
    if (state) void saveSettings({ ...state.settings, theme: next });
  };
  return {
    t,
    locale,
    localePref,
    theme,
    account,
    cancelLogin,
    shellEpoch,
    setLanguage: updateLanguage,
    setAppearance: updateAppearance,
    saveSettings,
    syncSettings,
    resetSettings,
    importSettings,
    clearCompletedTasks,
    webSearchCredential,
    saveWebSearchCredential,
    removeWebSearchCredential,
    assistantId,
    selectAssistant,
    showInspector: projectPanel.visible,
    toggleInspector: projectPanel.toggle,
    projectPanel,
    drafts,
    references,
    attach,
    resumeDraft,
    openReference,
    collectComments,
    settingTarget,
    taskTarget,
    openTask,
    diffTarget,
    messageTarget,
    overlay,
    paletteOpen,
    openPalette: () => setPaletteOpen(true),
    closePalette: () => setPaletteOpen(false),
    taskDraft,
    parseTask,
    suggestion,
    dismissSuggestion,
    inspectSuggestion: () => {
      if (suggestion) openDraft(proposedTask(suggestion));
    },
    taskSaved: () => {
      if (taskDraft) {
        if (suggestion) dismissSuggestion();
        else setDraft("");
      }
      setTaskDraft(undefined);
    },
    sendNormally: () => {
      setOverlay(undefined);
      setTaskDraft(undefined);
      void send(true);
    },
    openOverlay: (next: Overlay) => {
      setTaskTarget(undefined);
      setDiffTarget(undefined);
      setTaskDraft(undefined);
      setOverlay(next);
    },
    closeOverlay: () => {
      setTaskTarget(undefined);
      setDiffTarget(undefined);
      setOverlay(undefined);
      setTaskDraft(undefined);
    },
    openAccountPortal,
    state,
    busy,
    draft,
    images,
    addImages,
    removeImage,
    patch,
    setPatch,
    setDraft,
    pending,
    stopping,
    input,
    showSide,
    setSide,
    query,
    setQuery,
    search,
    panel,
    openPanel,
    modelAvailable,
    isExternal,
    canSend,
    remaining,
    referenceLimit,
    retry,
    incoming: incoming?.key === drafts.key ? incoming.text : undefined,
    resolvePrompt,
    send,
    steer: steerActive,
    stop,
    chat,
    choose,
    action,
    history: (enabled: boolean) => action((s) => Desktop.saveHistory(s.revision, enabled, locale)),
    reopen: (id: string) => choose(id),
    provider,
    grant,
    setWorkMode,
    localTools,
    tools: (kind: string) => action((s) => Desktop.configureTools(s.revision, kind, locale)),
    external,
    compose,
    load,
    fail,
    failure:
      failure === "REFERENCE_LIMIT" ? referenceLimit : failure ? t.errors[failure] : undefined,
  };
}
export type Workspace = ReturnType<typeof useWorkspace>;
