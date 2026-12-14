import type { CoreRpcClient } from "@kipivo/client";
import type { BotAutomationListItem } from "@kipivo/protocol/domain";
import { useTranslations } from "@kipivo/i18n/desktop";
import { Button } from "@kipivo/ui/web";
import { useEffect, useState } from "react";
import type { BotPaneStore } from "../../stores/bot-pane-store";

type Props = {
  workspaceId: string;
  botId: string;
  threadId: string;
  lastId?: string;
  pane: BotPaneStore;
  rpc: CoreRpcClient;
  busy: boolean;
};

function executing(row: BotAutomationListItem) {
  return row.status === "exhausted" && row.latestRun?.status === "dispatching";
}

function needsAttention(row: BotAutomationListItem) {
  return (
    (row.status === "paused" && row.reason !== "manual") ||
    (row.status === "exhausted" &&
      !!row.latestRun &&
      ["failed", "uncertain", "cancelled", "skipped"].includes(row.latestRun.status))
  );
}

export function BotChatReminders({ workspaceId, botId, threadId, lastId, pane, rpc, busy }: Props) {
  const t = useTranslations();
  const [items, setItems] = useState<BotAutomationListItem[]>([]);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (busy || saving) return;
    let live = true;
    let loading = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function refresh() {
      if (!live || loading || document.visibilityState === "hidden") return;
      loading = true;
      clearTimeout(timer);
      let delay = 30000;
      try {
        const scope = { workspaceId, botId };
        const rows = await rpc.botAutomations.list(scope);
        if (!live) return;
        const chats = rows.filter((row) => row.threadId === threadId && row.mode === "chat");
        // Keep the latest incident visible until the user replaces or removes the task.
        const latest = chats.find((row) => row.maxRuns === 1 && row.schedule.kind === "interval");
        setItems(
          chats.filter(
            (row) =>
              row.status === "draft" ||
              row.status === "enabled" ||
              executing(row) ||
              (row === latest && needsAttention(row)),
          ),
        );
        const now = Date.now();
        for (const item of chats) {
          if (item.status === "enabled")
            delay = Math.min(delay, Math.max(3000, Date.parse(item.nextAt) - now + 1000));
        }
        if (chats.some((row) => row.attempts > 0)) {
          const page = await rpc.bots.history({ ...scope, threadId });
          if (!live) return;
          pane.mergeHistory(page);
          // An exhausted one-shot may still be awaiting its first model response.
          if (chats.some(executing)) delay = 3000;
        }
      } catch {
        // Transient disconnects must not reset the current draft or navigation.
      } finally {
        loading = false;
        if (live) timer = setTimeout(() => void refresh(), delay);
      }
    }
    const wake = () => void refresh();
    wake();
    window.addEventListener("focus", wake);
    document.addEventListener("visibilitychange", wake);
    return () => {
      live = false;
      clearTimeout(timer);
      window.removeEventListener("focus", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [busy, saving, rpc, workspaceId, botId, threadId, lastId, pane]);

  async function enable(item: BotAutomationListItem) {
    setSaving(true);
    setFailed(false);
    try {
      const updated = await rpc.botAutomations.act({
        workspaceId,
        botId,
        id: item.id,
        version: item.version,
        action: "enable",
        confirmDigest: item.digest,
      });
      setItems((rows) => rows.map((row) => (row.id === item.id ? updated : row)));
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }

  if (!items.length && !failed) return null;
  const issue = items.find(needsAttention);
  const reason = issue?.status === "paused" ? issue.reason : issue?.latestRun?.reason;
  const running = items.find(executing);
  const draft = items.find(
    (row) => row.status === "draft" && row.schedule.kind === "interval" && row.maxRuns === 1,
  );
  const literal = draft?.delivery === "message";
  const next = items
    .filter((row) => row.status === "enabled")
    .sort((a, b) => a.nextAt.localeCompare(b.nextAt))[0];
  return (
    <div className="mx-auto w-full max-w-3xl space-y-2 rounded-panel border border-border bg-card px-4 py-3 text-sm">
      {draft && draft.schedule.kind === "interval" && (
        <>
          <strong>
            {t(literal ? "tools.once" : "tools.runOnce", {
              minutes: draft.schedule.intervalSeconds / 60,
            })}
          </strong>
          <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{draft.prompt}</p>
          <p className="text-xs text-muted-foreground">
            {literal ? t("tools.literal") : t("tools.runHint", { model: draft.modelId })}
          </p>
        </>
      )}
      {running && (
        <p role="status">
          {t("tools.running")} · {running.name} · {running.modelProfile}
        </p>
      )}
      {issue && (
        <div role="alert" className="space-y-1 [overflow-wrap:anywhere]">
          <strong>
            {issue.name} · {issue.modelProfile} ·{" "}
            {t(
              issue.status === "paused"
                ? "tools.paused"
                : issue.latestRun?.status === "uncertain"
                  ? "tools.uncertain"
                  : "tools.failed",
            )}
          </strong>
          <p className="text-xs text-muted-foreground">
            {reason && <>{t(reason === "busy" ? "tools.busyRun" : `tools.${reason}`)} · </>}
            {t(issue.status === "paused" ? "tools.reviewPaused" : "tools.reviewFailed")}
          </p>
        </div>
      )}
      {next && (
        <p role="status" className="text-xs text-muted-foreground">
          {t("plans.next")} · {next.name} · {new Date(next.nextAt).toLocaleString()}
        </p>
      )}
      {failed && <p role="alert">{t("tools.reminderFailed")}</p>}
      <div className="flex flex-wrap gap-2">
        {draft && literal && (
          <Button size="sm" disabled={busy || saving} onClick={() => void enable(draft)}>
            {t("tools.enable")}
          </Button>
        )}
        <Button
          size="sm"
          variant="secondary"
          disabled={busy || saving}
          onClick={() => pane.setTab("automations")}
        >
          {t("bot.automations")} ({items.length})
        </Button>
      </div>
    </div>
  );
}
