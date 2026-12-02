import * as m from "@kipivo/i18n/messages";
import { keys } from "@kipivo/client/react";
import { actionErrorMessage } from "@kipivo/i18n/errors";
import { useLocale } from "@kipivo/i18n";
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { useRouter } from "expo-router";
import { lazy, Suspense, useState } from "react";
import { StyleSheet, View } from "react-native";
import { NativeAiReview } from "../run-evidence";
import { useConnectionAvailable, useOfflineDraft } from "../offline-store";
import { NativeApprove } from "../native-approve";
import type { ReviewComment } from "../review-comments";
import { usePreferences } from "../preferences";
import { useSession } from "../session";
import { useTheme } from "../theme";
import { Action, Badge, Body, Field, LoadError, Pending } from "../ui";

import { AnswerApproval, ApprovalEvidence } from "./approval-interaction";
import { approvalDecision, type Approval, type ApprovalChoice, type Decision } from "./decision";
const SandboxRoom = lazy(() => import("./sandbox-room"));
const kindLabels = {
  merge_diff: m.approvalKindMergeDiff,
  shell_command: m.approvalKindShellCommand,
  external_action: m.approvalKindExternalAction,
  human_takeover: m.approvalKindHumanTakeover,
  agent_question: m.approvalKindAgentQuestion,
  plan_review: m.approvalKindPlanReview,
} satisfies Record<Approval["kind"], typeof m.approvalKindMergeDiff>;
const statusLabels = {
  pending: m.approvalStatusPending,
  approved: m.approvalStatusApproved,
  rejected: m.approvalStatusRejected,
  expired: m.approvalStatusExpired,
  resolved_locally: m.approvalStatusResolvedLocally,
} satisfies Record<Approval["status"], typeof m.approvalStatusPending>;
const targetLabels = {
  tool: m.approvalTargetTool,
  command: m.approvalTargetCommand,
  domain: m.approvalTargetDomain,
};
const takeoverReasonLabels = {
  login: m.computerReasonLogin,
  captcha: m.computerReasonCaptcha,
  passkey: m.computerReasonPasskey,
  payment: m.computerReasonPayment,
};
const statusTone = {
  pending: "warning",
  approved: "positive",
  rejected: "muted",
  expired: "muted",
  resolved_locally: "muted",
} as const;

export function BotApprovalCard({
  botId,
  approvalId,
  focused,
  hideRunLink,
  inlineComments,
}: {
  botId?: string;
  approvalId: string;
  focused?: boolean;
  hideRunLink?: boolean;
  inlineComments?: ReviewComment[];
}) {
  const { client, workspaceId } = useSession();
  const { t } = useLocale();
  const approval = useQuery(client.queries.approval(workspaceId, approvalId));
  if (approval.isPending) return <Pending />;
  if (!approval.data) {
    return focused &&
      approval.error &&
      "code" in approval.error &&
      approval.error.code === "NOT_FOUND" ? (
      <Body tone="muted">{t(m.approvalUnavailable)}</Body>
    ) : (
      <LoadError retry={approval.refetch} />
    );
  }
  if (
    (botId !== undefined && approval.data.botId !== botId) ||
    approval.data.workspaceId !== workspaceId
  ) {
    return <Body tone="muted">{t(m.approvalUnavailable)}</Body>;
  }
  return (
    <ApprovalCard
      approval={approval.data}
      focused={focused}
      hideRunLink={hideRunLink}
      inlineComments={inlineComments}
    />
  );
}

function ApprovalCard({
  approval,
  focused,
  hideRunLink,
  inlineComments,
}: {
  approval: Approval;
  focused?: boolean;
  hideRunLink?: boolean;
  inlineComments?: ReviewComment[];
}) {
  const { client, workspaceId } = useSession();
  const {
    preferences: { haptics },
  } = usePreferences();
  const { locale, t } = useLocale();
  const theme = useTheme();
  const router = useRouter();
  const cache = useQueryClient();
  const online = useConnectionAvailable();
  const draft = useOfflineDraft("feedback:" + (approval.runId ?? approval.id));
  const [confirming, setConfirming] = useState<ApprovalChoice | undefined>(() =>
    draft.persisted ? "reject" : undefined,
  );
  const [temporaryFeedback, setTemporaryFeedback] = useState("");
  const [issueConfirmed, setIssueConfirmed] = useState(false);
  const feedback = approval.kind === "merge_diff" ? draft.draft.text : temporaryFeedback;
  const setFeedback = (text: string) =>
    approval.kind === "merge_diff"
      ? draft.save({ title: "", text, runId: approval.runId ?? undefined })
      : setTemporaryFeedback(text);
  const [roomOpen, setRoomOpen] = useState(false);
  const mutationKey = [...keys.approval(workspaceId, approval.id), "decide"];
  const busy = useIsMutating({ mutationKey, exact: true }) > 0;
  const decision = useMutation({
    mutationKey,
    mutationFn: (input: Decision) =>
      client.rpc.approvals.decide({ approvalId: approval.id, ...input }),
    onSuccess: async (updated, input) => {
      if (input.decision === "reject" && updated.status === "rejected") draft.clear(draft.draft);
      const queryKey = keys.approval(workspaceId, updated.id);
      await cache.cancelQueries({ queryKey });
      cache.setQueryData(queryKey, updated);
      if (haptics)
        void Haptics.notificationAsync(
          updated.status === "approved"
            ? Haptics.NotificationFeedbackType.Success
            : Haptics.NotificationFeedbackType.Warning,
        ).catch(() => undefined);
      setConfirming(undefined);
      setTemporaryFeedback("");
      void cache.invalidateQueries({ queryKey: keys.workspace(workspaceId) });
    },
    onError: () => {
      if (haptics)
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(
          () => undefined,
        );
      void cache.invalidateQueries({ queryKey: keys.workspace(workspaceId) });
    },
  });
  const {
    target,
    description,
    headSha,
    requiresTruncationConfirmation: truncated,
    takeoverReason,
    computerId,
  } = approval.payload;
  const { runId } = approval;
  const merge = approval.kind === "merge_diff";
  const answer = approval.kind === "agent_question" || approval.kind === "plan_review";
  const takeover = approval.kind === "human_takeover";
  const pending = approval.status === "pending";
  const artifacts = useQuery({
    ...client.queries.artifacts(workspaceId, runId ?? approval.id),
    enabled: merge && pending && !!runId && !hideRunLink,
  });
  const preReview = artifacts.data?.find(
    ({ kind, truncated }) => kind === "ai_review" && !truncated,
  );
  const canApprove = !merge || !!headSha;

  function startApproval(choice: "approve" | "keep_branch" = "approve") {
    if (busy || !pending || !canApprove || !online) return;
    setIssueConfirmed(false);
    if (truncated || (choice === "approve" && approval.payload.issueTransition)) {
      setConfirming(choice);
    } else {
      const input = approvalDecision(approval, choice, false);
      if (input) decision.mutate(input);
    }
  }

  function confirm() {
    if (busy || !confirming || !online) return;
    const input = approvalDecision(approval, confirming, true, feedback);
    if (input)
      decision.mutate({
        ...input,
        ...(confirming === "approve" &&
          approval.payload.issueTransition &&
          issueConfirmed && { confirmIssueTransition: true }),
        ...(merge && input.decision === "reject" && !!inlineComments?.length && { inlineComments }),
      });
  }

  return (
    <View
      style={[
        styles.card,
        { backgroundColor: theme.panel, borderColor: focused ? theme.accent : theme.line },
      ]}
    >
      <View style={styles.metadata}>
        <Body>{t(kindLabels[approval.kind])}</Body>
        <Badge label={t(statusLabels[approval.status])} tone={statusTone[approval.status]} />
      </View>
      {!hideRunLink && <NativeAiReview content={preReview?.content} />}
      {takeover && takeoverReason && <Body>{t(takeoverReasonLabels[takeoverReason])}</Body>}
      {!!description && <Body>{description}</Body>}
      <Body tone="muted">
        {t(targetLabels[target.kind])} · {target.value}
      </Body>
      {approval.source === "terminal_hook" && (
        <Body tone="muted">
          {[
            t(m.approvalTerminalSource),
            approval.terminalMeta?.agent,
            approval.terminalMeta?.projectName,
          ]
            .filter(Boolean)
            .join(" · ")}
        </Body>
      )}
      <ApprovalEvidence approval={approval} />
      {!!headSha && (
        <Body tone="muted">
          {t(m.reviewHead)} · {headSha.slice(0, 12)}
        </Body>
      )}
      {pending && approval.expiresAt && (
        <Body tone="muted">
          {t(m.approvalExpires)} · {new Date(approval.expiresAt).toLocaleString(locale)}
        </Body>
      )}
      {runId && !hideRunLink && (
        <Action
          kind="secondary"
          label={t(m.botReviewRun)}
          onPress={() => router.push({ pathname: "/runs/[runId]", params: { runId, workspaceId } })}
        />
      )}
      {takeover && !!computerId && pending && (
        <Action label={t(m.computerOpenRoom)} onPress={() => setRoomOpen(true)} />
      )}
      {roomOpen && (
        <Suspense fallback={<Pending />}>
          <SandboxRoom approval={approval} onClose={() => setRoomOpen(false)} />
        </Suspense>
      )}
      {pending && !takeover && (
        <View style={[styles.controls, { borderColor: theme.line }]}>
          {truncated && confirming !== "reject" && <Body>{t(m.reviewTruncatedBody)}</Body>}
          {answer ? (
            <AnswerApproval
              approval={approval}
              busy={busy}
              submit={(input) => {
                if (!busy) decision.mutate(input);
              }}
            />
          ) : confirming ? (
            <>
              {confirming === "approve" && approval.payload.issueTransition && (
                <Action
                  kind={issueConfirmed ? "primary" : "secondary"}
                  label={
                    t(m.issuesConfirmTransition) + " · " + approval.payload.issueTransition.target
                  }
                  onPress={() => setIssueConfirmed((value) => !value)}
                />
              )}
              {!!draft.persisted && (
                <Body tone="muted">{t(online ? m.offlineReady : m.offlineDraft)}</Body>
              )}
              {confirming === "reject" ? (
                (merge || approval.payload.acceptsNote) && (
                  <Field
                    label={t(merge ? m.approvalFeedback : m.approvalNote)}
                    maxLength={merge ? 32_000 : 4096}
                    multiline
                    value={feedback}
                    onChangeText={setFeedback}
                  />
                )
              ) : confirming === "allow" ? (
                <Body>{t(m.approvalAllowHint)}</Body>
              ) : null}
              <View style={styles.actions}>
                <Action
                  kind="secondary"
                  label={t(m.approvalCancel)}
                  disabled={busy}
                  onPress={() => {
                    setConfirming(undefined);
                    decision.reset();
                  }}
                />
                <Action
                  label={t(
                    confirming === "reject"
                      ? m.approvalConfirmReject
                      : confirming === "allow"
                        ? m.approvalConfirmAllow
                        : confirming === "keep_branch"
                          ? m.reviewKeepBranch
                          : m.reviewConfirm,
                  )}
                  disabled={busy}
                  onPress={confirm}
                />
              </View>
            </>
          ) : (
            <View style={styles.actions}>
              <NativeApprove
                label={t(merge ? m.reviewApprove : m.approvalApprove)}
                disabled={busy || !canApprove}
                onPress={() => startApproval()}
              />
              {merge && (
                <Action
                  kind="secondary"
                  label={t(m.reviewKeepBranch)}
                  disabled={busy || !canApprove}
                  onPress={() => startApproval("keep_branch")}
                />
              )}
              <Action
                kind="secondary"
                label={t(merge ? m.reviewReject : m.approvalReject)}
                disabled={busy}
                onPress={() => setConfirming("reject")}
              />
              <Action
                kind="secondary"
                label={t(m.approvalAllow)}
                disabled={busy || !canApprove}
                onPress={() => setConfirming("allow")}
              />
            </View>
          )}
        </View>
      )}
      {decision.error && pending && (
        <View accessibilityLiveRegion="polite">
          <Body tone="danger">{actionErrorMessage(decision.error, locale)}</Body>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: 12, padding: 12, gap: 8 },
  metadata: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  controls: { gap: 8, paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
});
