import * as m from "@kipivo/i18n/messages";
import { useCachedEvidence, useConnectionAvailable } from "../../offline-store";
import { RunInput } from "../../run-input";
import { BotApprovalCard } from "../../bots/approval-card";
import { defaultRunTab } from "../../bots/messages";
import { FlashList, useRecyclingState, type ListRenderItem } from "@shopify/flash-list";
import { SafeAreaView } from "react-native-safe-area-context";
import { useTheme } from "../../theme";
import { AttachmentList } from "../../attachments";
import { useArtifacts, useEvents, useRun } from "@kipivo/client/react";
import { runTimelineCopy, useLocale, type RunTimelineEntry } from "@kipivo/i18n";
import { errorMessage } from "@kipivo/i18n/errors";
import { id, parseChecks, type RpcOutput } from "@kipivo/protocol";
import { useQuery } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { CopyTextAction } from "../../copy-text-action";
import { Diff } from "../../diff";
import { AnswerMarkdown } from "../../answer-markdown";
import { NativeAiReview, NativeVisualPreview } from "../../run-evidence";
import { RunDelivery } from "../../run-delivery";
import { BotRunReview, RunReview, ResolveConflict } from "../../run-review";
import {
  NativeCommentEditor,
  NativeCommentList,
  type CommentDraft,
  type CommentSelection,
} from "../../review-comments";
import { TrackRun } from "../../run-activity/activity";
import { RunStatus } from "../../run-status";
import { useSession } from "../../session";
import {
  Badge,
  Body,
  GroupedCard,
  GroupedRow,
  LoadError,
  Pending,
  Row,
  Screen,
  Section,
  SegmentedControl,
} from "../../ui";

export default function Run() {
  const params = useLocalSearchParams();
  const runId = id.safeParse(params.runId);
  const taskId = id.safeParse(params.taskId);
  return runId.success ? (
    <Details
      key={runId.data}
      runId={runId.data}
      taskId={taskId.data}
      focusDiff={params.view === "diff"}
    />
  ) : (
    <Screen>
      <LoadError />
    </Screen>
  );
}

function Details({
  runId,
  taskId,
  focusDiff,
}: {
  runId: string;
  taskId?: string;
  focusDiff: boolean;
}) {
  const { client, workspaceId } = useSession();
  const query = useRun(client, workspaceId, runId);
  const online = useConnectionAvailable();
  const run = useCachedEvidence("run", runId, query.data, !online);
  if (!run && query.isPending && online)
    return (
      <Screen>
        <Pending />
      </Screen>
    );
  if (!run)
    return (
      <Screen>
        <LoadError retry={query.refetch} />
      </Screen>
    );
  if (taskId && taskId !== run.taskId)
    return (
      <Screen>
        <LoadError />
      </Screen>
    );
  return <RunContent run={run} focusDiff={focusDiff} syncedAt={query.dataUpdatedAt} />;
}

function RunContent({
  run,
  focusDiff,
  syncedAt,
}: {
  run: RpcOutput["runs"]["get"];
  focusDiff: boolean;
  syncedAt: number;
}) {
  const { client, account, workspaceId } = useSession();
  const artifacts = useArtifacts(client, workspaceId, run.id);
  const events = useEvents(client, workspaceId, run.id);
  const approvals = useQuery(client.queries.runApprovals(workspaceId, run.id));
  const history = useQuery({
    ...client.queries.reviewComments(workspaceId, run.id),
    enabled: run.status === "rejected",
  });
  const [tab, setTab] = useState<"review" | "timeline">(() => defaultRunTab(run.status, focusDiff));
  const [drafts, setDrafts] = useState<CommentDraft[]>([]);
  const [editing, setEditing] = useState<CommentSelection>();
  const nextKey = useRef(0);
  const canReview = run.status === "awaiting_review" && !!run.headSha;
  const { locale, t } = useLocale();
  const entries = useMemo(() => runTimelineCopy(events.data ?? [], locale), [events.data, locale]);
  const online = useConnectionAvailable();
  const diff = useCachedEvidence(
    "diff",
    run.id,
    artifacts.data?.find(({ kind }) => kind === "diff"),
    !online,
  );
  const checks = artifacts.data?.find(({ kind }) => kind === "checks");
  const preview = artifacts.data?.find(
    ({ kind, truncated }) => kind === "visual_preview" && !truncated,
  );
  const preReview = artifacts.data?.find(
    ({ kind, truncated }) => kind === "ai_review" && !truncated,
  );
  const theme = useTheme();
  const showTimeline = tab === "timeline";
  const hasDiffContent = !!diff?.content.trim();
  const commit = run.mergedSha ?? run.headSha;
  const runtimeDetail = [run.subagentLabel, run.model].filter(Boolean).join(" · ");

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
        data={showTimeline ? entries : []}
        keyExtractor={eventKey}
        renderItem={renderEvent}
        ItemSeparatorComponent={TimelineGap}
        ListHeaderComponent={
          <View style={styles.header}>
            <GroupedCard>
              <GroupedRow
                icon="terminal"
                title={run.executor}
                detail={runtimeDetail || undefined}
                last={!run.branch && !commit}
                accessory={<RunStatus status={run.status} deliveryMode={run.deliveryMode} />}
              />
              {run.branch && (
                <GroupedRow
                  icon="account-tree"
                  title={t(m.botBranch)}
                  value={run.branch}
                  last={!commit}
                />
              )}
              {commit && (
                <GroupedRow icon="commit" title={t(m.botCommit)} value={commit.slice(0, 8)} last />
              )}
            </GroupedCard>
            {online && syncedAt > 0 && (
              <TrackRun
                accountId={account.id}
                workspaceId={workspaceId}
                run={run}
                syncedAt={syncedAt}
              />
            )}
            <AttachmentList ids={run.fileIds} />
            {!!run.errorCode && <Body tone="danger">{errorMessage(run.errorCode, locale)}</Body>}
            {approvals.data
              ?.filter(
                (approval) => approval.kind !== "merge_diff" && approval.status === "pending",
              )
              .map((approval) => (
                <BotApprovalCard key={approval.id} approvalId={approval.id} hideRunLink />
              ))}
            {!online && <Body tone="muted">{t(m.offlineCachedEvidence)}</Body>}
            {online && run.status === "running" && <RunInput run={run} />}
            <SegmentedControl
              label={t(m.reviewTitle)}
              values={[t(m.reviewTitle), `${t(m.timelineTitle)} (${entries.length})`]}
              selectedIndex={showTimeline ? 1 : 0}
              onSelect={(index) => setTab(index === 1 ? "timeline" : "review")}
            />
          </View>
        }
        ListEmptyComponent={
          !showTimeline ? null : events.isPending ? (
            <Pending />
          ) : events.isError ? (
            <LoadError retry={events.refetch} />
          ) : (
            <Body tone="muted">{t(m.timelineWaiting)}</Body>
          )
        }
        ListFooterComponent={
          showTimeline ? (
            events.isError && entries.length > 0 ? (
              <View style={styles.footer}>
                <LoadError retry={events.refetch} />
              </View>
            ) : null
          ) : (
            <View style={styles.footer}>
              <RunDelivery run={run} />
              {!!run.summary &&
                (run.status === "completed" ? (
                  <Section title={t(m.reviewAnswer)}>
                    <AnswerMarkdown content={run.summary} />
                    <CopyTextAction label={t(m.copyMessage)} text={run.summary} />
                  </Section>
                ) : (
                  <Section title={t(m.mobileSummary)}>
                    <Body>{run.summary}</Body>
                  </Section>
                ))}
              {artifacts.isPending && !diff && online ? (
                <Pending />
              ) : artifacts.isError && !diff ? (
                <LoadError retry={artifacts.refetch} />
              ) : (
                <>
                  <NativeAiReview content={preReview?.content} />
                  {preview && <NativeVisualPreview content={preview.content} />}
                  <Checks content={checks?.content} />
                  <AttachmentList
                    ids={(artifacts.data ?? []).flatMap((artifact) =>
                      artifact.fileId ? [artifact.fileId] : [],
                    )}
                  />
                  {hasDiffContent && diff ? (
                    <>
                      {diff.truncated && <Body>{t(m.reviewTruncatedBody)}</Body>}
                      <Diff
                        key={run.headSha ?? run.id}
                        content={diff.content}
                        truncated={diff.truncated}
                        onComment={
                          canReview && drafts.length < 50
                            ? (file) => {
                                const side = file.newPath ? "new" : "old";
                                const line = file.lines.find((item) =>
                                  side === "new"
                                    ? item.newLine !== undefined
                                    : item.oldLine !== undefined,
                                );
                                const first = (side === "new" ? line?.newLine : line?.oldLine) ?? 1;
                                setEditing({
                                  oldPath: file.oldPath ?? undefined,
                                  newPath: file.newPath ?? undefined,
                                  comment: {
                                    filePath: (file.newPath || file.oldPath)!,
                                    side,
                                    lineStart: first,
                                    lineEnd: first,
                                    body: "",
                                  },
                                });
                              }
                            : undefined
                        }
                      />
                    </>
                  ) : run.status === "completed" && run.summary ? null : (
                    <Body tone="muted">{t(m.reviewEmpty)}</Body>
                  )}
                  {canReview && editing && (
                    <NativeCommentEditor
                      key={`${editing.key ?? "new"}:${editing.comment.filePath}`}
                      selection={editing}
                      onSave={(comment) => {
                        const key = editing.key ?? ++nextKey.current;
                        setDrafts((items) =>
                          editing.key === undefined
                            ? [...items, { ...comment, key }]
                            : items.map((item) => (item.key === key ? { ...comment, key } : item)),
                        );
                        setEditing(undefined);
                      }}
                      onCancel={() => setEditing(undefined)}
                    />
                  )}
                  {history.isError && <LoadError retry={history.refetch} />}
                  <NativeCommentList
                    drafts={canReview ? drafts : []}
                    history={history.data}
                    onEdit={({ key, ...comment }) =>
                      setEditing({
                        key,
                        comment,
                        ...(comment.side === "new"
                          ? { newPath: comment.filePath }
                          : { oldPath: comment.filePath }),
                      })
                    }
                    onDelete={(key) => {
                      setDrafts((items) => items.filter((item) => item.key !== key));
                      if (editing?.key === key) setEditing(undefined);
                    }}
                  />
                  {canReview && run.errorCode === "merge_conflict" && (
                    <ResolveConflict runId={run.id} />
                  )}
                  {canReview &&
                    diff &&
                    run.headSha &&
                    (run.botId ? (
                      <BotRunReview
                        botId={run.botId}
                        runId={run.id}
                        headSha={run.headSha}
                        comments={drafts}
                      />
                    ) : (
                      <RunReview
                        run={run}
                        headSha={run.headSha}
                        truncated={diff.truncated}
                        comments={drafts}
                      />
                    ))}
                </>
              )}
            </View>
          )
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

const checkLabels = {
  passed: m.checkPassed,
  failed: m.checkFailed,
  timeout: m.checkTimeout,
};

function TimelineRow({ event }: { event: RunTimelineEntry }) {
  const { t } = useLocale();
  const [expanded, setExpanded] = useRecyclingState(false, [event.seq]);
  const { label, detail, output, status, check } = event;
  const text = [detail, output].filter(Boolean).join("\n");
  const long = text.length > 420 || text.split("\n", 7).length > 6;
  return (
    <Row
      title={label ?? event.kind}
      detail={
        long && !expanded
          ? `${Array.from(text.split("\n", 3).join("\n")).slice(0, 180).join("").trimEnd()}…`
          : text
      }
      expanded={long ? expanded : undefined}
      onPress={long ? () => setExpanded(!expanded) : undefined}
      badge={
        check ? (
          <Badge label={t(checkLabels[check])} tone={check === "passed" ? "positive" : "danger"} />
        ) : (
          status && <Badge label={status} />
        )
      }
    />
  );
}

function Checks({ content }: { content?: string }) {
  const { t } = useLocale();
  const checks = content === undefined ? undefined : parseChecks(content);
  const messages = {
    passed: m.mobileCheckPassed,
    failed: m.mobileCheckFailed,
    timeout: m.mobileCheckTimeout,
  } as const;
  return (
    <Section title={t(m.reviewChecks)}>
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
              ? m.reviewNoChecks
              : content === undefined
                ? m.reviewPendingChecks
                : m.reviewInvalidChecks,
          )}
        </Body>
      )}
    </Section>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  list: { flex: 1, width: "100%", maxWidth: 720, alignSelf: "center" },
  content: { padding: 16, paddingBottom: 32 },
  header: { gap: 14, paddingBottom: 14 },
  footer: { gap: 18 },
  gap: { height: 9 },
});
