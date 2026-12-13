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
import { Button, Select } from "@kipivo/ui/web";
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
    profile,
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

  const tools = [
    { value: "plans", label: t("bot.plans") },
    { value: "automations", label: t("bot.automations") },
    { value: "jobs", label: t("library.jobs") },
    { value: "browser", label: t("bot.browser") },
    { value: "skillCenter", label: t("bot.skillCenter") },
    { value: "usage", label: t("bot.usage") },
    { value: "mcp", label: t("tools.mcp") },
    { value: "memory", label: t("bot.memory") },
  ] as const;
  function openTab(item: typeof tab) {
    setGoalId(undefined);
    setBrowserUrl("");
    setAssistantEvent(undefined);
    setTab(item);
    setError(undefined);
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden rounded-lg border border-border bg-card">
      <BotDraftPersistence {...persistence} />
      <BotSidebar {...sidebar} />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {error && error !== "assistant.ops.stale" && (
          <p role="alert" className="px-5 pt-3 text-xs text-destructive">
            {t(error)}
          </p>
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
            <div className="@container shrink-0 border-b border-border px-4 py-2">
              <div className="flex flex-wrap items-center gap-1">
                <div className="mr-auto min-w-0 basis-20 flex-1 pr-2">
                  <strong className="block truncate text-sm" title={bot.name}>
                    {bot.avatar} {bot.name}
                  </strong>
                  <span
                    className="hidden truncate text-xs text-muted-foreground @3xl:block"
                    title={profile?.baseUrl ?? profile?.provider}
                  >
                    {t("studio.defaultModel")} · {bot.modelProfile}
                  </span>
                </div>
                {(["chat", "folders", "knowledge", "assistant", "edit"] as const).map((item) => (
                  <Button
                    key={item}
                    size="sm"
                    variant={tab === item ? "secondary" : "ghost"}
                    aria-pressed={tab === item}
                    disabled={busy}
                    onClick={() => openTab(item)}
                  >
                    {t(item === "assistant" ? "assistant.title" : `bot.${item}`)}
                    {item === "folders" && ` (${bot.folders.length})`}
                  </Button>
                ))}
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
              <>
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
              </>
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
              <div className="mx-auto w-full max-w-xl space-y-5 overflow-auto p-6">
                <form
                  className="space-y-3 text-sm"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const memory = String(new FormData(event.currentTarget).get("memory") ?? "");
                    void perform(async () => {
                      updateBot(await rpc.bots.remember({ ...scope, memory }));
                      setTab("chat");
                    });
                  }}
                >
                  <h2 className="text-lg font-semibold">{t("bot.memory")}</h2>
                  <label className="space-y-2">
                    <span>{t("bot.remember")}</span>
                    <textarea
                      rows={3}
                      name="memory"
                      className={field}
                      maxLength={4000}
                      defaultValue={bot.memory}
                    />
                  </label>
                  <Button type="submit" disabled={busy}>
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
          <p role="status" className="m-auto text-sm">
            {t("bot.syncing")}
          </p>
        ) : null}
      </div>
    </div>
  );
}
