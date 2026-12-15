import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import {
  Bots,
  Chat,
  Permissions,
  Providers,
  Schedules,
  type Attachment,
  type BotMemory,
  type BotView,
  type BotWebPermissions,
  type ProviderView,
  type Schedule,
  type ScheduleOccurrence,
  type SearchHit,
} from "../../mygo.gen";
import { createMyGoConversationClient, isNotFoundError, type ConversationClient } from "./bridge";
import { applyRunEventsToTimeline, type ToolTimelineItem } from "./toolTimeline";
import type { ConversationSnapshot, ConversationSummary } from "./types";

type LoadState = "loading" | "ready" | "error";

const DEFAULT_PROVIDER_ID = "fixture";
const DEFAULT_MODEL_ID = "fixture-text";

function isTerminalKind(kind: string) {
  return (
    kind === "run.completed" ||
    kind === "run.failed" ||
    kind === "run.cancelled" ||
    kind === "run.interrupted"
  );
}

export function LocalConversationsPanel({ client }: { client?: ConversationClient }) {
  const gateway = useMemo(() => client ?? createMyGoConversationClient(), [client]);
  const [state, setState] = useState<LoadState>("loading");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [items, setItems] = useState<ConversationSummary[]>([]);
  const [selected, setSelected] = useState<ConversationSnapshot | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [editing, setEditing] = useState<{
    messageId: string;
    mode: "question" | "answer";
    text: string;
  } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [providers, setProviders] = useState<ProviderView[]>([
    {
      id: DEFAULT_PROVIDER_ID,
      displayName: "Local Fixture（离线演示）",
      endpoint: "local://fixture",
      hasCredential: true,
      builtIn: true,
    },
  ]);
  const [selectedProviderId, setSelectedProviderId] = useState(DEFAULT_PROVIDER_ID);
  const [modelId, setModelId] = useState(DEFAULT_MODEL_ID);
  const [modelSupportsTools, setModelSupportsTools] = useState<boolean>(false);
  const [showProviders, setShowProviders] = useState(false);
  const [provName, setProvName] = useState("");
  const [provEndpoint, setProvEndpoint] = useState("https://api.openai.com/v1");
  const [provApiKey, setProvApiKey] = useState("");
  const [botWebPerms, setBotWebPerms] = useState<BotWebPermissions | null>(null);
  const [savingPerm, setSavingPerm] = useState<"web_search" | "fetch_content" | null>(null);
  const [bots, setBots] = useState<BotView[]>([]);
  const [selectedBotId, setSelectedBotId] = useState<string>("");
  const [showBots, setShowBots] = useState(false);
  const [editBotName, setEditBotName] = useState("");
  const [editBotInstructions, setEditBotInstructions] = useState("");
  const [newBotName, setNewBotName] = useState("");
  const [newBotInstructions, setNewBotInstructions] = useState("");
  const [botMemories, setBotMemories] = useState<BotMemory[]>([]);
  const [newMemoryText, setNewMemoryText] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchHits, setSearchHits] = useState<SearchHit[] | null>(null);
  const [showSchedules, setShowSchedules] = useState(false);
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [occurrencesBySched, setOccurrencesBySched] = useState<
    Record<string, ScheduleOccurrence[]>
  >({});
  const [schedName, setSchedName] = useState("");
  const [schedCron, setSchedCron] = useState("0 9 * * *");
  const [schedPrompt, setSchedPrompt] = useState("");
  const [schedMissedPolicy, setSchedMissedPolicy] = useState<"skip" | "run_once">("skip");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [toolTimeline, setToolTimeline] = useState<ToolTimelineItem[]>([]);
  const [resolvingCallId, setResolvingCallId] = useState<string | null>(null);
  const pendingReqRef = useRef<{ content: string; id: string } | null>(null);

  const reloadList = useCallback(async () => {
    setState("loading");
    setErrorMessage(null);
    try {
      const res = await gateway.listConversations({ limit: 50 });
      setItems(res.items);
      setState("ready");
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "无法读取本地对话");
      setState("error");
    }
  }, [gateway]);

  useEffect(() => {
    let active = true;
    gateway.listConversations({ limit: 50 }).then(
      (res) => {
        if (!active) return;
        setItems(res.items);
        setState("ready");
      },
      (error: unknown) => {
        if (!active) return;
        setErrorMessage(error instanceof Error ? error.message : "无法读取本地对话");
        setState("error");
      },
    );
    return () => {
      active = false;
    };
  }, [gateway]);

  useEffect(() => {
    let active = true;
    Providers.listProviders().then(
      (list) => {
        if (!active || !list || list.length === 0) return;
        setProviders(list);
      },
      () => {
        // Keep built-in fixture fallback if providers cannot be loaded yet.
      },
    );
    Permissions.getDefaultBotWebPermissions().then(
      (perms) => {
        if (!active) return;
        setBotWebPerms(perms);
      },
      () => {
        // Browser preview without native MyGo bridge.
      },
    );
    Bots.listBots().then(
      (list) => {
        if (!active || !list || list.length === 0) return;
        setBots(list);
        const first = list[0]!;
        setSelectedBotId((prev) => prev || first.id);
        setEditBotName(first.name);
        setEditBotInstructions(first.instructions);
      },
      () => {
        // Browser preview without native MyGo bridge.
      },
    );
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    const effectiveModel =
      selectedProviderId === DEFAULT_PROVIDER_ID ? DEFAULT_MODEL_ID : modelId.trim();
    if (!effectiveModel) return;
    Providers.resolveModelCapabilities(selectedProviderId, effectiveModel).then(
      (spec) => {
        if (!active) return;
        setModelSupportsTools(Boolean(spec.capabilities?.toolCalls));
      },
      () => {
        if (!active) return;
        setModelSupportsTools(false);
      },
    );
    return () => {
      active = false;
    };
  }, [modelId, selectedProviderId]);

  const currentBot = useMemo(
    () => bots.find((b) => b.id === selectedBotId) ?? bots[0] ?? null,
    [bots, selectedBotId],
  );
  const currentBotId = currentBot?.id ?? "";

  useEffect(() => {
    if (!currentBotId || !showBots) return;
    let active = true;
    Bots.listMemories(currentBotId).then(
      (list) => {
        if (!active) return;
        setBotMemories(list ?? []);
      },
      () => {
        if (!active) return;
        setBotMemories([]);
      },
    );
    return () => {
      active = false;
    };
  }, [currentBotId, showBots]);

  async function handleAddMemory() {
    if (!currentBot || !newMemoryText.trim()) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      const created = await Bots.addMemory({
        botId: currentBot.id,
        content: newMemoryText.trim(),
      });
      setBotMemories((prev) => [created, ...prev]);
      setNewMemoryText("");
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "保存记忆失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteMemory(memoryId: string) {
    if (!currentBot) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      await Bots.deleteMemory(currentBot.id, memoryId);
      setBotMemories((prev) => prev.filter((m) => m.id !== memoryId));
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "删除记忆失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleSearch() {
    const q = searchQuery.trim();
    if (!q) {
      setSearchHits(null);
      return;
    }
    setErrorMessage(null);
    try {
      const hits = await Chat.searchMessages({ query: q, limit: 15 });
      setSearchHits(hits ?? []);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "本地搜索失败");
    }
  }

  useEffect(() => {
    if (!showSchedules) return;
    let active = true;
    Schedules.listSchedules().then(
      (list) => {
        if (!active) return;
        const safe = list ?? [];
        setSchedules(safe);
        for (const s of safe) {
          Schedules.listOccurrences(s.id, 5).then(
            (occs) => {
              if (!active) return;
              setOccurrencesBySched((prev) => ({ ...prev, [s.id]: occs ?? [] }));
            },
            () => {
              // Ignore history fetch errors per item.
            },
          );
        }
      },
      () => {
        // Browser preview without native bridge.
      },
    );
    return () => {
      active = false;
    };
  }, [showSchedules]);

  async function handleCreateSchedule() {
    if (!schedName.trim() || !schedCron.trim() || !schedPrompt.trim()) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      const created = await Schedules.createSchedule({
        botId: selectedBotId || undefined,
        name: schedName.trim(),
        cronExpr: schedCron.trim(),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
        prompt: schedPrompt.trim(),
        providerId: selectedProviderId,
        modelId: selectedProviderId === DEFAULT_PROVIDER_ID ? DEFAULT_MODEL_ID : modelId.trim(),
        missedPolicy: schedMissedPolicy,
      });
      setSchedules((prev) => [created, ...prev]);
      setSchedName("");
      setSchedPrompt("");
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "创建定时任务失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleSchedule(id: string, enabled: boolean) {
    setBusy(true);
    setErrorMessage(null);
    try {
      const updated = await Schedules.setScheduleEnabled(id, enabled);
      setSchedules((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "更新定时任务失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteSchedule(id: string) {
    setBusy(true);
    setErrorMessage(null);
    try {
      await Schedules.deleteSchedule(id);
      setSchedules((prev) => prev.filter((s) => s.id !== id));
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "删除定时任务失败");
    } finally {
      setBusy(false);
    }
  }

  function handleSelectBot(botId: string) {
    setSelectedBotId(botId);
    const found = bots.find((b) => b.id === botId);
    if (found) {
      setEditBotName(found.name);
      setEditBotInstructions(found.instructions);
    }
  }

  async function handleSaveBot() {
    if (!currentBot || !editBotName.trim()) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      const updated = await Bots.updateBot({
        id: currentBot.id,
        name: editBotName.trim(),
        instructions: editBotInstructions,
        defaultModelRef: currentBot.defaultModelRef,
      });
      setBots((prev) => prev.map((b) => (b.id === updated.id ? updated : b)));
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "保存 Bot 失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateBot() {
    if (!newBotName.trim()) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      const created = await Bots.createBot({
        name: newBotName.trim(),
        instructions: newBotInstructions,
        defaultModelRef: "",
      });
      setBots((prev) => [...prev, created]);
      setSelectedBotId(created.id);
      setEditBotName(created.name);
      setEditBotInstructions(created.instructions);
      setNewBotName("");
      setNewBotInstructions("");
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "创建 Bot 失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteBot(botId: string) {
    setBusy(true);
    setErrorMessage(null);
    try {
      await Bots.deleteBot(botId);
      const next = bots.filter((b) => b.id !== botId);
      setBots(next);
      if (selectedBotId === botId && next[0]) {
        setSelectedBotId(next[0].id);
        setEditBotName(next[0].name);
        setEditBotInstructions(next[0].instructions);
      }
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "删除 Bot 失败（请先清空其下对话）");
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleScopedBotPerm(
    botId: string,
    capability: "web_search" | "fetch_content",
    enabled: boolean,
  ) {
    const previous = bots;
    setSavingPerm(capability);
    setErrorMessage(null);
    setBots((prev) =>
      prev.map((b) =>
        b.id !== botId
          ? b
          : {
              ...b,
              webSearch: capability === "web_search" ? enabled : b.webSearch,
              fetchContent: capability === "fetch_content" ? enabled : b.fetchContent,
            },
      ),
    );
    try {
      const updated = await Bots.setBotWebPermission({ botId, capability, enabled });
      setBots((prev) => prev.map((b) => (b.id === updated.id ? updated : b)));
      if (updated.isDefault) {
        setBotWebPerms({
          botId: updated.id,
          webSearch: updated.webSearch,
          fetchContent: updated.fetchContent,
        });
      }
    } catch (error) {
      setBots(previous);
      setErrorMessage(error instanceof Error ? error.message : "保存 Bot 权限失败");
    } finally {
      setSavingPerm(null);
    }
  }

  async function handleToggleBotWebPerm(
    capability: "web_search" | "fetch_content",
    enabled: boolean,
  ) {
    const previous = botWebPerms;
    setSavingPerm(capability);
    setErrorMessage(null);
    if (previous) {
      setBotWebPerms({
        ...previous,
        webSearch: capability === "web_search" ? enabled : previous.webSearch,
        fetchContent: capability === "fetch_content" ? enabled : previous.fetchContent,
      });
    }
    try {
      const updated = await Permissions.setDefaultBotWebPermission({ capability, enabled });
      setBotWebPerms(updated);
    } catch (error) {
      setBotWebPerms(previous);
      setErrorMessage(error instanceof Error ? error.message : "保存联网权限失败");
    } finally {
      setSavingPerm(null);
    }
  }

  async function handleResolveApproval(
    callId: string,
    choice: "allow_once" | "allow_run" | "deny",
    capabilities?: string[],
  ) {
    if (!activeRunId) return;
    setResolvingCallId(callId);
    setErrorMessage(null);
    try {
      await gateway.resolveToolApproval({
        runId: activeRunId,
        callId,
        choice,
        capabilities,
      });
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "提交工具审批失败");
    } finally {
      setResolvingCallId(null);
    }
  }

  async function handleSaveProvider() {
    setBusy(true);
    setErrorMessage(null);
    try {
      const saved = await Providers.saveProvider({
        displayName: provName,
        endpoint: provEndpoint,
        apiKey: provApiKey,
      });
      const list = await Providers.listProviders();
      setProviders(list);
      setSelectedProviderId(saved.id);
      if (modelId === DEFAULT_MODEL_ID) setModelId("gpt-4o-mini");
      setProvName("");
      setProvApiKey("");
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "保存模型配置失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteProvider(id: string) {
    setBusy(true);
    setErrorMessage(null);
    try {
      await Providers.deleteProvider(id);
      const list = await Providers.listProviders();
      setProviders(list);
      if (selectedProviderId === id) {
        setSelectedProviderId(DEFAULT_PROVIDER_ID);
        setModelId(DEFAULT_MODEL_ID);
      }
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "删除模型配置失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleCreate() {
    setBusy(true);
    setErrorMessage(null);
    try {
      const created = await gateway.createConversation({
        botId: selectedBotId || undefined,
        title: "新对话",
      });
      const snap = await gateway.getConversation(created.id);
      setItems((prev) => [created, ...prev.filter((item) => item.id !== created.id)]);
      setSelected(snap);
      setState("ready");
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "创建对话失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleOpen(id: string) {
    setBusy(true);
    setErrorMessage(null);
    try {
      const snap = await gateway.getConversation(id);
      setSelected(snap);
      setToolTimeline(applyRunEventsToTimeline([], snap.toolEvents ?? []));
      setActiveRunId(snap.activeRun?.id ?? null);
    } catch (error) {
      if (isNotFoundError(error)) {
        setSelected(null);
        setActiveRunId(null);
        await reloadList();
        return;
      }
      setErrorMessage(error instanceof Error ? error.message : "无法打开对话");
    } finally {
      setBusy(false);
    }
  }

  const selectedId = selected?.id ?? null;
  const selectedCursorSeq = selected?.cursorSeq ?? 0;

  useEffect(() => {
    if (!selectedId) return;
    let active = true;
    Chat.listAttachments(selectedId).then(
      (list) => {
        if (!active) return;
        setAttachments(list ?? []);
      },
      () => {
        if (!active) return;
        setAttachments([]);
      },
    );
    return () => {
      active = false;
    };
  }, [selectedId]);

  async function handleAttachFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !selected) return;
    if (file.size === 0 || file.size > 256 * 1024) {
      setErrorMessage("仅支持 256 KB 以内的非空文本附件");
      return;
    }
    setBusy(true);
    setErrorMessage(null);
    try {
      const content = await file.text();
      const added = await Chat.addTextAttachment({
        conversationId: selected.id,
        name: file.name,
        mimeType: file.type || "text/plain",
        content,
      });
      setAttachments((prev) => [...prev, added]);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "添加附件失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteAttachment(attachmentId: string) {
    if (!selected) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      await Chat.deleteAttachment(selected.id, attachmentId);
      setAttachments((prev) => prev.filter((a) => a.id !== attachmentId));
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "删除附件失败");
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!activeRunId || !selectedId) return;
    let active = true;
    let cursor = selectedCursorSeq;

    const refresh = async (terminal: boolean) => {
      try {
        const snap = await gateway.getConversation(selectedId);
        if (!active) return;
        setSelected(snap);
        if (terminal || !snap.activeRun) {
          setActiveRunId(null);
        }
      } catch {
        // Recoverable via next event or manual reload.
      }
    };

    // Attach native Go -> WebView push listener BEFORE catching up committed events.
    const unsubscribe = gateway.subscribeRunEvents(activeRunId, (ev) => {
      if (!active || ev.seq <= cursor) return;
      cursor = ev.seq;
      setToolTimeline((prev) => applyRunEventsToTimeline(prev, [ev]));
      void refresh(isTerminalKind(ev.kind));
    });

    void (async () => {
      try {
        const all = await gateway.listRunEvents(activeRunId, 0);
        if (!active || all.length === 0) return;
        setToolTimeline((prev) => applyRunEventsToTimeline(prev, all));
        const latest = all[all.length - 1]!;
        if (latest.seq > cursor) {
          cursor = latest.seq;
          await refresh(all.some((ev) => isTerminalKind(ev.kind)));
        }
      } catch {
        // Recoverable via live events or manual reload.
      }
    })();

    return () => {
      active = false;
      unsubscribe();
    };
  }, [activeRunId, gateway, selectedCursorSeq, selectedId]);

  async function handleSend() {
    if (!selected) return;
    const trimmed = draft.trim();
    if (!trimmed) return;

    const reqId =
      pendingReqRef.current?.content === trimmed
        ? pendingReqRef.current.id
        : (pendingReqRef.current = { content: trimmed, id: crypto.randomUUID() }).id;

    setBusy(true);
    setErrorMessage(null);
    try {
      const runId = await gateway.startRun({
        clientRequestId: reqId,
        conversationId: selected.id,
        expectedRevision: selected.selectionRevision,
        intent: "send",
        content: trimmed,
        providerId: selectedProviderId,
        modelId: selectedProviderId === DEFAULT_PROVIDER_ID ? DEFAULT_MODEL_ID : modelId.trim(),
      });
      pendingReqRef.current = null;
      setDraft("");
      setToolTimeline([]);
      setActiveRunId(runId);
      const snap = await gateway.getConversation(selected.id);
      setSelected(snap);
      if (!snap.activeRun) setActiveRunId(null);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "发送失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleCancel() {
    if (!activeRunId || !selected) return;
    setBusy(true);
    try {
      await gateway.cancelRun(activeRunId);
      const snap = await gateway.getConversation(selected.id);
      setSelected(snap);
      if (!snap.activeRun) setActiveRunId(null);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "停止失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleSwitchSibling(targetMessageId: string) {
    if (!selected) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      const snap = await gateway.selectBranch({
        conversationId: selected.id,
        targetMessageId,
        mode: "restore_subtree",
        expectedRevision: selected.selectionRevision,
      });
      setEditing(null);
      setSelected(snap);
      setToolTimeline(applyRunEventsToTimeline([], snap.toolEvents ?? []));
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "切换版本失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleRegenerate(targetMessageId: string) {
    if (!selected) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      const runId = await gateway.startRun({
        clientRequestId: crypto.randomUUID(),
        conversationId: selected.id,
        expectedRevision: selected.selectionRevision,
        intent: "regenerate",
        targetMessageId,
        providerId: selectedProviderId,
        modelId: selectedProviderId === DEFAULT_PROVIDER_ID ? DEFAULT_MODEL_ID : modelId.trim(),
      });
      setEditing(null);
      setActiveRunId(runId);
      const snap = await gateway.getConversation(selected.id);
      setSelected(snap);
      if (!snap.activeRun) setActiveRunId(null);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "重新生成失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveEdit() {
    if (!selected || !editing) return;
    const trimmed = editing.text.trim();
    if (!trimmed) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      if (editing.mode === "answer") {
        const snap = await gateway.saveLocalAnswerEdit({
          conversationId: selected.id,
          messageId: editing.messageId,
          content: trimmed,
        });
        setSelected(snap);
        setEditing(null);
      } else {
        const runId = await gateway.startRun({
          clientRequestId: crypto.randomUUID(),
          conversationId: selected.id,
          expectedRevision: selected.selectionRevision,
          intent: "edit_send",
          targetMessageId: editing.messageId,
          content: trimmed,
          providerId: selectedProviderId,
          modelId: selectedProviderId === DEFAULT_PROVIDER_ID ? DEFAULT_MODEL_ID : modelId.trim(),
        });
        setEditing(null);
        setActiveRunId(runId);
        const snap = await gateway.getConversation(selected.id);
        setSelected(snap);
        if (!snap.activeRun) setActiveRunId(null);
      }
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "保存修改失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleClearLocalEdit(messageId: string) {
    if (!selected) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      const snap = await gateway.saveLocalAnswerEdit({
        conversationId: selected.id,
        messageId,
        content: null,
      });
      setSelected(snap);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "恢复原文失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleCopy(messageId: string, text: string) {
    setErrorMessage(null);
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(messageId);
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === messageId ? null : prev));
      }, 1500);
    } catch {
      setErrorMessage("无法写入剪贴板");
    }
  }

  async function handleDelete(id: string) {
    setBusy(true);
    setErrorMessage(null);
    try {
      await gateway.deleteConversation(id);
      setItems((prev) => prev.filter((item) => item.id !== id));
      if (selected?.id === id) setSelected(null);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "删除对话失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      aria-label="本地对话"
      className="mx-auto mt-8 w-full max-w-md rounded-2xl border border-line bg-surface p-4 text-left shadow-picker"
    >
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold text-ink">
          {selected ? selected.title || "未命名对话" : "本地对话"}
        </h2>
        <div className="flex items-center gap-2">
          {bots.length > 0 ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setShowBots((prev) => !prev);
                setShowProviders(false);
                setShowSchedules(false);
              }}
              className="rounded-lg border border-line px-2 py-1 text-xs text-secondary hover:text-ink disabled:opacity-50"
            >
              {showBots ? "收起 Bot" : `Bot${currentBot ? ` · ${currentBot.name}` : ""}`}
            </button>
          ) : null}
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setShowSchedules((prev) => !prev);
              setShowProviders(false);
              setShowBots(false);
            }}
            className="rounded-lg border border-line px-2 py-1 text-xs text-secondary hover:text-ink disabled:opacity-50"
          >
            {showSchedules ? "收起定时" : "定时"}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setShowProviders((prev) => !prev);
              setShowBots(false);
              setShowSchedules(false);
            }}
            className="rounded-lg border border-line px-2 py-1 text-xs text-secondary hover:text-ink disabled:opacity-50"
          >
            {showProviders ? "收起模型" : "模型"}
          </button>
          {selected ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => setSelected(null)}
              className="rounded-lg border border-line px-2.5 py-1 text-xs text-secondary hover:text-ink disabled:opacity-50"
            >
              返回列表
            </button>
          ) : (
            <button
              type="button"
              disabled={busy || state === "loading"}
              onClick={() => void handleCreate()}
              className="rounded-lg bg-ink px-2.5 py-1 text-xs font-medium text-canvas hover:opacity-90 disabled:opacity-50"
            >
              新建对话
            </button>
          )}
        </div>
      </div>

      {showBots && currentBot ? (
        <div className="mt-3 space-y-2 rounded-xl border border-line bg-hover p-3 text-xs">
          <div className="flex items-center gap-2">
            <select
              aria-label="选择当前 Bot"
              value={currentBot.id}
              onChange={(event) => handleSelectBot(event.target.value)}
              className="min-w-0 flex-1 rounded-lg border border-line bg-canvas px-2 py-1 text-xs text-ink outline-none focus:border-accent"
            >
              {bots.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                  {b.isDefault ? "（默认）" : ""} · v{b.revision}
                </option>
              ))}
            </select>
            {!currentBot.isDefault ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleDeleteBot(currentBot.id)}
                className="shrink-0 rounded-lg border border-line px-2 py-1 text-[11px] text-secondary hover:text-ink disabled:opacity-50"
              >
                删除
              </button>
            ) : null}
          </div>

          <div className="grid gap-1.5">
            <input
              type="text"
              value={editBotName}
              onChange={(event) => setEditBotName(event.target.value)}
              placeholder="Bot 名称"
              aria-label="编辑 Bot 名称"
              className="rounded-lg border border-line bg-canvas px-2 py-1 text-xs text-ink outline-none focus:border-accent"
            />
            <textarea
              rows={2}
              value={editBotInstructions}
              onChange={(event) => setEditBotInstructions(event.target.value)}
              placeholder="系统指令（每次保存自动递增版本号，不影响已开始的运行）"
              aria-label="编辑 Bot 指令"
              className="resize-none rounded-lg border border-line bg-canvas px-2 py-1 text-xs text-ink outline-none focus:border-accent"
            />
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-secondary">
                版本 v{currentBot.revision} · 权限与上下文按 Bot 独立隔离
              </span>
              <button
                type="button"
                disabled={busy || !editBotName.trim()}
                onClick={() => void handleSaveBot()}
                className="shrink-0 rounded-lg bg-ink px-2.5 py-1 text-xs font-medium text-canvas disabled:opacity-50"
              >
                保存 Bot
              </button>
            </div>
          </div>

          <div className="space-y-1.5 border-t border-line pt-2">
            <div className="text-[11px] font-medium text-secondary">
              {currentBot.name} 独立联网权限
            </div>
            <label className="flex items-center justify-between gap-2 text-[11px] text-ink">
              <span>自动允许网页搜索（web_search）</span>
              <input
                type="checkbox"
                checked={currentBot.webSearch}
                disabled={savingPerm !== null}
                onChange={(event) =>
                  void handleToggleScopedBotPerm(currentBot.id, "web_search", event.target.checked)
                }
                className="accent-accent"
              />
            </label>
            <label className="flex items-center justify-between gap-2 text-[11px] text-ink">
              <span>自动允许读取公开网页（fetch_content）</span>
              <input
                type="checkbox"
                checked={currentBot.fetchContent}
                disabled={savingPerm !== null}
                onChange={(event) =>
                  void handleToggleScopedBotPerm(
                    currentBot.id,
                    "fetch_content",
                    event.target.checked,
                  )
                }
                className="accent-accent"
              />
            </label>
          </div>

          <div className="space-y-1.5 border-t border-line pt-2">
            <div className="text-[11px] font-medium text-secondary">
              {currentBot.name} 显式记忆（按 Bot 隔离）
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={newMemoryText}
                onChange={(event) => setNewMemoryText(event.target.value)}
                placeholder="添加该 Bot 需记住的偏好或背景…"
                aria-label="添加 Bot 记忆"
                className="min-w-0 flex-1 rounded-lg border border-line bg-canvas px-2 py-1 text-xs text-ink outline-none focus:border-accent"
              />
              <button
                type="button"
                disabled={busy || !newMemoryText.trim()}
                onClick={() => void handleAddMemory()}
                className="shrink-0 rounded-lg border border-line px-2 py-1 text-[11px] text-ink hover:border-accent disabled:opacity-50"
              >
                记住
              </button>
            </div>
            {botMemories.length > 0 ? (
              <ul className="space-y-1">
                {botMemories.map((mem) => (
                  <li
                    key={mem.id}
                    className="flex items-center justify-between gap-2 rounded-lg bg-canvas px-2 py-1 text-[11px]"
                  >
                    <span className="truncate text-ink">{mem.content}</span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleDeleteMemory(mem.id)}
                      className="shrink-0 text-secondary hover:text-ink"
                    >
                      删除
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-[11px] text-secondary">暂无记忆条目。</p>
            )}
          </div>

          <div className="grid gap-1.5 border-t border-line pt-2">
            <div className="text-[11px] font-medium text-secondary">新建命名 Bot</div>
            <input
              type="text"
              value={newBotName}
              onChange={(event) => setNewBotName(event.target.value)}
              placeholder="新 Bot 名称（如 调研助手）"
              aria-label="新建 Bot 名称"
              className="rounded-lg border border-line bg-canvas px-2 py-1 text-xs text-ink outline-none focus:border-accent"
            />
            <div className="flex gap-2">
              <input
                type="text"
                value={newBotInstructions}
                onChange={(event) => setNewBotInstructions(event.target.value)}
                placeholder="可选初始系统指令"
                aria-label="新建 Bot 指令"
                className="min-w-0 flex-1 rounded-lg border border-line bg-canvas px-2 py-1 text-xs text-ink outline-none focus:border-accent"
              />
              <button
                type="button"
                disabled={busy || !newBotName.trim()}
                onClick={() => void handleCreateBot()}
                className="shrink-0 rounded-lg bg-ink px-2.5 py-1 text-xs font-medium text-canvas disabled:opacity-50"
              >
                创建
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {showSchedules ? (
        <div className="mt-3 space-y-2 rounded-xl border border-line bg-hover p-3 text-xs">
          <div className="text-[11px] font-medium text-secondary">
            本地定时任务（应用运行时按时区去重执行，独立于交互授权）
          </div>
          <div className="grid gap-1.5">
            <input
              type="text"
              value={schedName}
              onChange={(event) => setSchedName(event.target.value)}
              placeholder="任务名称（如 每日简报）"
              aria-label="定时任务名称"
              className="rounded-lg border border-line bg-canvas px-2 py-1 text-xs text-ink outline-none focus:border-accent"
            />
            <div className="flex gap-2">
              <input
                type="text"
                value={schedCron}
                onChange={(event) => setSchedCron(event.target.value)}
                placeholder="Cron（如 0 9 * * *）"
                aria-label="Cron 表达式"
                className="min-w-0 flex-1 rounded-lg border border-line bg-canvas px-2 py-1 text-xs text-ink outline-none focus:border-accent"
              />
              <select
                aria-label="错过窗口策略"
                value={schedMissedPolicy}
                onChange={(event) =>
                  setSchedMissedPolicy(event.target.value as "skip" | "run_once")
                }
                className="rounded-lg border border-line bg-canvas px-2 py-1 text-xs text-ink outline-none focus:border-accent"
              >
                <option value="skip">错过跳过</option>
                <option value="run_once">错过补跑一次</option>
              </select>
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={schedPrompt}
                onChange={(event) => setSchedPrompt(event.target.value)}
                placeholder="到期执行提示词…"
                aria-label="定时任务提示词"
                className="min-w-0 flex-1 rounded-lg border border-line bg-canvas px-2 py-1 text-xs text-ink outline-none focus:border-accent"
              />
              <button
                type="button"
                disabled={busy || !schedName.trim() || !schedCron.trim() || !schedPrompt.trim()}
                onClick={() => void handleCreateSchedule()}
                className="shrink-0 rounded-lg bg-ink px-2.5 py-1 text-xs font-medium text-canvas disabled:opacity-50"
              >
                创建
              </button>
            </div>
          </div>

          {schedules.length > 0 ? (
            <ul className="space-y-1.5 border-t border-line pt-2">
              {schedules.map((s) => {
                const occs = occurrencesBySched[s.id] ?? [];
                return (
                  <li key={s.id} className="rounded-lg bg-canvas p-2 text-[11px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-medium text-ink">
                        {s.name} · {s.cronExpr} ({s.timezone})
                      </span>
                      <div className="flex shrink-0 items-center gap-2">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleToggleSchedule(s.id, !s.enabled)}
                          className="text-secondary hover:text-ink"
                        >
                          {s.enabled ? "暂停" : "启用"}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleDeleteSchedule(s.id)}
                          className="text-secondary hover:text-ink"
                        >
                          删除
                        </button>
                      </div>
                    </div>
                    {occs.length > 0 ? (
                      <div className="mt-1 text-[10px] text-secondary">
                        最近记录：{occs[0]!.status}
                        {occs[0]!.reason ? `（${occs[0]!.reason}）` : ""}
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="text-[11px] text-secondary">暂无定时任务。</p>
          )}
        </div>
      ) : null}

      {showProviders ? (
        <div className="mt-3 space-y-2 rounded-xl border border-line bg-hover p-3 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="选择模型服务"
              value={selectedProviderId}
              onChange={(event) => {
                const next = event.target.value;
                setSelectedProviderId(next);
                if (next === DEFAULT_PROVIDER_ID) {
                  setModelId(DEFAULT_MODEL_ID);
                } else if (modelId === DEFAULT_MODEL_ID) {
                  setModelId("gpt-4o-mini");
                }
              }}
              className="min-w-0 flex-1 rounded-lg border border-line bg-canvas px-2 py-1 text-xs text-ink outline-none focus:border-accent"
            >
              {providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.displayName}
                  {!p.builtIn && !p.hasCredential ? "（未设密钥）" : ""}
                </option>
              ))}
            </select>
            {selectedProviderId !== DEFAULT_PROVIDER_ID ? (
              <input
                type="text"
                value={modelId}
                onChange={(event) => setModelId(event.target.value)}
                placeholder="模型名，如 gpt-4o-mini"
                aria-label="模型名称"
                className="w-36 rounded-lg border border-line bg-canvas px-2 py-1 text-xs text-ink outline-none focus:border-accent"
              />
            ) : null}
          </div>

          {providers.some((p) => !p.builtIn) ? (
            <ul className="space-y-1">
              {providers
                .filter((p) => !p.builtIn)
                .map((p) => (
                  <li key={p.id} className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="truncate text-secondary">
                      {p.displayName} · {p.endpoint}
                    </span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleDeleteProvider(p.id)}
                      className="shrink-0 text-secondary hover:text-ink"
                    >
                      移除
                    </button>
                  </li>
                ))}
            </ul>
          ) : null}

          <div className="grid gap-1.5 border-t border-line pt-2">
            <input
              type="text"
              value={provName}
              onChange={(event) => setProvName(event.target.value)}
              placeholder="名称（如 OpenAI / DeepSeek）"
              aria-label="模型服务名称"
              className="rounded-lg border border-line bg-canvas px-2 py-1 text-xs text-ink outline-none focus:border-accent"
            />
            <input
              type="url"
              value={provEndpoint}
              onChange={(event) => setProvEndpoint(event.target.value)}
              placeholder="HTTPS Endpoint（或本机回环 HTTP）"
              aria-label="模型服务端点"
              className="rounded-lg border border-line bg-canvas px-2 py-1 text-xs text-ink outline-none focus:border-accent"
            />
            <div className="flex gap-2">
              <input
                type="password"
                value={provApiKey}
                onChange={(event) => setProvApiKey(event.target.value)}
                placeholder="API Key（写入系统钥匙串，不落库）"
                aria-label="API 密钥"
                className="min-w-0 flex-1 rounded-lg border border-line bg-canvas px-2 py-1 text-xs text-ink outline-none focus:border-accent"
              />
              <button
                type="button"
                disabled={busy || !provName.trim() || !provEndpoint.trim()}
                onClick={() => void handleSaveProvider()}
                className="shrink-0 rounded-lg bg-ink px-2.5 py-1 text-xs font-medium text-canvas disabled:opacity-50"
              >
                保存
              </button>
            </div>
          </div>

          {botWebPerms ? (
            <div className="space-y-1.5 border-t border-line pt-2">
              <div className="text-[11px] font-medium text-secondary">
                默认 Bot 联网权限（交互式）
              </div>
              {!modelSupportsTools ? (
                <p className="text-[11px] text-secondary">
                  当前模型（
                  {selectedProviderId === DEFAULT_PROVIDER_ID
                    ? DEFAULT_MODEL_ID
                    : modelId || "未填写"}
                  ）未声明工具调用能力，网页工具在发送前自动禁用；已保存授权与纯文本对话保持不变。
                </p>
              ) : null}
              <label className="flex items-center justify-between gap-2 text-[11px] text-ink">
                <span>自动允许网页搜索（web_search）</span>
                <input
                  type="checkbox"
                  checked={botWebPerms.webSearch}
                  disabled={savingPerm !== null || !modelSupportsTools}
                  onChange={(event) =>
                    void handleToggleBotWebPerm("web_search", event.target.checked)
                  }
                  className="accent-accent"
                />
              </label>
              <label className="flex items-center justify-between gap-2 text-[11px] text-ink">
                <span>自动允许读取公开网页（fetch_content）</span>
                <input
                  type="checkbox"
                  checked={botWebPerms.fetchContent}
                  disabled={savingPerm !== null || !modelSupportsTools}
                  onChange={(event) =>
                    void handleToggleBotWebPerm("fetch_content", event.target.checked)
                  }
                  className="accent-accent"
                />
              </label>
            </div>
          ) : null}
        </div>
      ) : null}

      {errorMessage ? (
        <div
          role="alert"
          className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-line bg-hover px-3 py-2 text-xs text-ink"
        >
          <span className="truncate">{errorMessage}</span>
          <button
            type="button"
            onClick={() => void reloadList()}
            className="shrink-0 font-medium text-accent hover:underline"
          >
            重试
          </button>
        </div>
      ) : null}

      {state === "loading" ? (
        <p className="mt-3 text-xs text-secondary">正在读取本地对话…</p>
      ) : selected ? (
        <div className="mt-3 space-y-2">
          {selected.selectedPath.length === 0 ? (
            <p className="text-xs text-secondary">输入一条问题，体验本地离线持久化对话。</p>
          ) : (
            <ul className="space-y-2">
              {selected.selectedPath.map((msg) => {
                const rawText = msg.parts
                  .filter((part) => part.kind === "text")
                  .map((part) => part.content)
                  .join("");
                const body = msg.localEdit ?? rawText;
                const sibling = selected.siblings.find((s) => s.messageId === msg.id);
                const isEditingThis = editing?.messageId === msg.id;
                const failedRuns = (selected.unattachedTerminalRuns ?? []).filter(
                  (run) => run.inputMessageId === msg.id,
                );

                return (
                  <li key={msg.id} className="rounded-xl border border-line bg-hover px-3 py-2">
                    <div className="flex items-center justify-between gap-2 text-[11px] text-secondary">
                      <div className="flex items-center gap-2">
                        <span>{msg.role === "user" ? "我" : "Kipivo"}</span>
                        {msg.localEdit ? (
                          <span className="rounded bg-surface px-1.5 py-0.5 text-[10px] text-ink">
                            本地已编辑
                          </span>
                        ) : null}
                      </div>
                      {sibling && sibling.siblingIds.length > 1 ? (
                        <div className="inline-flex items-center gap-1" aria-label="版本切换">
                          <button
                            type="button"
                            disabled={busy || sibling.index <= 0}
                            aria-label="上一版本"
                            onClick={() =>
                              void handleSwitchSibling(sibling.siblingIds[sibling.index - 1]!)
                            }
                            className="rounded px-1 hover:bg-surface hover:text-ink disabled:opacity-40"
                          >
                            ‹
                          </button>
                          <span>
                            {sibling.index + 1}/{sibling.siblingIds.length}
                          </span>
                          <button
                            type="button"
                            disabled={busy || sibling.index >= sibling.siblingIds.length - 1}
                            aria-label="下一版本"
                            onClick={() =>
                              void handleSwitchSibling(sibling.siblingIds[sibling.index + 1]!)
                            }
                            className="rounded px-1 hover:bg-surface hover:text-ink disabled:opacity-40"
                          >
                            ›
                          </button>
                        </div>
                      ) : null}
                    </div>

                    {isEditingThis ? (
                      <div className="mt-2 space-y-2">
                        <textarea
                          rows={2}
                          value={editing.text}
                          onChange={(event) =>
                            setEditing((prev) =>
                              prev ? { ...prev, text: event.target.value } : null,
                            )
                          }
                          aria-label={editing.mode === "answer" ? "本地编辑回答" : "编辑问题并重发"}
                          className="w-full resize-none rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-xs text-ink outline-none focus:border-accent"
                        />
                        <div className="flex justify-end gap-2 text-[11px]">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => setEditing(null)}
                            className="rounded-md border border-line px-2 py-0.5 text-secondary hover:text-ink"
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            disabled={busy || editing.text.trim().length === 0}
                            onClick={() => void handleSaveEdit()}
                            className="rounded-md bg-ink px-2 py-0.5 font-medium text-canvas disabled:opacity-50"
                          >
                            {editing.mode === "answer" ? "保存" : "发送分支"}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <p className="mt-1 text-xs whitespace-pre-wrap text-ink">{body}</p>
                        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-secondary">
                          {msg.role === "assistant" ? (
                            <>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleCopy(msg.id, body)}
                                className="hover:text-ink disabled:opacity-50"
                              >
                                {copiedId === msg.id ? "已复制" : "复制"}
                              </button>
                              <button
                                type="button"
                                disabled={busy || Boolean(activeRunId)}
                                onClick={() => void handleRegenerate(msg.id)}
                                className="hover:text-ink disabled:opacity-50"
                              >
                                重试生成
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  setEditing({ messageId: msg.id, mode: "answer", text: body })
                                }
                                className="hover:text-ink disabled:opacity-50"
                              >
                                本地编辑
                              </button>
                              {msg.localEdit ? (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void handleClearLocalEdit(msg.id)}
                                  className="hover:text-ink disabled:opacity-50"
                                >
                                  恢复原文
                                </button>
                              ) : null}
                            </>
                          ) : msg.role === "user" ? (
                            <button
                              type="button"
                              disabled={busy || Boolean(activeRunId)}
                              onClick={() =>
                                setEditing({ messageId: msg.id, mode: "question", text: rawText })
                              }
                              className="hover:text-ink disabled:opacity-50"
                            >
                              编辑重发
                            </button>
                          ) : null}
                        </div>
                      </>
                    )}

                    {failedRuns.map((run) => (
                      <div
                        key={run.id}
                        className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-line bg-surface px-2 py-1 text-[11px] text-secondary"
                      >
                        <span>上次生成未完成（{run.errorCode ?? run.status}）</span>
                        <button
                          type="button"
                          disabled={busy || Boolean(activeRunId)}
                          onClick={() => void handleRegenerate(msg.id)}
                          className="font-medium text-accent hover:underline disabled:opacity-50"
                        >
                          重试
                        </button>
                      </div>
                    ))}
                  </li>
                );
              })}
            </ul>
          )}
          {toolTimeline.length > 0 ? (
            <ul className="space-y-2" aria-label="工具调用记录">
              {toolTimeline.map((item) => (
                <li
                  key={item.callId}
                  className="rounded-xl border border-line bg-surface px-3 py-2 text-xs"
                >
                  <div className="flex items-center justify-between gap-2 text-[11px] text-secondary">
                    <span className="font-medium text-ink">
                      {item.toolName === "web_search"
                        ? "网页搜索"
                        : item.toolName === "fetch_content"
                          ? "读取网页"
                          : item.toolName}
                    </span>
                    <span>
                      {item.status === "waiting_approval"
                        ? "等待确认"
                        : item.status === "completed"
                          ? "已完成"
                          : item.status === "denied"
                            ? "已拒绝"
                            : item.status === "blocked"
                              ? "已拦截"
                              : item.status === "failed"
                                ? "执行失败"
                                : "执行中"}
                    </span>
                  </div>
                  {item.displaySummary ? (
                    <p className="mt-1 truncate text-[11px] text-secondary">
                      {item.displaySummary}
                      {item.destination ? ` · ${item.destination}` : ""}
                    </p>
                  ) : null}
                  {item.status === "waiting_approval" ? (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={resolvingCallId === item.callId}
                        onClick={() =>
                          void handleResolveApproval(
                            item.callId,
                            "allow_once",
                            item.capability ? [item.capability] : undefined,
                          )
                        }
                        className="rounded-lg bg-ink px-2.5 py-1 text-[11px] font-medium text-canvas disabled:opacity-50"
                      >
                        仅允许此次
                      </button>
                      <button
                        type="button"
                        disabled={resolvingCallId === item.callId}
                        onClick={() =>
                          void handleResolveApproval(
                            item.callId,
                            "allow_run",
                            item.suggestedCapabilities ?? ["web_search", "fetch_content"],
                          )
                        }
                        className="rounded-lg border border-line px-2.5 py-1 text-[11px] text-ink hover:border-accent disabled:opacity-50"
                      >
                        本轮允许
                      </button>
                      <button
                        type="button"
                        disabled={resolvingCallId === item.callId}
                        onClick={() => void handleResolveApproval(item.callId, "deny")}
                        className="rounded-lg border border-line px-2.5 py-1 text-[11px] text-secondary hover:text-ink disabled:opacity-50"
                      >
                        拒绝
                      </button>
                    </div>
                  ) : null}
                  {item.sources && item.sources.length > 0 ? (
                    <ul className="mt-1.5 space-y-0.5 text-[11px]">
                      {item.sources.map((src) => (
                        <li key={src.id} className="truncate text-accent">
                          <a
                            href={src.url}
                            target="_blank"
                            rel="noreferrer noopener"
                            className="hover:underline"
                          >
                            {src.title}
                          </a>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            <label className="cursor-pointer rounded-lg border border-line px-2 py-0.5 text-[11px] text-secondary hover:text-ink">
              + 文本附件
              <input
                type="file"
                accept=".txt,.md,.json,.csv,.ts,.tsx,.go,.py,.js"
                disabled={busy}
                onChange={(event) => void handleAttachFile(event)}
                className="hidden"
              />
            </label>
            {attachments.map((att) => (
              <span
                key={att.id}
                className="inline-flex items-center gap-1 rounded-lg border border-line bg-hover px-2 py-0.5 text-[11px] text-ink"
              >
                <span className="max-w-32 truncate">{att.name}</span>
                <button
                  type="button"
                  disabled={busy}
                  aria-label={`移除附件 ${att.name}`}
                  onClick={() => void handleDeleteAttachment(att.id)}
                  className="text-secondary hover:text-ink"
                >
                  ×
                </button>
              </span>
            ))}
          </div>
          <div className="flex items-end gap-2 pt-1">
            <textarea
              rows={2}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void handleSend();
                }
              }}
              placeholder="输入消息…（Enter 发送，Shift+Enter 换行）"
              aria-label="消息输入框"
              className="min-w-0 flex-1 resize-none rounded-xl border border-line bg-canvas px-3 py-2 text-xs text-ink outline-none focus:border-accent"
            />
            {activeRunId ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleCancel()}
                className="shrink-0 rounded-xl border border-line bg-hover px-3 py-2 text-xs font-medium text-ink hover:border-accent disabled:opacity-50"
              >
                停止
              </button>
            ) : (
              <button
                type="button"
                disabled={busy || draft.trim().length === 0}
                onClick={() => void handleSend()}
                className="shrink-0 rounded-xl bg-ink px-3 py-2 text-xs font-medium text-canvas hover:opacity-90 disabled:opacity-50"
              >
                发送
              </button>
            )}
          </div>
        </div>
      ) : items.length === 0 ? (
        <p className="mt-3 text-xs text-secondary">暂无本地对话，点击“新建对话”开始。</p>
      ) : (
        <div className="mt-3 space-y-2">
          <div className="flex gap-2">
            <input
              type="search"
              value={searchQuery}
              onChange={(event) => {
                setSearchQuery(event.target.value);
                if (!event.target.value.trim()) setSearchHits(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void handleSearch();
                }
              }}
              placeholder="离线全文搜索历史消息…"
              aria-label="搜索本地消息"
              className="min-w-0 flex-1 rounded-lg border border-line bg-canvas px-2.5 py-1 text-xs text-ink outline-none focus:border-accent"
            />
            <button
              type="button"
              onClick={() => void handleSearch()}
              className="shrink-0 rounded-lg border border-line px-2.5 py-1 text-xs text-secondary hover:text-ink"
            >
              搜索
            </button>
          </div>
          {searchHits !== null ? (
            searchHits.length === 0 ? (
              <p className="text-xs text-secondary">未找到匹配的历史消息。</p>
            ) : (
              <ul className="divide-y divide-line rounded-xl border border-line bg-hover px-2.5">
                {searchHits.map((hit) => (
                  <li key={hit.messageId} className="py-2">
                    <button
                      type="button"
                      onClick={() => {
                        setSearchHits(null);
                        void handleOpen(hit.conversationId);
                      }}
                      className="block w-full text-left"
                    >
                      <div className="text-[11px] font-medium text-ink">
                        {hit.conversationTitle || "未命名对话"}
                      </div>
                      <p className="mt-0.5 truncate text-[11px] text-secondary">{hit.snippet}</p>
                    </button>
                  </li>
                ))}
              </ul>
            )
          ) : null}
          <ul className="divide-y divide-line">
            {items.map((item) => (
              <li key={item.id} className="flex items-center justify-between gap-2 py-2 first:pt-0">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleOpen(item.id)}
                  className="min-w-0 flex-1 truncate text-left text-xs font-medium text-ink hover:text-accent"
                >
                  {item.title || "未命名对话"}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleDelete(item.id)}
                  className="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-secondary hover:bg-hover hover:text-ink"
                >
                  删除
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
