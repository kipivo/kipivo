import { describeCheckpointRestore, useLocale } from "@kipivo/i18n";
import { botLimitMessage } from "@kipivo/i18n/errors";
import * as m from "@kipivo/i18n/messages";
import { BotIcon } from "@kipivo/icons";
import { subagentResult } from "@kipivo/protocol";
import { useRouter } from "expo-router";
import { StyleSheet, Text, View } from "react-native";
import { AnswerMarkdown } from "../answer-markdown";
import { AttachmentList } from "../attachments";
import { RunStatus } from "../run-status";
import { useSession } from "../session";
import { useTheme } from "../theme";
import { Body, GroupedCard, GroupedRow } from "../ui";
import { BotApprovalCard } from "./approval-card";
import type { BotMessage } from "./messages";
import { BotRunCard } from "./run-card";

export function MessageRow({ message }: { message: BotMessage }) {
  const { locale, t } = useLocale();
  const theme = useTheme();
  if (message.kind === "subagent_result") return <SubagentResult message={message} />;
  if (message.kind === "run_card" && message.runId) {
    return <BotRunCard runId={message.runId} title={message.content} />;
  }
  if (message.kind === "approval_card" && message.approvalId) {
    return (
      <BotApprovalCard
        key={message.approvalId}
        botId={message.botId}
        approvalId={message.approvalId}
      />
    );
  }
  const sent = message.role === "user";
  const markdown =
    !sent &&
    !message.failureCode &&
    message.kind !== "checkpoint_restore" &&
    message.kind !== "external_question" &&
    Boolean(message.content);
  const textContent = message.failureCode
    ? botLimitMessage(message.failureCode, locale)
    : message.kind === "checkpoint_restore"
      ? describeCheckpointRestore(message.content, locale)
      : message.content || (message.kind === "approval_card" ? t(m.approvalUnavailable) : "");

  return (
    <View
      style={[
        sent ? styles.userBubble : styles.assistantBlock,
        sent && {
          backgroundColor: theme.badge.accent,
          borderColor: theme.line,
          borderWidth: StyleSheet.hairlineWidth,
        },
      ]}
    >
      {message.kind === "external_question" && (
        <Body tone="muted">
          {t(message.role === "assistant" ? m.channelsExternalReply : m.channelsExternalQuestion)}
        </Body>
      )}
      {markdown ? (
        <AnswerMarkdown content={message.content} />
      ) : textContent ? (
        <Text selectable style={{ color: theme.ink, fontSize: 15, lineHeight: 22 }}>
          {textContent}
        </Text>
      ) : null}
      {(message.executor || message.model) && (
        <Text style={[styles.meta, { color: theme.muted }]}>
          {[message.executor, message.model].filter(Boolean).join(" · ")}
        </Text>
      )}
      <AttachmentList ids={message.fileIds} />
    </View>
  );
}

function SubagentResult({ message }: { message: BotMessage }) {
  const { t } = useLocale();
  const { workspaceId } = useSession();
  const router = useRouter();
  const result = readResult(message.content);
  if (!result) return null;
  const runId = message.runId;
  const title = [result.label, result.title].filter(Boolean).join(" · ");
  const runtime = [result.executor, result.model].filter(Boolean).join(" · ");
  return (
    <View style={styles.group}>
      <GroupedCard>
        <GroupedRow
          icon={BotIcon}
          title={title}
          detail={runtime || t(m.botSubagentResult)}
          accessory={<RunStatus status={result.status} />}
          onPress={
            runId
              ? () => router.push({ pathname: "/runs/[runId]", params: { runId, workspaceId } })
              : undefined
          }
        />
      </GroupedCard>
      {result.summary && (
        <View style={styles.subagentSummary}>
          <AnswerMarkdown content={result.summary} />
        </View>
      )}
    </View>
  );
}

function readResult(content: string) {
  try {
    return subagentResult.safeParse(JSON.parse(content)).data;
  } catch {
    return undefined;
  }
}

const styles = StyleSheet.create({
  group: { gap: 8 },
  userBubble: {
    alignSelf: "flex-end",
    maxWidth: "88%",
    borderRadius: 16,
    borderBottomRightRadius: 4,
    gap: 4,
    paddingHorizontal: 13,
    paddingVertical: 9,
  },
  assistantBlock: {
    alignSelf: "stretch",
    gap: 6,
    paddingHorizontal: 2,
  },
  meta: { fontSize: 12 },
  subagentSummary: { paddingHorizontal: 4 },
});
