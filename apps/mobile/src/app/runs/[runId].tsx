import { FlashList, useRecyclingState, type ListRenderItem } from "@shopify/flash-list";
import { SafeAreaView } from "react-native-safe-area-context";
import { useTheme } from "../../theme";
import { AttachmentList } from "../../attachments";
import { useApproveRun, useArtifacts, useEvents, useRejectRun, useRun } from "@kipivo/client/react";
import { runTimelineCopy, type RunTimelineEntry } from "@kipivo/i18n";
import { actionErrorMessage, errorMessage } from "@kipivo/i18n/errors";
import { id, parseChecks, prompt, type DeliveryMode, type RpcOutput } from "@kipivo/protocol";
import { useLocale } from "@kipivo/i18n";
import { useQuery } from "@tanstack/react-query";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useMemo, useState } from "react";
import { Alert, StyleSheet, View } from "react-native";
import { BotApprovalCard } from "../../bots/approval-card";
import { Diff } from "../../diff";
import { NativeApprove } from "../../native-approve";
import { AnswerMarkdown } from "../../answer-markdown";
import { RunDelivery } from "../../run-delivery";
import { RunStatus } from "../../run-status";
import { useSession } from "../../session";
import {
  Action,
  Badge,
  Body,
  Field,
  Heading,
  LoadError,
  Pending,
  Row,
  Screen,
  Section,
  useCopy,
} from "../../ui";

export default function Run() {
  const params = useLocalSearchParams();
  const runId = id.safeParse(params.runId);
  const taskId = id.safeParse(params.taskId);
  return runId.success ? (
    <Details key={runId.data} runId={runId.data} taskId={taskId.data} />
  ) : (
    <Screen>
      <LoadError />
    </Screen>
  );
}

function Details({ runId, taskId }: { runId: string; taskId?: string }) {
  const { client, workspaceId } = useSession();
  const query = useRun(client, workspaceId, runId);
  if (query.isPending)
    return (
      <Screen>
        <Pending />
      </Screen>
    );
  if (query.isError)
    return (
      <Screen>
        <LoadError retry={query.refetch} />
      </Screen>
    );
  if (taskId && taskId !== query.data.taskId)
    return (
      <Screen>
        <LoadError />
      </Screen>
    );
  return <RunContent run={query.data} />;
}

function RunContent({ run }: { run: RpcOutput["runs"]["get"] }) {
  const { client, workspaceId } = useSession();
  const artifacts = useArtifacts(client, workspaceId, run.id);
  const events = useEvents(client, workspaceId, run.id);
  const entries = useMemo(() => runTimelineCopy(events.data ?? []), [events.data]);
  const t = useCopy();
  const locale = useLocale();
  const diff = artifacts.data?.find(({ kind }) => kind === "diff");
  const checks = artifacts.data?.find(({ kind }) => kind === "checks");
  const theme = useTheme();
  return (
    <SafeAreaView
      edges={["bottom", "left", "right"]}
      style={[styles.screen, { backgroundColor: theme.canvas }]}
    >
      <FlashList
        style={styles.list}
        contentContainerStyle={styles.content}
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        data={entries}
        keyExtractor={eventKey}
        renderItem={renderEvent}
        ItemSeparatorComponent={TimelineGap}
        ListHeaderComponent={
          <View style={styles.header}>
            <Section title={t("mobile.summary")}>
              <AttachmentList ids={run.fileIds} />
              <Row
                title={run.executor}
                detail={run.model ?? undefined}
                badge={<RunStatus status={run.status} deliveryMode={run.deliveryMode} />}
              />
              {!!run.summary &&
                (run.status === "completed" ? (
                  <Section title={t("review.answer")}>
                    <AnswerMarkdown content={run.summary} />
                  </Section>
                ) : (
                  <Body>{run.summary}</Body>
                ))}
              {!!run.errorCode && <Body tone="danger">{errorMessage(run.errorCode, locale)}</Body>}
            </Section>
            <RunDelivery run={run} />
            <Heading>{t("timeline.title")}</Heading>
          </View>
        }
        ListEmptyComponent={
          events.isPending ? (
            <Pending />
          ) : events.isError ? (
            <LoadError retry={events.refetch} />
          ) : (
            <Body tone="muted">{t("timeline.waiting")}</Body>
          )
        }
        ListFooterComponent={
          <View style={styles.footer}>
            {events.isError && entries.length > 0 && <LoadError retry={events.refetch} />}
            {artifacts.isPending ? (
              <Pending />
            ) : artifacts.isError ? (
              <LoadError retry={artifacts.refetch} />
            ) : (
              <>
                <Checks content={checks?.content} />
                <AttachmentList
                  ids={artifacts.data.flatMap((artifact) =>
                    artifact.fileId ? [artifact.fileId] : [],
                  )}
                />
                {diff && (
                  <>
                    {diff.truncated && <Body>{t("review.truncatedBody")}</Body>}
                    <Diff key={run.headSha ?? run.id} content={diff.content} />
                  </>
                )}
                {run.status === "awaiting_review" &&
                  diff &&
                  run.headSha &&
                  (run.botId ? (
                    <BotRunReview botId={run.botId} runId={run.id} headSha={run.headSha} />
                  ) : (
                    <Review run={run} headSha={run.headSha} truncated={diff.truncated} />
                  ))}
              </>
            )}
          </View>
        }
      />
    </SafeAreaView>
  );
}

const eventKey = ({ seq }: RunTimelineEntry) => String(seq);
const renderEvent: ListRenderItem<RunTimelineEntry> = ({ item }) => <TimelineRow event={item} />;
function TimelineGap() {
  return <View style={styles.gap} />;
}

function TimelineRow({ event }: { event: RunTimelineEntry }) {
  const t = useCopy();
  const [expanded, setExpanded] = useRecyclingState(false, [event.seq]);
  const { label, detail, output, status, check } = event;
  const text = [detail, output].filter(Boolean).join("\n");
  const long = text.length > 420 || text.split("\n", 7).length > 6;
  return (
    <Row
      title={label ? t(label) : event.kind}
      detail={
        long && !expanded
          ? `${Array.from(text.split("\n", 3).join("\n")).slice(0, 180).join("").trimEnd()}…`
          : text
      }
      expanded={long ? expanded : undefined}
      onPress={long ? () => setExpanded(!expanded) : undefined}
      badge={
        check ? (
          <Badge label={t(`check.${check}`)} tone={check === "passed" ? "positive" : "danger"} />
        ) : (
          status && <Badge label={status} />
        )
      }
    />
  );
}

function Checks({ content }: { content?: string }) {
  const t = useCopy();
  const checks = content === undefined ? undefined : parseChecks(content);
  const messages = {
    passed: "mobile.checkPassed",
    failed: "mobile.checkFailed",
    timeout: "mobile.checkTimeout",
  } as const;
  return (
    <Section title={t("review.checks")}>
      {checks?.length ? (
        checks.map((check, index) => (
          <Row
            key={`${index}-${check.name}`}
            title={check.name}
            detail={check.message}
            badge={
              <Badge
                label={t(messages[check.status])}
                tone={
                  check.status === "passed"
                    ? "positive"
                    : check.status === "timeout"
                      ? "warning"
                      : "danger"
                }
              />
            }
          />
        ))
      ) : (
        <Body tone="muted">
          {t(
            checks
              ? "review.noChecks"
              : content === undefined
                ? "review.pendingChecks"
                : "review.invalidChecks",
          )}
        </Body>
      )}
    </Section>
  );
}

function BotRunReview({
  botId,
  runId,
  headSha,
}: {
  botId: string;
  runId: string;
  headSha: string;
}) {
  const { client, workspaceId } = useSession();
  const approvals = useQuery(client.queries.botApprovals(workspaceId, botId));
  if (approvals.isPending) return <Pending />;
  if (!approvals.data) return <LoadError retry={approvals.refetch} />;
  const approval = approvals.data.find(
    (item) =>
      item.runId === runId &&
      item.kind === "merge_diff" &&
      item.status === "pending" &&
      item.payload.headSha === headSha,
  );
  return approval && <BotApprovalCard botId={botId} approvalId={approval.id} hideRunLink />;
}

function Review({
  run,
  headSha,
  truncated,
}: {
  run: RpcOutput["runs"]["get"];
  headSha: string;
  truncated: boolean;
}) {
  const { client, workspaceId } = useSession();
  const t = useCopy();
  const locale = useLocale();
  const router = useRouter();
  const approve = useApproveRun(client, workspaceId);
  const reject = useRejectRun(client, workspaceId);
  const [revising, setRevising] = useState(false);
  const [feedback, setFeedback] = useState("");
  const busy = approve.isPending || reject.isPending;
  const error = approve.error ?? reject.error;
  function confirm(deliveryMode: DeliveryMode) {
    const input = { runId: run.id, headSha, deliveryMode };
    if (!truncated) {
      approve.mutate(input);
      return;
    }
    Alert.alert(t("review.truncatedTitle"), t("review.truncatedBody"), [
      { text: t("review.cancel"), style: "cancel" },
      {
        text: t(deliveryMode === "keep_branch" ? "review.keepBranch" : "review.confirm"),
        onPress: () => approve.mutate({ ...input, confirmTruncated: true }),
      },
    ]);
  }
  function sendBack() {
    reject.mutate(
      { runId: run.id, feedback },
      {
        onSuccess: (next) =>
          router.replace({
            pathname: "/runs/[runId]",
            params: { taskId: next.taskId, runId: next.id },
          }),
      },
    );
  }
  return (
    <Section title={t("review.title")}>
      <Body tone="muted">
        {t("review.head")} · {headSha.slice(0, 12)}
      </Body>
      <NativeApprove
        label={t("review.approve")}
        disabled={busy || revising}
        onPress={() => confirm("squash")}
      />
      <Action
        label={t("review.keepBranch")}
        kind="secondary"
        disabled={busy || revising}
        onPress={() => confirm("keep_branch")}
      />
      {revising ? (
        <View style={{ gap: 8 }}>
          <Field
            label={t("review.feedback")}
            value={feedback}
            onChangeText={setFeedback}
            multiline
            autoFocus
            editable={!busy}
          />
          <Action
            disabled={busy || !prompt.safeParse(feedback).success}
            label={t("review.reject")}
            onPress={sendBack}
          />
          <Action
            disabled={busy}
            label={t("review.cancel")}
            kind="secondary"
            onPress={() => setRevising(false)}
          />
        </View>
      ) : (
        <Action
          disabled={busy}
          label={t("review.reject")}
          kind="secondary"
          onPress={() => setRevising(true)}
        />
      )}
      {!!error && <Body tone="danger">{actionErrorMessage(error, locale)}</Body>}
    </Section>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  list: { flex: 1, width: "100%", maxWidth: 720, alignSelf: "center" },
  content: { padding: 16, paddingBottom: 28 },
  header: { gap: 22, paddingBottom: 9 },
  footer: { gap: 22, paddingTop: 22 },
  gap: { height: 9 },
});
