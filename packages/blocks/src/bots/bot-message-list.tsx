import { describeCheckpointRestore } from "@kipivo/i18n";
import { botLimitMessage } from "@kipivo/i18n/errors";
import type { RpcOutput } from "@kipivo/protocol";
import { Button } from "@kipivo/ui";
import { AttachmentList } from "../attachments";
import { useConsole } from "../console";
import { useMessages } from "../shared";
import { ApprovalCard } from "./bot-approval-card";
import { RunCard, type RunSelection } from "./bot-run";
import { BotMarkdown } from "./markdown";
import { SubagentResult } from "./subagent-result";

type Bot = RpcOutput["bots"]["get"];
type Message = RpcOutput["messages"]["list"][number];
type Approval = RpcOutput["approvals"]["list"][number];
type ActiveRun = RpcOutput["bots"]["activity"]["runs"][number];

export function BotMessageList({
  bot,
  messages,
  approvalsById,
  activeRuns,
  targetMessage,
  loadingOlder,
  stopping,
  onSelectRun,
  onOpenRun,
  onStopTurn,
}: {
  bot: Bot;
  messages: readonly Message[];
  approvalsById: ReadonlyMap<string, Approval>;
  activeRuns: ReadonlyMap<string, ActiveRun>;
  targetMessage?: string;
  loadingOlder: boolean;
  stopping: boolean;
  onSelectRun: (selection: RunSelection) => void;
  onOpenRun: (id: string, trigger: HTMLButtonElement, title?: string) => void;
  onStopTurn: (messageId: string) => void;
}) {
  const { client } = useConsole();
  const { locale, t } = useMessages();

  return (
    <div
      role="log"
      aria-label={t("bot.messages")}
      aria-relevant="additions"
      aria-live={loadingOlder ? "off" : "polite"}
    >
      <ol role="list" className="grid gap-5">
        {messages.map((message) => {
          const author =
            message.role === "user"
              ? t("bot.you")
              : message.role === "assistant"
                ? bot.name
                : t("bot.system");
          const approval = message.approvalId ? approvalsById.get(message.approvalId) : undefined;
          const active = message.runId ? activeRuns.get(message.runId) : undefined;
          return (
            <li
              id={"message-" + message.id}
              tabIndex={targetMessage === message.id ? -1 : undefined}
              key={message.id}
              className="grid min-w-0 gap-1.5"
            >
              <div
                className={`flex min-w-0 flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground ${message.role === "user" ? "justify-end" : ""}`}
              >
                <span className="font-semibold wrap-anywhere">{author}</span>
                <time
                  dateTime={message.createdAt}
                  title={new Date(message.createdAt).toLocaleString(locale || undefined)}
                  className="tabular-nums"
                >
                  {new Date(message.createdAt).toLocaleTimeString(locale || undefined, {
                    hour: "numeric",
                    minute: "2-digit",
                  })}
                </time>
              </div>
              {(message.executor || message.model) && (
                <p
                  className={`text-xs wrap-anywhere text-muted-foreground ${message.role === "user" ? "justify-self-end" : ""}`}
                >
                  {[message.executor, message.model].filter(Boolean).join(" · ")}
                </p>
              )}
              {message.kind === "subagent_result" ? (
                <SubagentResult
                  content={message.content}
                  openRun={
                    message.runId
                      ? (title, trigger) => onOpenRun(message.runId!, trigger, title)
                      : undefined
                  }
                />
              ) : message.kind === "run_card" && message.runId ? (
                <RunCard
                  workspaceId={bot.workspaceId}
                  run={{
                    id: message.runId,
                    botId: bot.id,
                    title: active?.title ?? (message.content || t("bot.backgroundRun")),
                  }}
                  liveStatus={active?.status}
                  onOpen={onSelectRun}
                />
              ) : message.kind === "approval_card" && approval ? (
                <ApprovalCard approval={approval} onOpenRun={onOpenRun} />
              ) : message.kind === "checkpoint_restore" ? (
                <p className="w-fit max-w-full rounded-control bg-raised px-3 py-2 text-sm wrap-anywhere">
                  {describeCheckpointRestore(message.content, locale)}
                </p>
              ) : message.kind === "external_question" ? (
                <div className="w-fit max-w-full rounded-control bg-raised px-3 py-2 text-sm wrap-anywhere">
                  <p className="font-medium">
                    {t(
                      message.role === "assistant"
                        ? "channels.externalReply"
                        : "channels.externalQuestion",
                    )}
                  </p>
                  <p className="whitespace-pre-wrap">{message.content}</p>
                </div>
              ) : message.role !== "user" && !message.failureCode && message.content ? (
                <div className="min-w-0 max-w-full text-sm leading-relaxed wrap-anywhere">
                  <BotMarkdown content={message.content} />
                </div>
              ) : (
                <p
                  className={`max-w-full rounded-control px-3 py-2 text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap ${message.role === "user" ? "w-fit justify-self-end rounded-2xl bg-accent-soft" : "w-fit px-0"}`}
                >
                  {message.failureCode
                    ? botLimitMessage(message.failureCode, locale)
                    : message.content ||
                      (message.kind === "approval_card" ? t("approval.unavailable") : "")}
                </p>
              )}
              <AttachmentList client={client.files} ids={message.fileIds} />
              {message.role === "user" &&
                (message.cloudTurnStatus === "queued" || message.cloudTurnStatus === "running") && (
                  <Button
                    size="sm"
                    className="justify-self-end"
                    disabled={stopping}
                    onClick={() => onStopTurn(message.id)}
                  >
                    {t("bot.stopTurn")}
                  </Button>
                )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
