import { keys } from "@kipivo/client/react";
import { useLocale } from "@kipivo/i18n";
import { actionErrorMessage } from "@kipivo/i18n/errors";
import * as m from "@kipivo/i18n/messages";
import { canTransition, isTerminal, type RpcOutput } from "@kipivo/protocol";
import { FlashList, type FlashListRef, type ListRenderItem } from "@shopify/flash-list";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import { Alert, KeyboardAvoidingView, Platform, StyleSheet, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useSession } from "../session";
import { useTheme } from "../theme";
import { Action, LoadError, Pending } from "../ui";
import { BotApprovalCard } from "./approval-card";
import { BotComposer, OutboxRow, type OutboxMessage } from "./composer";
import { ConversationContext, ConversationLiveWork } from "./conversation-context";
import { MessageRow } from "./conversation-message";
import { cacheSentMessage, conversationOptions, newestMessages, type BotMessage } from "./messages";
import { BotWelcome } from "./welcome";

type ConversationRow =
  | { kind: "focused"; approvalId: string }
  | { kind: "message"; message: BotMessage }
  | { kind: "outbox"; message: OutboxMessage };

export function Conversation({
  bot,
  approvalId,
}: {
  bot: RpcOutput["bots"]["get"];
  approvalId?: string;
}) {
  const { client, workspaceId } = useSession();
  const { locale, t } = useLocale();
  const theme = useTheme();
  const router = useRouter();
  const cache = useQueryClient();
  const options = conversationOptions(client, workspaceId, bot.id);
  const history = useInfiniteQuery(options);
  const projects = useQuery(client.queries.projects(workspaceId));
  const activity = useQuery(client.queries.botActivity(workspaceId));
  const [outbox, setOutbox] = useState<OutboxMessage[]>([]);
  const [draft, setDraft] = useState("");
  const sequence = useRef(0);
  const list = useRef<FlashListRef<ConversationRow>>(null);
  const viewport = useRef<ComponentRef<typeof View>>(null);
  const composerInput = useRef<ComponentRef<typeof TextInput>>(null);
  const [keyboardOffset, setKeyboardOffset] = useState(0);

  const send = useMutation({
    scope: { id: `bot-message:${bot.id}` },
    mutationFn: ({
      content,
      dispatch,
      fileIds,
      executor,
      model,
      profile,
      flowMode,
    }: OutboxMessage) =>
      client.rpc.messages.send({
        botId: bot.id,
        content,
        dispatch,
        fileIds,
        executor,
        model,
        profile,
        flowMode,
      }),
    onSuccess: ({ message }, entry) => {
      cache.setQueryData(options.queryKey, (current) => cacheSentMessage(current, message));
      dismiss(entry.id);
      void cache.invalidateQueries({ queryKey: keys.workspace(workspaceId) });
    },
    onError: (cause, entry) => {
      setOutbox((queue) =>
        queue.map((row) => (row.id === entry.id ? { ...row, error: { cause } } : row)),
      );
    },
  });

  const stopWork = useMutation({
    mutationFn: async (target: { kind: "turn" | "run"; id: string }) => {
      if (target.kind === "turn")
        await client.rpc.messages.stop({ botId: bot.id, messageId: target.id });
      else await client.rpc.runs.cancel({ runId: target.id });
    },
    onSuccess: () => void cache.invalidateQueries({ queryKey: keys.workspace(workspaceId) }),
    onError: (error) => Alert.alert(t(m.botStopTurn), actionErrorMessage(error, locale)),
  });

  useEffect(() => {
    if (approvalId) void list.current?.scrollToEnd({ animated: false });
  }, [approvalId]);

  const dismiss = useCallback((id: number) => {
    setOutbox((queue) => queue.filter((entry) => entry.id !== id));
  }, []);

  function queueMessage(message: Omit<OutboxMessage, "id" | "error">) {
    const entry = { ...message, id: ++sequence.current };
    setOutbox((queue) => [entry, ...queue]);
    void list.current?.scrollToEnd({ animated: false });
    send.mutate(entry);
  }

  const mutate = send.mutate;
  const retryMessage = useCallback(
    (entry: OutboxMessage) => {
      setOutbox((queue) =>
        queue.map((row) => (row.id === entry.id ? { ...row, error: undefined } : row)),
      );
      mutate(entry);
    },
    [mutate],
  );

  const pages = history.data?.pages;
  const messages = useMemo(
    () => newestMessages(pages ?? [], approvalId).reverse(),
    [pages, approvalId],
  );
  const rows = useMemo<ConversationRow[]>(
    () => [
      ...messages.map((message) => ({ kind: "message" as const, message })),
      ...[...outbox].reverse().map((message) => ({ kind: "outbox" as const, message })),
      ...(approvalId ? [{ kind: "focused" as const, approvalId }] : []),
    ],
    [messages, approvalId, outbox],
  );

  const projectName = projects.data?.find(({ id }) => id === bot.defaultProjectId)?.name;
  const botRuns = activity.data?.runs.filter(({ botId }) => botId === bot.id) ?? [];
  const activeRun = botRuns[0];
  const activeTurns = messages.filter(
    ({ cloudTurnStatus }) => cloudTurnStatus === "queued" || cloudTurnStatus === "running",
  );
  const executingRuns = botRuns.filter(
    ({ status }) => !isTerminal(status) && status !== "awaiting_review",
  );
  const cancellableRun = executingRuns.find(({ status }) =>
    canTransition(status, status === "queued" ? "cancelled" : "cancelling"),
  );
  const liveCount = activeTurns.length + executingRuns.length;
  const stopTarget = activeTurns.at(-1)
    ? ({ kind: "turn", id: activeTurns.at(-1)!.id } as const)
    : cancellableRun
      ? ({ kind: "run", id: cancellableRun.id } as const)
      : undefined;

  const runtimeLabel = [bot.defaultExecutor, bot.defaultModel].filter(Boolean).join(" · ");
  const closeLabel = t(m.mobileClose);
  const renderRow = useCallback<ListRenderItem<ConversationRow>>(
    ({ item }) => {
      switch (item.kind) {
        case "focused":
          return (
            <View style={styles.group}>
              <BotApprovalCard
                key={item.approvalId}
                botId={bot.id}
                approvalId={item.approvalId}
                focused
              />
              <Action
                kind="secondary"
                label={closeLabel}
                onPress={() => router.setParams({ approvalId: "" })}
              />
            </View>
          );
        case "outbox":
          return (
            <OutboxRow
              message={item.message}
              retry={() => retryMessage(item.message)}
              dismiss={() => dismiss(item.message.id)}
            />
          );
        case "message":
          return <MessageRow message={item.message} />;
      }
    },
    [bot.id, closeLabel, dismiss, retryMessage, router],
  );

  return (
    <View
      ref={viewport}
      collapsable={false}
      style={styles.fill}
      onLayout={
        Platform.OS === "ios"
          ? () => viewport.current?.measureInWindow((_, y) => setKeyboardOffset(y))
          : undefined
      }
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        keyboardVerticalOffset={keyboardOffset}
        style={styles.fill}
      >
        <SafeAreaView
          edges={["bottom", "left", "right"]}
          style={[styles.fill, { backgroundColor: theme.canvas }]}
        >
          {(projectName || runtimeLabel || activeRun) && (
            <ConversationContext
              projectName={projectName}
              runtimeLabel={runtimeLabel}
              activeRun={activeRun}
            />
          )}
          <FlashList
            ref={list}
            style={styles.list}
            contentContainerStyle={styles.history}
            data={rows}
            maintainVisibleContentPosition={bottomAnchored}
            keyboardDismissMode="on-drag"
            keyboardShouldPersistTaps="handled"
            keyExtractor={conversationRowKey}
            getItemType={conversationRowType}
            renderItem={renderRow}
            ItemSeparatorComponent={ConversationGap}
            ListEmptyComponent={
              history.isPending ? (
                <Pending />
              ) : !history.isError ? (
                <BotWelcome
                  bot={bot}
                  projectName={projectName}
                  onPickPrompt={(text) => {
                    setDraft(text);
                    composerInput.current?.focus();
                  }}
                />
              ) : undefined
            }
            ListHeaderComponentStyle={olderMessagesSpacing}
            ListHeaderComponent={
              history.isError && !history.isFetchNextPageError ? (
                <LoadError retry={history.refetch} />
              ) : history.hasNextPage ? (
                <Action
                  kind="secondary"
                  label={t(
                    history.isFetchNextPageError
                      ? m.mobileRetry
                      : history.isFetchingNextPage
                        ? m.botLoadingOlder
                        : m.botLoadOlder,
                  )}
                  disabled={history.isFetching}
                  onPress={() => void history.fetchNextPage()}
                />
              ) : undefined
            }
          />
          {liveCount > 0 && (
            <ConversationLiveWork
              count={liveCount}
              stopping={stopWork.isPending}
              onStop={stopTarget ? () => stopWork.mutate(stopTarget) : undefined}
            />
          )}
          <BotComposer
            botName={bot.name}
            canDispatch={!!bot.defaultProjectId}
            projectId={bot.defaultProjectId}
            preferredRunnerId={bot.preferredRunnerId}
            sandbox={!!bot.sandboxComputerId}
            defaultExecutor={bot.defaultExecutor}
            defaultModel={bot.defaultModel}
            cloud={bot.runtimeMode === "cloud_pi"}
            draft={draft}
            onDraftChange={setDraft}
            inputRef={composerInput}
            onOpenSettings={() =>
              router.push({
                pathname: "/bots/[botId]/settings",
                params: { botId: bot.id, workspaceId },
              })
            }
            send={queueMessage}
          />
        </SafeAreaView>
      </KeyboardAvoidingView>
    </View>
  );
}

const bottomAnchored = {
  startRenderingFromBottom: true,
  autoscrollToBottomThreshold: 0.15,
  animateAutoScrollToBottom: false,
};
const conversationRowKey = (row: ConversationRow) =>
  row.kind === "focused" ? `focus:${row.approvalId}` : `${row.kind}:${row.message.id}`;
const conversationRowType = (row: ConversationRow) =>
  row.kind === "message" ? row.message.kind : row.kind;
const olderMessagesSpacing = { marginBottom: 12 };

function ConversationGap() {
  return <View style={styles.gap} />;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  list: { flex: 1, width: "100%", maxWidth: 720, alignSelf: "center" },
  history: { paddingHorizontal: 14, paddingVertical: 14 },
  gap: { height: 14 },
  group: { gap: 8 },
});
