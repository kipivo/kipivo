import * as m from "@kipivo/i18n/messages";
import { keys } from "@kipivo/client/react";
import { useLocale } from "@kipivo/i18n";
import { actionErrorMessage, errorMessage } from "@kipivo/i18n/errors";
import { reviewRestoreResult } from "@kipivo/i18n/messages";
import { isTerminal, prompt, type RpcOutput } from "@kipivo/protocol";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useState } from "react";
import { Alert, Text, View } from "react-native";
import { CopyTextAction } from "./copy-text-action";
import { useSession } from "./session";
import { useTheme } from "./theme";
import { Action, Body, Field, Section } from "./ui";

type Run = RpcOutput["runs"]["get"];

export function RunDelivery({ run }: { run: Run }) {
  const completed = run.status === "completed";
  const canRestore = isTerminal(run.status) && !!run.checkpointSha;
  if (!completed && !canRestore) return null;
  return (
    <Section>
      {completed && <CompletedDelivery run={run} />}
      {canRestore && <RestoreCheckpoint run={run} />}
    </Section>
  );
}

function CompletedDelivery({ run }: { run: Run }) {
  const { locale, t } = useLocale();
  const { client, workspaceId } = useSession();
  const cache = useQueryClient();
  const router = useRouter();
  const theme = useTheme();
  const [editing, setEditing] = useState(false);
  const [feedback, setFeedback] = useState("");
  const keepBranch = run.deliveryMode === "keep_branch";
  const branch = keepBranch ? run.branch : null;
  // The Runner creates a fixed branch ref. Copy only the expected ref for this run.
  const checkout = branch === `kipivo/${run.id}` ? `git checkout ${branch}` : undefined;
  const followUp = useMutation({
    mutationFn: (content: string) => client.rpc.runs.followUp({ runId: run.id, feedback: content }),
    onSuccess: (next) => {
      void cache.invalidateQueries({ queryKey: keys.workspace(workspaceId) });
      router.replace({
        pathname: "/runs/[runId]",
        params: { taskId: next.taskId, runId: next.id, workspaceId },
      });
    },
  });
  const validated = prompt.safeParse(feedback);
  return (
    <>
      {branch && (
        <View style={{ gap: 8 }}>
          <Text selectable style={{ color: theme.ink, fontFamily: theme.mono }}>
            {branch}
          </Text>
          {checkout && <CopyTextAction label={t(m.reviewCopyCheckout)} text={checkout} />}
        </View>
      )}
      {editing ? (
        <>
          <Field
            label={t(m.reviewFeedback)}
            value={feedback}
            onChangeText={setFeedback}
            maxLength={32_000}
            multiline
            autoFocus
            editable={!followUp.isPending}
          />
          <Action
            label={t(m.reviewContinue)}
            disabled={followUp.isPending || !validated.success}
            onPress={() => {
              if (validated.success) followUp.mutate(validated.data);
            }}
          />
          <Action
            label={t(m.reviewCancel)}
            kind="secondary"
            disabled={followUp.isPending}
            onPress={() => {
              setEditing(false);
              followUp.reset();
            }}
          />
          {followUp.error && (
            <Body tone="danger">{actionErrorMessage(followUp.error, locale)}</Body>
          )}
        </>
      ) : (
        <Action
          label={t(keepBranch ? m.reviewFollowUpBranch : m.reviewFollowUp)}
          kind="secondary"
          onPress={() => setEditing(true)}
        />
      )}
    </>
  );
}

function RestoreCheckpoint({ run }: { run: Run }) {
  const { locale, t } = useLocale();
  const { client, workspaceId } = useSession();
  const cache = useQueryClient();
  const restore = useMutation({
    mutationFn: () => client.rpc.runs.restoreCheckpoint({ runId: run.id }),
    onSuccess: () => cache.invalidateQueries({ queryKey: keys.workspace(workspaceId) }),
  });
  if (
    run.checkpointRestoreStatus === "restored" &&
    run.checkpointRestoreBranch &&
    run.checkpointSha
  )
    return (
      <Body>
        {t(reviewRestoreResult, { branch: run.checkpointRestoreBranch, sha: run.checkpointSha })}
      </Body>
    );

  const pending = restore.isPending || run.checkpointRestoreStatus === "pending";
  return (
    <>
      <Action
        label={t(pending ? m.reviewRestorePending : m.reviewRestoreCheckpoint)}
        kind="secondary"
        disabled={pending}
        onPress={() =>
          Alert.alert(t(m.reviewRestoreCheckpoint), t(m.reviewRestoreConfirm), [
            { text: t(m.reviewCancel), style: "cancel" },
            { text: t(m.reviewRestoreCheckpoint), onPress: () => restore.mutate() },
          ])
        }
      />
      {restore.error ? (
        <Body tone="danger">{actionErrorMessage(restore.error, locale)}</Body>
      ) : (
        run.checkpointRestoreError && (
          <Body tone="danger">{errorMessage(run.checkpointRestoreError, locale)}</Body>
        )
      )}
    </>
  );
}
