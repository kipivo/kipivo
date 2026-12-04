import * as m from "@kipivo/i18n/messages";
import { useLocale, describeCheckpointRestore } from "@kipivo/i18n";
import { botLimitMessage } from "@kipivo/i18n/errors";
import type { RpcOutput } from "@kipivo/protocol";
import { Disclosure } from "@kipivo/ui";
import { useState, type ReactNode } from "react";
import { AttachmentList } from "@kipivo/diff/attachments";
import { useConsole } from "@kipivo/blocks";
import { CopyTextButton } from "@kipivo/diff/copy-text-button";
import { ApprovalCard } from "@kipivo/blocks/chat-support";
import { RunCard, type RunSelection } from "./bot-run";
import { BotMarkdown } from "@kipivo/diff/markdown";
import { SubagentResult } from "./subagent-result";
import { groupExecutionMessages, type ActiveRun } from "./workbench-data";

type Bot = RpcOutput["bots"]["get"];
type Message = RpcOutput["messages"]["list"][number];
type Approval = RpcOutput["approvals"]["list"][number];

type MessageListProps = {
  bot: Bot;
  messages: readonly Message[];
  approvalsById: ReadonlyMap<string, Approval>;
  activeRuns: ReadonlyMap<string, ActiveRun>;
  targetMessage?: string;
  loadingOlder: boolean;
  onSelectRun: (selection: RunSelection) => void;
  onOpenRun: (id: string, trigger: HTMLButtonElement, title?: string) => void;
};

export function BotMessageList({
  messages,
  loadingOlder,
  targetMessage,
  ...row
}: MessageListProps) {
  const { t } = useLocale();
  return (
    <div
      role="log"
      aria-label={t(m.botMessages)}
      aria-relevant="additions"
      aria-live={loadingOlder ? "off" : "polite"}
    >
      <ol className="grid gap-5 sm:gap-6">
        {groupExecutionMessages(messages, targetMessage).map((group) => {
          const first = group.messages[0]!;
          const messageRow = (message: Message) => (
            <MessageRow
              key={message.id}
              {...row}
              message={message}
              focused={message.id === targetMessage}
            />
          );
          if (!group.execution || group.messages.length === 1) return messageRow(first);
          const active = new Set(
            group.messages.flatMap(({ runId }) =>
              runId && row.activeRuns.has(runId) ? [runId] : [],
            ),
          ).size;
          return (
            <li key={first.id} className="min-w-0">
              <ExecutionGroupDisclosure
                autoOpen={group.focused || active > 0}
                count={group.messages.length}
                active={active}
              >
                <ol className="ms-2 grid gap-2 border-s border-border ps-2 pt-1">
                  {group.messages.map(messageRow)}
                </ol>
              </ExecutionGroupDisclosure>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function ExecutionGroupDisclosure({
  autoOpen,
  count,
  active,
  children,
}: {
  autoOpen: boolean;
  count: number;
  active: number;
  children: ReactNode;
}) {
  const { t } = useLocale();
  const [open, setOpen] = useState(autoOpen);
  const [prevAutoOpen, setPrevAutoOpen] = useState(autoOpen);
  if (autoOpen !== prevAutoOpen) {
    setPrevAutoOpen(autoOpen);
    if (autoOpen && !open) setOpen(true);
  }
  return (
    <Disclosure
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      summaryClassName="px-2 py-2 text-xs font-medium text-muted-foreground hover:bg-muted"
      summary={
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {t(m.botExecutionSummary, { count })}
          {active > 0 && (
            <span className="inline-flex items-center gap-1.5 text-info">
              <span aria-hidden className="size-1.5 rounded-full bg-current" />
              {t(m.botExecutionActive, { count: active })}
            </span>
          )}
        </span>
      }
    >
      {children}
    </Disclosure>
  );
}

function MessageRow({
  bot,
  message,
  approvalsById,
  activeRuns,
  focused,
  onSelectRun,
  onOpenRun,
}: Omit<MessageListProps, "messages" | "targetMessage" | "loadingOlder"> & {
  message: Message;
  focused: boolean;
}) {
  const { client } = useConsole();
  const { locale, t } = useLocale();
  const user = message.role === "user";
  const author = user ? t(m.botYou) : message.role === "assistant" ? bot.name : t(m.botSystem);
  const when = new Date(message.createdAt);
  const fullTime = when.toLocaleString(locale);
  const time = when.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
  const runtime = [message.executor, message.model].filter(Boolean).join(" · ");
  const approval = message.approvalId ? approvalsById.get(message.approvalId) : undefined;
  const active = message.runId ? activeRuns.get(message.runId) : undefined;
  const copyable =
    !message.failureCode &&
    !!message.content.trim() &&
    message.kind !== "subagent_result" &&
    message.kind !== "run_card" &&
    message.kind !== "approval_card" &&
    message.kind !== "checkpoint_restore";
  return (
    <li
      id={"message-" + message.id}
      tabIndex={focused ? -1 : undefined}
      className="group/message relative grid min-w-0 gap-1.5"
    >
      <span className="sr-only">{author}</span>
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
            title: active?.title ?? (message.content || t(m.botBackgroundRun)),
          }}
          liveStatus={active?.status}
          compact
          onOpen={onSelectRun}
        />
      ) : message.kind === "approval_card" && approval ? (
        <ApprovalCard approval={approval} onOpenRun={onOpenRun} />
      ) : message.kind === "checkpoint_restore" ? (
        <p className="w-fit max-w-full rounded-control bg-muted px-3 py-2 text-sm wrap-anywhere">
          {describeCheckpointRestore(message.content, locale)}
        </p>
      ) : message.kind === "external_question" ? (
        <div className="w-fit max-w-full rounded-control bg-muted px-3 py-2 text-sm wrap-anywhere">
          <p className="font-medium">
            {t(message.role === "assistant" ? m.channelsExternalReply : m.channelsExternalQuestion)}
          </p>
          <p className="whitespace-pre-wrap">{message.content}</p>
        </div>
      ) : !user && !message.failureCode && message.content ? (
        <div title={fullTime} className="min-w-0 max-w-full text-sm leading-relaxed wrap-anywhere">
          <BotMarkdown content={message.content} />
        </div>
      ) : (
        <p
          className={`text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap ${
            user
              ? "w-fit max-w-[94%] justify-self-end rounded-panel rounded-ee-control bg-accent px-3 py-2 sm:max-w-[88%]"
              : "w-fit max-w-full"
          }`}
        >
          {message.failureCode
            ? botLimitMessage(message.failureCode, locale)
            : message.content || (message.kind === "approval_card" ? t(m.approvalUnavailable) : "")}
        </p>
      )}
      {message.fileIds?.length ? (
        <div className={user ? "max-w-full justify-self-end" : "min-w-0"}>
          <AttachmentList client={client.files} ids={message.fileIds} />
        </div>
      ) : null}
      {user || runtime || copyable ? (
        <div
          className={`flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-muted-foreground ${user ? "justify-end" : ""}`}
        >
          {runtime && <span className="wrap-anywhere">{runtime}</span>}
          {user && (
            <time dateTime={message.createdAt} title={fullTime} className="tabular-nums">
              {time}
            </time>
          )}
          {copyable && (
            <span className="focus-within:opacity-100 pointer-fine:opacity-0 group-focus-within/message:opacity-100 group-hover/message:opacity-100 motion-safe:transition-opacity">
              <CopyTextButton text={message.content} label={t(m.copyMessage)} iconOnly />
            </span>
          )}
        </div>
      ) : null}
      {!user && (
        <time dateTime={message.createdAt} className="sr-only">
          {fullTime}
        </time>
      )}
    </li>
  );
}
