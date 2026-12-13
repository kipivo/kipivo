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
  controls: { perform, busy, rpc, onRefresh },
  proposal,
  bot,
  setProposal,
  profile,
  onRun,
  attachRun,
  projectIds,
  included,
  setProjectIds,
  search,
  setSearch,
  setSmart,
  smart,
  attachments,
  setAttachments,
  models,
  selection,
  setSelection,
  setError,
  composer,
  scope,
  draft,
  thread,
  chat,
  setDraft,
  delivery,
  turns,
  retry,
  pending,
  setTab,
  follow,
  compose,
  ask,
  draftKey,
  error,
  onSettings,
}: NonNullable<BotPaneState["composer"]>) {
  const t = useTranslations();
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
          {bot.folders.length > 0 && (
            <>
              <details className="text-xs">
                <summary className="cursor-pointer py-1">
                  {t("bot.searchScope")} ·{" "}
                  {projectIds === undefined
                    ? t("bot.all")
                    : included.map((folder) => folder.name).join(", ") || t("bot.none")}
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
              </details>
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
            </>
          )}
          <div className="flex flex-wrap items-start gap-3">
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
          {retry && !pending && (
            <div className="space-y-1 rounded-lg border border-border p-3 text-xs" role="status">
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
              <UsageLine key={retry} scope={scope} rpc={rpc} />
              <Button size="sm" variant="ghost" onClick={() => setTab("usage")}>
                {t("preview.budget")}
              </Button>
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
                  model: pending.stopping ? undefined : pending.target,
                  stop: () => delivery.stop(scope),
                }
              }
            />
          )}
          {!busy && chat.model && draft.trim() && (
            <ContextPreview
              key={JSON.stringify([
                thread,
                draft,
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
              sendDisabled={!chat.model}
              value={draft}
              onValueChange={(value) => {
                if (!value) {
                  delivery.discard(bot.id, thread);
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
