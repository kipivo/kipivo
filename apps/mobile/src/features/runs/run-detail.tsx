import { useArtifacts, useEvents, useRun } from "@kipivo/client/react";
import { runTimelineCopy, useLocale, type RunTimelineEntry } from "@kipivo/i18n";
import { errorMessage } from "@kipivo/i18n/errors";
import * as m from "@kipivo/i18n/messages";
import { CommandLineIcon, GitBranchIcon, GitCommitIcon } from "@kipivo/icons";
import type { RpcOutput, UnifiedDiffFile } from "@kipivo/protocol";
import { FlashList, useRecyclingState, type ListRenderItem } from "@shopify/flash-list";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { AttachmentList } from "../../attachments";
import { BotApprovalCard } from "../../bots/approval-card";
import { defaultRunTab } from "../../bots/messages";
import { useCachedEvidence, useConnectionAvailable } from "../../offline-store";
import {
  NativeCommentEditor,
  NativeCommentList,
  type CommentDraft,
  type CommentSelection,
} from "../../review-comments";
import { TrackRun } from "../../run-activity/activity";
import { RunInput } from "../../run-input";
import { BotRunReview, RunReview, ResolveConflict } from "../../run-review";
import { RunStatus } from "../../run-status";
import { useSession } from "../../session";
import { useTheme } from "../../theme";
import {
  Badge,
  Body,
  GroupedCard,
  GroupedRow,
  LoadError,
  Pending,
  Row,
  Screen,
  SegmentedControl,
} from "../../ui";
import { RunDetailEvidence } from "./run-detail-evidence";

export function RunDetails({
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
  const theme = useTheme();
  const showTimeline = tab === "timeline";
  const commit = run.mergedSha ?? run.headSha;
  const runtimeDetail = [run.subagentLabel, run.model].filter(Boolean).join(" · ");

  function startComment(file: UnifiedDiffFile) {
    const side = file.newPath ? "new" : "old";
    const line = file.lines.find((item) =>
      side === "new" ? item.newLine !== undefined : item.oldLine !== undefined,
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
                icon={CommandLineIcon}
                title={run.executor}
                detail={runtimeDetail || undefined}
                last={!run.branch && !commit}
                accessory={<RunStatus status={run.status} deliveryMode={run.deliveryMode} />}
              />
              {run.branch && (
                <GroupedRow
                  icon={GitBranchIcon}
                  title={t(m.botBranch)}
                  value={run.branch}
                  last={!commit}
                />
              )}
              {commit && (
                <GroupedRow
                  icon={GitCommitIcon}
                  title={t(m.botCommit)}
                  value={commit.slice(0, 8)}
                  last
                />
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
              <RunDetailEvidence
                run={run}
                online={online}
                artifacts={artifacts}
                diff={diff}
                onComment={canReview && drafts.length < 50 ? startComment : undefined}
              >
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
              </RunDetailEvidence>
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

const styles = StyleSheet.create({
  screen: { flex: 1 },
  list: { flex: 1, width: "100%", maxWidth: 720, alignSelf: "center" },
  content: { padding: 16, paddingBottom: 32 },
  header: { gap: 14, paddingBottom: 14 },
  footer: { gap: 18 },
  gap: { height: 9 },
});
