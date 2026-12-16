import { useEffect, useMemo, useRef, useState } from "react";
import { AuthView } from "../auth/auth-view";
import {
  CalendarClock,
  Check,
  ChevronDown,
  Download,
  PanelLeft,
  Pin,
  PinOff,
  Search,
  Settings2,
} from "lucide-react";
import { KipivoIcon } from "@kipivo/ui";
import { Bots, Schedules, events, type BotView } from "../../mygo.gen";
import { DesktopVersion } from "../home/desktop-version";
import { isAddressed } from "./conversation-address";
import { PartnerPicker } from "../bots/partner-picker";
import { BotPanel } from "../bots/bot-panel";
import { Integrations } from "../skills/skills-panel";
import { SchedulePanel } from "../schedules/schedule-panel";
import { ProviderPanel } from "../providers/provider-panel";
import { useModels } from "../providers/useModels";
import { SettingsDialog } from "../settings/settings-dialog";
import { WorkspaceSettingsDialog, type SettingsTab } from "../settings/workspace-settings-dialog";
import { ConversationSidebar } from "../conversations/conversation-sidebar";
import { SearchDialog } from "../conversations/search-dialog";
import { createMyGoConversationClient, type ConversationClient } from "./bridge";
import {
  downloadMarkdownFile,
  formatConversationMarkdown,
  sanitizeExportFilename,
} from "./export-markdown";
import { useConversation } from "./useConversation";
import { useWorkspaceShortcuts } from "./useWorkspaceShortcuts";
import { ApprovalPicker } from "./approval-picker";
import { TaskPanel } from "./task-panel";
import { ContextPreview } from "./context-preview";
import { MessageHistory } from "./message-history";
import { MessageComposer } from "./message-composer";

export function LocalConversationsPanel({
  client,
  workspaceId,
}: {
  client?: ConversationClient;
  workspaceId: string;
}) {
  const gateway = useMemo(() => client ?? createMyGoConversationClient(), [client]);
  const [panel, setPanel] = useState<SettingsTab | "对话" | "首次配置" | "搜索" | null>(null);
  const [contextVersion, setContextVersion] = useState(0);
  const [exported, setExported] = useState(false);
  const exportTimerRef = useRef<number | null>(null);
  const [focusId, setFocusId] = useState("");
  const [bots, setBots] = useState<BotView[]>([]);
  const [botId, setBotId] = useState("");
  const currentBot = bots.find((b) => b.id === botId) ?? bots[0];
  const model = useModels(currentBot?.defaultModelRef ?? "", workspaceId);
  function chooseBot(id: string) {
    if (id !== currentBot?.id) model.reset();
    setBotId(id);
  }
  const chat = useConversation(
    gateway,
    currentBot?.id ?? "",
    chooseBot,
    model.selectedProviderId,
    model.effectiveModel,
  );
  const { selected, cleanup, busy, activeRunId } = chat;
  const selectedProvider = model.providers.find((p) => p.id === model.selectedProviderId);
  const modelReady =
    !!(selectedProvider?.builtIn || selectedProvider?.hasCredential) && !!model.effectiveModel;
  useEffect(() => {
    let active = true;
    void Bots.listBots().then(
      (list) => {
        if (active) setBots(list ?? []);
      },
      () => {},
    );
    const focus = () =>
      void Schedules.takeFocus().then(
        (id) => {
          if (active && id) {
            setFocusId(id);
            setPanel("定时");
          }
        },
        () => {},
      );
    const off = events.scheduleFocus.on(focus);
    focus();
    return () => {
      active = false;
      off();
    };
  }, []);
  const guide =
    !selected &&
    chat.state === "ready" &&
    !chat.items.length &&
    (!modelReady || selectedProvider?.builtIn);
  const sidebar = (
    <ConversationSidebar
      key={currentBot?.id ?? ""}
      items={chat.items}
      botId={currentBot?.id ?? ""}
      selectedId={selected?.id}
      busy={busy}
      create={() => {
        setPanel(null);
        void chat.handleCreate();
      }}
      handleOpen={(id) => {
        setPanel(null);
        void chat.handleOpen(id);
      }}
      handleDelete={chat.handleDelete}
      handleRename={chat.handleRename}
      handleTogglePin={chat.handleTogglePin}
      handleBulkDelete={chat.handleBulkDelete}
    />
  );
  const close = () => {
    if (panel === "首次配置") model.reset();
    setPanel(null);
    setFocusId("");
  };
  useEffect(() => {
    return () => {
      if (exportTimerRef.current !== null) {
        window.clearTimeout(exportTimerRef.current);
      }
    };
  }, []);
  useWorkspaceShortcuts({
    onSearch: () => setPanel((prev) => (prev === "搜索" ? null : "搜索")),
    onNewConversation: () => {
      if (busy) return;
      setPanel(null);
      void chat.handleCreate();
    },
    onOpenSettings: () => setPanel((prev) => (prev === "模型" ? null : "模型")),
  });
  function handleExportMarkdown() {
    if (!selected) return;
    const markdown = formatConversationMarkdown(selected, {
      botName: bots.find((b) => b.id === selected.botId)?.name ?? currentBot?.name,
      toolTimeline: chat.toolTimeline,
    });
    downloadMarkdownFile(sanitizeExportFilename(selected.title), markdown);
    setExported(true);
    if (exportTimerRef.current !== null) {
      window.clearTimeout(exportTimerRef.current);
    }
    exportTimerRef.current = window.setTimeout(() => {
      setExported(false);
      exportTimerRef.current = null;
    }, 1800);
  }
  return (
    <section
      aria-label="本地对话"
      className="fixed inset-x-0 top-12 bottom-0 flex min-h-0 border-t border-line bg-surface text-left text-ink"
    >
      <aside className="hidden w-[clamp(200px,23vw,290px)] shrink-0 flex-col border-r border-line bg-canvas md:flex">
        {sidebar}
        <div className="flex items-center gap-2 border-t border-line px-4 py-3 text-xs text-secondary">
          <KipivoIcon size={22} />
          <span className="truncate">
            Kipivo
            <br />
            <DesktopVersion />
          </span>
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex min-h-12 items-center gap-1 border-b border-line px-3 text-xs text-secondary [&_button]:flex [&_button]:items-center [&_button]:gap-1 [&_button]:rounded-lg [&_button]:px-2 [&_button]:py-1.5 [&_button:hover]:bg-hover">
          <button
            type="button"
            aria-label="打开会话列表"
            className="md:!hidden"
            onClick={() => setPanel("对话")}
          >
            <PanelLeft size={16} />
          </button>
          <h2 className="min-w-0 flex-1 truncate text-sm font-medium text-ink">
            {selected?.title || "本地对话"}
          </h2>
          {selected && (
            <>
              <button
                type="button"
                disabled={busy}
                title={selected.pinnedAt ? "取消置顶" : "置顶对话"}
                aria-label={selected.pinnedAt ? "取消置顶" : "置顶对话"}
                onClick={() => void chat.handleTogglePin(selected.id, !selected.pinnedAt)}
              >
                {selected.pinnedAt ? <PinOff size={14} /> : <Pin size={14} />}
                <span className="hidden min-[940px]:inline">
                  {selected.pinnedAt ? "取消置顶" : "置顶"}
                </span>
              </button>
              <button
                type="button"
                aria-label="复制会话 ID"
                title={
                  chat.copiedId === selected.id ? "已复制会话 ID" : "复制会话 ID · " + selected.id
                }
                onClick={() => void chat.handleCopy(selected.id, selected.id)}
              >
                {chat.copiedId === selected.id ? (
                  <Check size={14} />
                ) : (
                  <span className="font-mono">ID</span>
                )}
              </button>
              <button
                type="button"
                title="导出为 Markdown"
                aria-label="导出为 Markdown"
                onClick={handleExportMarkdown}
              >
                {exported ? <Check size={14} /> : <Download size={14} />}
                <span className="hidden min-[940px]:inline">{exported ? "已导出" : "导出"}</span>
              </button>
              <button className="whitespace-nowrap" disabled={busy} onClick={chat.leave}>
                返回列表
              </button>
            </>
          )}
          <button
            type="button"
            title="全局搜索 (⌘K)"
            aria-label="全局搜索"
            onClick={() => setPanel("搜索")}
          >
            <Search size={14} />
            <span className="hidden sm:inline">搜索</span>
            <kbd className="hidden rounded border border-line px-1 text-[10px] text-secondary sm:inline">
              ⌘K
            </kbd>
          </button>
          {currentBot && (
            <button disabled={busy} className="max-w-32" onClick={() => setPanel("Bot")}>
              <span className="truncate">Bot · {currentBot.name}</span>
            </button>
          )}
          <button aria-label="定时" title="定时" onClick={() => setPanel("定时")}>
            <CalendarClock size={14} />
            <span className="hidden min-[940px]:inline">定时</span>
          </button>
          <button aria-label="模型" title="模型" onClick={() => setPanel("模型")}>
            <Settings2 size={14} />
            <span className="hidden min-[940px]:inline">模型</span>
          </button>
          <button className="whitespace-nowrap hover:text-accent" onClick={() => setPanel("账号")}>
            账号设置
          </button>
        </header>
        {cleanup.count !== 0 && (
          <output className="flex justify-between bg-hover px-4 py-2 text-xs">
            {cleanup.count === null
              ? "本机文件清理状态未知"
              : "本机仍有 " + cleanup.count + " 份附件副本待清理"}
            <button
              className="text-accent"
              disabled={cleanup.retrying}
              onClick={() => void cleanup.retry()}
            >
              重试清理
            </button>
          </output>
        )}
        {chat.errorMessage && (
          <p role="alert" className="px-4 py-2 text-xs text-accent">
            {chat.errorMessage}{" "}
            <button
              disabled={busy}
              onClick={() => void (selected ? chat.handleOpen(selected.id) : chat.reloadList())}
            >
              刷新
            </button>
          </p>
        )}
        {!selected ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-auto p-5">
            <KipivoIcon size={64} />
            <h1 className="text-2xl font-semibold tracking-tight">Kipivo</h1>
            {guide ? (
              <div className="flex max-w-sm flex-col items-center gap-3 text-center">
                <p className="text-sm text-secondary">连接你的模型服务，开始第一段对话。</p>
                <button
                  type="button"
                  className="rounded-full bg-ink px-5 py-2.5 text-sm font-medium text-canvas"
                  onClick={() => setPanel("首次配置")}
                >
                  配置模型服务
                </button>
                {selectedProvider?.builtIn && (
                  <button
                    type="button"
                    disabled={busy}
                    className="text-xs text-secondary hover:text-ink"
                    onClick={() => void chat.handleCreate()}
                  >
                    先体验离线演示
                  </button>
                )}
              </div>
            ) : (
              <>
                <p className="text-xs text-secondary">
                  {chat.state === "loading"
                    ? "读取本地对话中…"
                    : (currentBot?.name ?? "本地对话") + " · " + model.effectiveModel}
                </p>
                <button
                  disabled={busy}
                  type="button"
                  className="rounded-full bg-ink px-5 py-2.5 text-sm text-canvas"
                  onClick={() => void chat.handleCreate()}
                >
                  开始新对话
                </button>
              </>
            )}
            <button className="text-xs text-secondary md:hidden" onClick={() => setPanel("对话")}>
              查看历史对话
            </button>
          </div>
        ) : (
          <>
            <TaskPanel
              key={JSON.stringify([
                selected.id,
                selected.selectionRevision,
                activeRunId,
                model.selectedProviderId,
                model.effectiveModel,
              ])}
              id={selected.id}
              botId={selected.botId}
              revision={selected.selectionRevision}
              active={!!activeRunId}
              model={
                modelReady && selectedProvider && !selectedProvider.builtIn
                  ? { providerId: selectedProvider.id, modelId: model.effectiveModel }
                  : undefined
              }
              providers={model.providers}
              draftText={chat.currentDraft}
              runWork={chat.handleWork}
              nextBudget={chat.nextBudget}
              setNextBudget={chat.setNextBudget}
              changed={() => setContextVersion((v) => v + 1)}
            />
            <MessageHistory
              botName={currentBot?.name}
              chat={chat}
              selected={selected}
              providers={model.providers}
              selection={{ providerId: model.selectedProviderId, modelId: model.effectiveModel }}
            />
            <div className="relative mx-auto mb-3 w-[calc(100%-1.5rem)] max-w-3xl rounded-2xl border border-line bg-surface px-3 pt-1 pb-2 shadow-picker focus-within:border-secondary">
              {chat.nextBudget != null && (
                <button
                  className="py-1 text-xs text-secondary hover:text-ink"
                  type="button"
                  disabled={busy}
                  onClick={() => chat.setNextBudget(undefined)}
                  aria-label="移除下一次发送的预算"
                >
                  下次发送预算 · {chat.nextBudget} Token ×
                </button>
              )}
              <MessageComposer
                key={selected.id}
                intentModel={
                  modelReady && selectedProvider && !selectedProvider.builtIn
                    ? {
                        providerId: selectedProvider.id,
                        modelId: model.effectiveModel,
                      }
                    : undefined
                }
                bots={bots}
                conversations={chat.items}
                current={selected.id}
                bot={currentBot?.id ?? ""}
                draft={chat.currentDraft}
                busy={busy || (!activeRunId && !modelReady)}
                activeRunId={activeRunId}
                attachments={chat.attachments}
                onDraftChange={chat.changeDraft}
                onSend={chat.handleSend}
                onCancel={chat.handleCancel}
                onAttachFile={chat.handleAttachFile}
                onDeleteAttachment={chat.handleDeleteAttachment}
                controls={
                  <div className="flex items-center gap-1 text-xs text-secondary">
                    {isAddressed(chat.currentDraft) ? (
                      <span className="truncate px-1 text-secondary">发送前将确认接收方和内容</span>
                    ) : (
                      <>
                        <PartnerPicker
                          partners={bots.filter((b) => currentBot?.partnerIds?.includes(b.id))}
                          supported={!!model.currentModel?.capabilities.toolCalls}
                          disabled={busy || !!activeRunId}
                          insert={(line) =>
                            chat.changeDraft(
                              chat.currentDraft ? chat.currentDraft + "\n" + line : line + "\n",
                            )
                          }
                        />
                        <ApprovalPicker
                          scope={chat.webScope}
                          autoSearch={!!currentBot?.webSearch}
                          autoFetch={!!currentBot?.fetchContent}
                          supported={!!model.currentModel?.capabilities.toolCalls}
                          disabled={
                            !!activeRunId || busy || !model.currentModel?.capabilities.toolCalls
                          }
                          setScope={chat.setWebScope}
                        />
                        <ContextPreview
                          key={JSON.stringify([
                            selected.id,
                            selected.selectionRevision,
                            model.selectedProviderId,
                            model.effectiveModel,
                            chat.attachments.length,
                            chat.draftVersion,
                            contextVersion,
                            currentBot?.revision,
                            panel,
                          ])}
                          id={selected.id}
                          providerId={model.selectedProviderId}
                          modelId={model.effectiveModel}
                          draft={chat.currentDraft}
                        />
                      </>
                    )}
                    <button
                      className="ml-auto flex min-w-0 items-center gap-1 rounded-full px-2 py-1 hover:bg-hover"
                      onClick={() => setPanel("模型")}
                    >
                      <span className="truncate">
                        {modelReady
                          ? selectedProvider?.builtIn
                            ? "离线演示 · " + model.effectiveModel
                            : model.effectiveModel
                          : "请配置模型"}
                      </span>
                      <ChevronDown size={14} />
                    </button>
                  </div>
                }
              />
            </div>
          </>
        )}
      </div>
      {panel === "搜索" && (
        <SearchDialog
          bots={bots}
          currentBotId={currentBot?.id ?? ""}
          recentItems={chat.items}
          onSelectConversation={(id) => {
            void chat.handleOpen(id);
          }}
          onClose={close}
        />
      )}
      {(panel === "账号" ||
        panel === "偏好" ||
        panel === "模型" ||
        panel === "Bot" ||
        panel === "联网" ||
        panel === "技能" ||
        panel === "插件" ||
        panel === "MCP" ||
        panel === "定时" ||
        panel === "关于") && (
        <WorkspaceSettingsDialog
          tab={panel}
          onSelectTab={(next) => setPanel(next)}
          onClose={close}
          renderAccount={() => <AuthView embedded onBack={close} />}
          renderProviders={() => <ProviderPanel {...model} />}
          renderBots={() =>
            currentBot ? (
              <BotPanel
                key={currentBot.id}
                currentBot={currentBot}
                bots={bots}
                setBots={setBots}
                setSelectedBotId={(id) => {
                  if (id !== botId) {
                    chat.leave();
                    chooseBot(id);
                  }
                }}
                model={model.selectedProviderId + ":" + model.effectiveModel}
              />
            ) : null
          }
          renderIntegrations={(kind) => (
            <Integrations bots={bots} current={currentBot?.id ?? ""} kind={kind} />
          )}
          renderSchedules={() => (
            <SchedulePanel
              key={currentBot?.id}
              openResult={async (id, message) => {
                if (await chat.handleOpen(id, message)) {
                  close();
                  return true;
                }
                return false;
              }}
              focusId={focusId}
              selectedBotId={currentBot?.id ?? ""}
              selectedProviderId={model.selectedProviderId}
              modelId={model.effectiveModel}
            />
          )}
        />
      )}
      {(panel === "对话" || panel === "首次配置") && (
        <SettingsDialog title={panel === "对话" ? "历史对话" : "配置模型服务"} close={close}>
          {panel === "对话" && sidebar}
          {panel === "首次配置" && (
            <ProviderPanel
              {...model}
              onStart={() => {
                setPanel(null);
                void chat.handleCreate();
              }}
            />
          )}
        </SettingsDialog>
      )}
    </section>
  );
}
