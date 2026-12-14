import { BotDraftPersistence } from "./use-bot-draft";
import { BotAssistantPane } from "../assistant/bot-assistant";
import { BotActions } from "./bot-library";
import { BotUsagePane } from "./bot-usage";
import { BotMcpPane } from "./bot-mcp";
import { BotSkillsPane } from "./bot-skills";
import { BotKnowledgePane } from "./bot-knowledge";
import { BotAutomationsPane } from "./bot-automations";
import { BotJobsPane } from "./bot-jobs";

import { BotBrowser, BotEditor, BotFolders, botField as field } from "./bot-settings";
import { BotPlansPane } from "./bot-plans";
import { Alert, Avatar, Badge, Button, Select } from "@kipivo/ui/web";
import { useEffect, useState } from "react";
import { BotMemoriesPanel } from "./bot-memories";
import { BotSidebar } from "./bot-sidebar";
import { BotMessages } from "./bot-messages";
import { BotChatFooter } from "./bot-chat-footer";

import { useBotPane, type BotPaneProps } from "./use-bot-pane";
export function BotPane(props: BotPaneProps) {
  const state = useBotPane(props);
  const {
    error,
    t,
    creating,
    rpc,
    profiles,
    busy,
    perform,
    save,
    onSettings,
    bot,
    changed,
    tab,
    updateBot,
    onRun,
    threads,
    thread,
    goalId,
    bots,
    load,
    scope,
    userId,
    browserUrl,
    hasDraft,
    persistence,
    pane,
    attachments,
    proposal,
    destination,
    assistantEvent,
    follow,
    reportActions,
    included,
    sidebar,
    conversation,
    composer,
  } = state;
  const {
    setCreating,
    setGoalId,
    setBrowserUrl,
    setAssistantEvent,
    setTab,
    setError,
    setDraft,
    setProjectIds,
    setSearch,
    setSmart,
  } = pane;

  const [sidebarOpen, setSidebarOpen] = useState(true);
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.isComposing || event.altKey || !(event.metaKey || event.ctrlKey)) return;
      if (document.querySelector("dialog[open]")) return;
      const key = event.key.toLowerCase();
      if (key === "b" && !event.shiftKey && bot && !bot.disabled && !creating) {
        event.preventDefault();
        setSidebarOpen((open) => !open);
      } else if (
        key === "n" &&
        !event.shiftKey &&
        !busy &&
        bot &&
        !bot.disabled &&
        !creating &&
        sidebar
      ) {
        event.preventDefault();
        sidebar.switchTo(bot, threads);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [busy, bot, creating, sidebar, threads]);

  const tools = [
    { value: "edit", label: t("bot.edit") },
    { value: "plans", label: t("bot.plans") },
    { value: "automations", label: t("bot.automations") },
    { value: "jobs", label: t("library.jobs") },
    { value: "browser", label: t("bot.browser") },
    { value: "skillCenter", label: t("bot.skillCenter") },
    { value: "usage", label: t("bot.usage") },
    { value: "mcp", label: t("tools.piTitle") },
    { value: "memory", label: t("bot.memory") },
  ] as const;
  function openTab(item: typeof tab) {
    setGoalId(undefined);
    setBrowserUrl("");
    setAssistantEvent(undefined);
    setTab(item);
    setError(undefined);
  }

  const showSidebar = sidebarOpen || creating || !bot || bot.disabled;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden bg-background">
      <BotDraftPersistence {...persistence} />
      {showSidebar && <BotSidebar {...sidebar} />}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        {error && error !== "assistant.ops.stale" && (
          <div className="px-5 pt-3">
            <Alert tone="error" className="text-xs">
              {t(error)}
            </Alert>
          </div>
        )}
        {creating ? (
          <BotEditor
            rpc={rpc}
            profiles={profiles}
            busy={busy}
            onSave={(config) => void perform(() => save(config))}
            onSettings={onSettings}
            onCancel={bot ? () => setCreating(false) : undefined}
          />
        ) : bot?.disabled ? (
          <BotActions
            key={bot.id}
            bot={bot}
            rpc={rpc}
            busy={busy}
            perform={perform}
            onChanged={changed}
          />
        ) : bot ? (
          <>
            <div className="shrink-0 border-b border-border bg-card/85 px-4 py-2 backdrop-blur-xs">
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  className="size-7 shrink-0 p-0 text-muted-foreground hover:text-foreground"
                  aria-label={t("desktop.toggleSidebar")}
                  aria-expanded={sidebarOpen}
                  title={`${t("desktop.toggleSidebar")} (${typeof navigator !== "undefined" && navigator.platform.includes("Mac") ? "⌘B" : "Ctrl+B"})`}
                  onClick={() => setSidebarOpen((open) => !open)}
                >
                  <svg
                    aria-hidden="true"
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <rect x="3" y="4" width="18" height="16" rx="2" />
                    <path d="M9 4v16" />
                  </svg>
                </Button>
                <div className="mr-auto flex min-w-0 basis-28 flex-1 items-center gap-2.5 pr-2">
                  {bot.avatar ? (
                    <span
                      aria-hidden="true"
                      className="grid size-7 shrink-0 place-items-center rounded-lg bg-muted text-sm"
                    >
                      {bot.avatar}
                    </span>
                  ) : (
                    <Avatar
                      aria-hidden="true"
                      kind="agent"
                      seed={bot.id}
                      name={bot.name}
                      size={24}
                    />
                  )}
                  <div className="min-w-0">
                    <strong className="block truncate text-sm font-semibold" title={bot.name}>
                      {bot.name}
                    </strong>
                  </div>
                  <Badge size="sm" tone="neutral" className="hidden sm:inline-flex">
                    {bot.modelProfile}
                  </Badge>
                </div>
                <div className="flex items-center gap-0.5 rounded-lg border border-border/70 bg-muted/65 p-0.5">
                  {(["chat", "folders", "knowledge", "assistant"] as const).map((item) => {
                    const active = tab === item;
                    return (
                      <Button
                        key={item}
                        size="sm"
                        variant="ghost"
                        className={
                          active
                            ? "h-7 bg-card px-2.5 text-foreground shadow-xs hover:bg-card"
                            : "h-7 px-2.5 text-muted-foreground hover:text-foreground"
                        }
                        aria-pressed={active}
                        disabled={busy}
                        onClick={() => openTab(item)}
                      >
                        {t(item === "assistant" ? "assistant.title" : `bot.${item}`)}
                        {item === "folders" && ` (${bot.folders.length})`}
                      </Button>
                    );
                  })}
                </div>
                <Select
                  size="sm"
                  aria-label={t("studio.moreTools")}
                  placeholder={t("studio.moreTools")}
                  className="w-32"
                  disabled={busy}
                  options={[...tools]}
                  value={tools.find((item) => item.value === tab)?.value ?? null}
                  onChange={(value) => {
                    const item = tools.find((tool) => tool.value === value);
                    if (item) openTab(item.value);
                  }}
                />
              </div>
            </div>
            {tab === "edit" ? (
              <div className="min-h-0 flex-1 overflow-auto">
                <BotActions
                  key={bot.id}
                  bot={bot}
                  rpc={rpc}
                  busy={busy}
                  perform={perform}
                  onChanged={changed}
                />
                <BotEditor
                  rpc={rpc}
                  bot={bot}
                  profiles={profiles}
                  busy={busy}
                  onSave={(config) => void perform(() => save(config))}
                  onSettings={onSettings}
                  onCancel={() => setTab("chat")}
                />
              </div>
            ) : tab === "usage" ? (
              <BotUsagePane userId={userId} key={bot.id} bot={bot} rpc={rpc} />
            ) : tab === "mcp" ? (
              <BotMcpPane key={bot.id} bot={bot} rpc={rpc} />
            ) : tab === "skillCenter" ? (
              <BotSkillsPane
                key={bot.id}
                rpc={rpc}
                bot={bot}
                busy={busy}
                perform={perform}
                onChange={updateBot}
                onRun={onRun}
                onMemory={() => setTab("memory")}
                onAutomations={() => setTab("automations")}
              />
            ) : tab === "knowledge" ? (
              <BotKnowledgePane bot={bot} rpc={rpc} key={bot.id} />
            ) : tab === "automations" ? (
              <BotAutomationsPane
                bot={bot}
                rpc={rpc}
                key={bot.id}
                threads={threads}
                threadId={thread}
                onRun={onRun}
              />
            ) : tab === "jobs" ? (
              <BotJobsPane
                initialJobId={goalId}
                key={bot.id}
                rpc={rpc}
                bot={bot}
                threadId={thread}
                onRun={onRun}
                onOpen={(id: string, threadId: string) =>
                  void perform(async () => {
                    const dest = bots.find((item) => item.id === id);
                    if (!dest || dest.disabled) throw new Error("BOT_DISABLED");
                    await load(dest, threadId);
                  })
                }
              />
            ) : tab === "folders" ? (
              <BotFolders bot={bot} rpc={rpc} busy={busy} perform={perform} onChange={updateBot} />
            ) : tab === "memory" ? (
              <div className="mx-auto w-full max-w-xl space-y-6 overflow-auto p-6">
                <form
                  className="space-y-3 rounded-panel border border-border bg-card p-5 text-sm shadow-xs"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const memory = String(new FormData(event.currentTarget).get("memory") ?? "");
                    void perform(async () => {
                      updateBot(await rpc.bots.remember({ ...scope, memory }));
                      setTab("chat");
                    });
                  }}
                >
                  <h2 className="text-base font-semibold tracking-tight">{t("bot.memory")}</h2>
                  <label className="block space-y-1.5">
                    <span className="text-xs text-muted-foreground">{t("bot.remember")}</span>
                    <textarea
                      rows={3}
                      name="memory"
                      className={field}
                      maxLength={4000}
                      defaultValue={bot.memory}
                    />
                  </label>
                  <Button type="submit" size="sm" disabled={busy}>
                    {t("bot.save")}
                  </Button>
                </form>
                <BotMemoriesPanel key={bot.id} rpc={rpc} bot={bot} busy={busy} perform={perform} />
              </div>
            ) : tab === "browser" ? (
              <BotBrowser
                key={bot.id}
                userId={userId}
                botId={bot.id}
                initialUrl={browserUrl}
                onExcerpt={
                  !hasDraft && !attachments.length && !proposal
                    ? (text) => {
                        setDraft(t("preview.fromBrowser") + "\n" + text);
                        setProjectIds([]);
                        setSearch("");
                        setSmart(false);
                        setTab("chat");
                      }
                    : undefined
                }
              />
            ) : tab === "assistant" ? (
              <BotAssistantPane
                key={bot.id}
                bot={bot}
                rpc={rpc}
                focus={destination?.botId === bot.id ? assistantEvent : undefined}
                run={onRun}
                open={(id) => void perform(() => load(bot, id, {}))}
                job={(id) => {
                  setGoalId(id);
                  setTab("jobs");
                }}
                draft={
                  !busy && !hasDraft && !follow.text && !attachments.length && !proposal
                    ? (value, threadId, projectId) =>
                        void perform(() => load(bot, threadId, { draft: value, projectId }))
                    : undefined
                }
              />
            ) : tab === "plans" ? (
              <BotPlansPane
                key={bot.id}
                {...reportActions}
                bot={bot}
                projectId={included.length === 1 ? included[0]?.id : undefined}
              />
            ) : (
              <>
                {conversation && <BotMessages {...conversation} />}
                {composer && <BotChatFooter {...composer} />}
              </>
            )}
          </>
        ) : busy ? (
          <p role="status" className="m-auto text-sm text-muted-foreground">
            {t("bot.syncing")}
          </p>
        ) : null}
      </div>
    </div>
  );
}
