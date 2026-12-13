import { useFallback, FallbackPicker, FallbackNotice, RetryReply } from "./bot-fallback";
import { useStore } from "zustand";
import { saveChatDraft } from "../../lib/bot-drafts";
import type { BotQuestion } from "@kipivo/protocol/domain";
import { useTranslations } from "@kipivo/i18n/desktop";
import { BotTaskConfirmation } from "./bot-task-confirmation";
import { ContextPreview } from "./bot-context-preview";
import { BotConsult, UsageLine } from "./bot-consult";
import { BotComposer, FollowUpEditor } from "./bot-chat-controls";
import { BotChatModel } from "./bot-chat-model";
import { BotThreadSummary } from "./bot-usage";
import { BotAttachments } from "./bot-attachments";

import { botField as field } from "./bot-settings";
import { Button } from "@kipivo/ui/web";
import type { BotPaneState } from "./use-bot-pane";

export function BotChatFooter({
  pane,
  controls: { perform, busy, rpc, onRefresh },
  proposal,
  bot,
  profile,
  onRun,
  projectIds,
  included,
  search,
  smart,
  attachments,
  models,
  selection,
  composer,
  scope,
  thread,
  chat,
  delivery,
  turns,
  retry,
  pending,
  follow,
  mounted,
  focusOnOpen,
  draftKey,
  error,
  onSettings,
}: NonNullable<BotPaneState["composer"]>) {
  const {
    setProposal,
    attachRun,
    setProjectIds,
    setSearch,
    setSmart,
    setAttachments,
    setSelection,
    setError,
    setDraft,
    setTab,
  } = pane;

  const t = useTranslations();
  const draft = useStore(pane.store, (s) => s.draft);
  const backup = useFallback(draftKey, selection === "auto" ? undefined : chat.model, models);
  const retryable = error === "bot.modelBusy" || error === "bot.modelTimeout";
  function compose(): Omit<BotQuestion, "requestId"> {
    const folders = included.map((item) => item.id);
    return {
      ...scope,
      smartSearch: smart && !search.trim() && folders.length > 0,
      attachments: attachments.length ? attachments : undefined,
      ...chat.input,
      threadId: thread,
      question: draft.trim(),
      search: folders.length ? search.trim() || undefined : undefined,
      projectIds: folders,
    };
  }
  async function ask(contextDigest?: string) {
    if (!bot || !chat.model || !draft.trim() || busy || backup.stale) return false;
    if (contextDigest) backup.choose("");
    focusOnOpen.current = true;
    return delivery.send(
      { ...compose(), ...(contextDigest ? {} : backup.input), contextDigest },
      chat.model,
      mounted,
      (turn, nextDraft, startedThread) => {
        // The first turn moves to a new storage key. Subsequent turns are
        // already covered by the active thread's draft effect.
        if (startedThread) {
          try {
            saveChatDraft(localStorage, draftKey, thread, "", selection);
          } catch {
            /* optional */
          }
        }
        backup.choose("");
        pane.append(turn, nextDraft);
      },
      setSelection,
    );
  }

  return (
    <div className="mx-auto max-h-[66%] w-full max-w-3xl space-y-2 overflow-auto p-4 pt-2">
      {proposal ? (
        <BotTaskConfirmation
          bot={bot}
          proposal={proposal}
          setProposal={setProposal}
          profile={profile}
          rpc={rpc}
          busy={busy}
          onRun={onRun}
          perform={perform}
          onStarted={(turnId, runId) => {
            attachRun(turnId, runId);
            onRefresh();
          }}
        />
      ) : (
        <>
          {!pending && (
            <div className="flex flex-wrap items-start gap-2">
              <BotAttachments
                items={attachments}
                set={setAttachments}
                busy={busy}
                perform={perform}
              />
              <BotChatModel
                smart
                primary={bot.modelProfile}
                models={models}
                disabled={busy}
                value={selection}
                onChange={(v) => {
                  setSelection(v);
                  setError(undefined);
                  composer.current?.focus();
                }}
              />
              {bot.folders.length > 0 && (
                <details className="min-w-0 flex-1 space-y-2 text-xs open:basis-full">
                  <summary className="cursor-pointer truncate py-2 text-muted-foreground hover:text-foreground">
                    <span className="inline-flex max-w-[95%] gap-1 align-bottom">
                      <span className="truncate">
                        {t("bot.searchScope")} ·{" "}
                        {projectIds === undefined
                          ? t("bot.all")
                          : included.map((folder) => folder.name).join(", ") || t("bot.none")}
                      </span>
                      {included.length > 0 && (search.trim() || smart) && (
                        <span className="max-w-[50%] shrink-0 truncate">
                          · {search.trim() || t("library.smart")}
                        </span>
                      )}
                    </span>
                  </summary>
                  <div className="max-h-36 space-y-2 overflow-auto py-2">
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busy}
                        onClick={() => setProjectIds(undefined)}
                      >
                        {t("bot.all")}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => setProjectIds([])}
                      >
                        {t("bot.none")}
                      </Button>
                    </div>
                    {bot.folders.map((folder) => (
                      <label key={folder.id} className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={included.some((item) => item.id === folder.id)}
                          disabled={busy}
                          onChange={(event) => {
                            const ids = included.map((item) => item.id);
                            setProjectIds(
                              event.target.checked
                                ? [...ids, folder.id]
                                : ids.filter((id) => id !== folder.id),
                            );
                          }}
                        />
                        <span className="truncate">
                          {folder.name} · {folder.rootPath}
                        </span>
                      </label>
                    ))}
                  </div>
                  <input
                    className={field}
                    disabled={busy || !included.length}
                    maxLength={100}
                    aria-label={t("bot.search")}
                    placeholder={t("bot.search")}
                    value={included.length ? search : ""}
                    onChange={(e) => {
                      setSearch(e.target.value);
                      setSmart(false);
                    }}
                  />
                  <label className="flex items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      aria-label={t("library.smart")}
                      checked={smart && included.length > 0}
                      disabled={busy || !included.length || !!search.trim()}
                      onChange={(e) => setSmart(e.target.checked)}
                    />
                    {t("library.smart")}
                    <span className="text-muted-foreground">{t("library.smartText")}</span>
                  </label>
                </details>
              )}
              <details
                key={draftKey}
                open={backup.stale || undefined}
                className="ml-auto shrink-0 text-xs open:basis-full"
              >
                <summary className="ml-auto w-fit cursor-pointer rounded-md px-2 py-2 text-muted-foreground hover:bg-muted hover:text-foreground">
                  {t("desktop.options")}
                </summary>
                <div className="flex flex-wrap items-center gap-3 border-t border-border py-2">
                  <FallbackPicker value={backup} disabled={busy} />
                  <BotConsult
                    scope={scope}
                    question={draft}
                    projectIds={included.map((f) => f.id)}
                    rpc={rpc}
                    threadId={thread}
                    models={models}
                    primary={chat.model}
                    disabled={busy || !!attachments.length || !!search.trim() || smart}
                    onDraft={(text) => {
                      backup.choose("");
                      setDraft(text);
                      delivery.discard(bot.id, thread);
                      composer.current?.focus();
                    }}
                  />
                  {thread && !busy && (
                    <BotThreadSummary
                      key={JSON.stringify([thread, turns.at(-1)?.id, included.map((p) => p.id)])}
                      bot={bot}
                      rpc={rpc}
                      projectIds={included.map((p) => p.id)}
                      threadId={thread}
                      onRun={onRun}
                      resume={(q) => {
                        setDraft((d) => (d ? d + " " + q : q).slice(0, 8000));
                        composer.current?.focus();
                      }}
                    />
                  )}
                </div>
              </details>
            </div>
          )}
          {!pending && backup.backup && <FallbackNotice backup={backup.backup} />}
          {retry && !pending && (
            <div className="space-y-1 rounded-lg border border-border p-2 text-xs" role="status">
              <strong>{t("preview.retrySend")}</strong>
              <p>
                {t("preview.retry", {
                  name:
                    selection === "auto"
                      ? t("studio.routeHelp")
                      : chat.model
                        ? [chat.model.name, chat.model.modelId, chat.model.origin].join(" · ")
                        : "—",
                  files: attachments.length,
                  folders: included.length,
                })}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                {retryable && (
                  <RetryReply
                    disabled={busy || !chat.model || !draft.trim() || backup.stale}
                    onRetry={() => void perform(ask)}
                  />
                )}
                <UsageLine key={retry} scope={scope} rpc={rpc} />
                <Button size="sm" variant="ghost" onClick={() => setTab("usage")}>
                  {t("preview.budget")}
                </Button>
              </div>
            </div>
          )}
          {(pending || follow.text) && (
            <FollowUpEditor
              value={follow}
              key={pending?.requestId}
              onChange={delivery.changeFollow}
              pending={
                pending && {
                  requestId: pending.requestId,
                  model:
                    delivery.cancellation.status === "stopping" || !pending.target || !chat.model
                      ? undefined
                      : chat.model.name + " · " + chat.model.modelId,
                  cancellation: delivery.cancellation,
                }
              }
            />
          )}
          {!busy && !backup.stale && chat.model && draft.trim() && (
            <ContextPreview
              key={JSON.stringify([
                thread,
                search,
                smart,
                selection,
                chat.model.modelRevision,
                projectIds,
                attachments.map((a) => a.name),
              ])}
              rpc={rpc}
              question={compose()}
              send={(digest) => void perform(() => ask(digest))}
            />
          )}
          {!pending && (
            <BotComposer
              key={draftKey}
              inputRef={composer}
              disabled={busy}
              error={error === "assistant.ops.stale" ? t(error) : undefined}
              sendDisabled={!chat.model || backup.stale}
              value={draft}
              onValueChange={(value) => {
                if (!value) {
                  delivery.discard(bot.id, thread);
                  backup.choose("");
                  setError(undefined);
                }
                setDraft(value);
              }}
              onSend={async () => (await perform(ask)) ?? false}
              actions={
                <>
                  <span className="min-w-0 flex-1 text-xs text-muted-foreground">
                    {selection === "auto" ? t("studio.routeHelp") : t("bot.privacy")}
                    {chat.input.modelProfile &&
                      chat.input.modelProfile !== bot.modelProfile &&
                      " " + t("studio.taskModel", { name: bot.modelProfile })}
                  </span>
                  {!chat.model && !chat.stale && (
                    <Button size="sm" disabled={busy} onClick={onSettings}>
                      {t("cockpit.addKey")}
                    </Button>
                  )}
                </>
              }
            />
          )}
        </>
      )}
    </div>
  );
}
