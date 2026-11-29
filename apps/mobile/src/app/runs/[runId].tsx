import { AttachmentList } from "../../attachments";
import { useApproveRun, useArtifacts, useEvents, useRejectRun, useRun } from "@kipivo/client/react";
import { runTimelineCopy, type RunTimelineEntry } from "@kipivo/i18n";
import { actionErrorMessage, errorMessage } from "@kipivo/i18n/errors";
import { id, parseChecks, prompt, type RpcOutput } from "@kipivo/protocol";
import { useLocale } from "@kipivo/i18n";
import { useQuery } from "@tanstack/react-query";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useMemo, useState } from "react";
import { Alert, View } from "react-native";
import { BotApprovalCard } from "../../bots/approval-card";
import { Diff } from "../../diff";
import { NativeApprove } from "../../native-approve";
import { RunStatus } from "../../run-status";
import { useSession } from "../../session";
import {
  Action,
  Badge,
  Body,
  Field,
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
  return (
    <Screen>
      {runId.success ? (
        <Details key={runId.data} runId={runId.data} taskId={taskId.data} />
      ) : (
        <LoadError />
      )}
    </Screen>
  );
}

function Details({ runId, taskId }: { runId: string; taskId?: string }) {
  const { client, workspaceId } = useSession();
  const query = useRun(client, workspaceId, runId);
  if (query.isPending) return <Pending />;
  if (query.isError) return <LoadError retry={query.refetch} />;
  if (taskId && taskId !== query.data.taskId) return <LoadError />;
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
  return (
    <>
      <Section title={t("mobile.summary")}>
        <AttachmentList ids={run.fileIds} />
        <Row
          title={run.executor}
          detail={run.model ?? undefined}
          badge={<RunStatus status={run.status} />}
        />
        {!!run.summary && <Body>{run.summary}</Body>}
        {!!run.errorCode && <Body tone="danger">{errorMessage(run.errorCode, locale)}</Body>}
      </Section>
      <Section title={t("timeline.title")}>
        {events.isPending ? (
          <Pending />
        ) : events.isError ? (
          <LoadError retry={events.refetch} />
        ) : entries.length ? (
          entries.slice(-30).map((entry) => <TimelineRow key={entry.seq} event={entry} />)
        ) : (
          <Body tone="muted">{t("timeline.waiting")}</Body>
        )}
      </Section>
      {artifacts.isPending ? (
        <Pending />
      ) : artifacts.isError ? (
        <LoadError retry={artifacts.refetch} />
      ) : (
        <>
          <Checks content={checks?.content} />
          <AttachmentList
            ids={artifacts.data.flatMap((artifact) => (artifact.fileId ? [artifact.fileId] : []))}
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
    </>
  );
}

function TimelineRow({ event }: { event: RunTimelineEntry }) {
  const t = useCopy();
  const [expanded, setExpanded] = useState(false);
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
  function confirm() {
    if (!truncated) {
      approve.mutate({ runId: run.id, headSha });
      return;
    }
    Alert.alert(t("review.truncatedTitle"), t("review.truncatedBody"), [
      { text: t("review.cancel"), style: "cancel" },
      {
        text: t("review.confirm"),
        onPress: () => approve.mutate({ runId: run.id, headSha, confirmTruncated: true }),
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
      <NativeApprove label={t("review.approve")} disabled={busy || revising} onPress={confirm} />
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
