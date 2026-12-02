import * as m from "@kipivo/i18n/messages";
import { FlashList, type FlashListRef, type ListRenderItem } from "@shopify/flash-list";
import { describeCheckpointRestore, useLocale } from "@kipivo/i18n";
import { actionErrorMessage, botLimitMessage } from "@kipivo/i18n/errors";
import { subagentResult } from "@kipivo/protocol";
import { keys } from "@kipivo/client/react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Stack, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import { KeyboardAvoidingView, Platform, StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useSession } from "../session";
import { useTheme } from "../theme";
import { Action, Body, LoadError, Pending, Screen, Section } from "../ui";
import { BotApprovalCard } from "./approval-card";
import { AttachmentList } from "../attachments";
import { BotComposer, OutboxRow, type OutboxMessage } from "./composer";
import { cacheSentMessage, conversationOptions, newestMessages, type BotMessage } from "./messages";
import { RunStatus } from "../run-status";
import { AnswerMarkdown } from "../answer-markdown";
import { BotRunCard } from "./run-card";

type ConversationRow =
  | { kind: "focused"; approvalId: string }
  | { kind: "message"; message: BotMessage }
  | { kind: "outbox"; message: OutboxMessage };

export function BotConversation({ botId, approvalId }: { botId: string; approvalId?: string }) {
  const { client, workspaceId } = useSession();
  const router = useRouter();
  const { t } = useLocale();
  const bot = useQuery(client.queries.bot(workspaceId, botId));
  if (bot.isPending)
    return (
      <Screen>
        <Pending />
      </Screen>
    );
  if (!bot.data)
    return (
      <Screen>
        <LoadError retry={bot.refetch} />
      </Screen>
    );
  if (bot.data.workspaceId !== workspaceId)
    return (
      <Screen>
        <LoadError />
      </Screen>
    );

  return (
    <>
      <Stack.Screen
        options={{
          title: bot.data.name,
          headerRight: () => (
            <Action
              label={t(m.botSettingsTitle)}
              kind="secondary"
              onPress={() =>
                router.push({ pathname: "/bots/[botId]/settings", params: { botId, workspaceId } })
              }
            />
          ),
        }}
      />
      <Conversation
        botId={botId}
        botName={bot.data.name}
        canDispatch={!!bot.data.defaultProjectId}
        projectId={bot.data.defaultProjectId}
        preferredRunnerId={bot.data.preferredRunnerId}
        sandbox={!!bot.data.sandboxComputerId}
        defaultExecutor={bot.data.defaultExecutor}
        defaultModel={bot.data.defaultModel}
        cloud={bot.data.runtimeMode === "cloud_pi"}
        approvalId={approvalId}
      />
    </>
  );
}

function Conversation({
  botId,
  botName,
  canDispatch,
  projectId,
  preferredRunnerId,
  sandbox,
  defaultExecutor,
  defaultModel,
  cloud,
  approvalId,
}: {
  botId: string;
  botName: string;
  canDispatch: boolean;
  projectId: string | null;
  preferredRunnerId: string | null;
  sandbox: boolean;
  defaultExecutor: string;
  defaultModel: string | null;
  cloud: boolean;
  approvalId?: string;
}) {
  const { client, workspaceId } = useSession();
  const { t } = useLocale();
  const theme = useTheme();
  const router = useRouter();
  const cache = useQueryClient();
  const options = conversationOptions(client, workspaceId, botId);
  const history = useInfiniteQuery(options);
  const [outbox, setOutbox] = useState<OutboxMessage[]>([]);
  const sequence = useRef(0);
  const list = useRef<FlashListRef<ConversationRow>>(null);
  const viewport = useRef<ComponentRef<typeof View>>(null);
  const [keyboardOffset, setKeyboardOffset] = useState(0);
  const send = useMutation({
    scope: { id: `bot-message:${botId}` },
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
        botId,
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
  const rows = useMemo<ConversationRow[]>(
    () => [
      ...newestMessages(pages ?? [], approvalId)
        .reverse()
        .map((message) => ({ kind: "message" as const, message })),
      ...[...outbox].reverse().map((message) => ({ kind: "outbox" as const, message })),
      ...(approvalId ? [{ kind: "focused" as const, approvalId }] : []),
    ],
    [pages, approvalId, outbox],
  );
  const closeLabel = t(m.mobileClose);
  const renderRow = useCallback<ListRenderItem<ConversationRow>>(
    ({ item }) => {
      switch (item.kind) {
        case "focused":
          return (
            <View style={styles.group}>
              <BotApprovalCard
                key={item.approvalId}
                botId={botId}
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
          return <MessageRow message={item.message} botName={botName} />;
      }
    },
    [botId, botName, closeLabel, dismiss, retryMessage, router],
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
                <Body tone="muted">{t(m.botEmptyMessages)}</Body>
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
          <BotComposer
            botName={botName}
            canDispatch={canDispatch}
            projectId={projectId}
            preferredRunnerId={preferredRunnerId}
            sandbox={sandbox}
            defaultExecutor={defaultExecutor}
            defaultModel={defaultModel}
            cloud={cloud}
            send={queueMessage}
          />
        </SafeAreaView>
      </KeyboardAvoidingView>
    </View>
  );
}

function MessageRow({ message, botName }: { message: BotMessage; botName: string }) {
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
  return (
    <View
      style={[
        styles.message,
        sent && {
          alignSelf: "flex-end",
          backgroundColor: theme.panel,
          borderColor: theme.line,
          borderWidth: StyleSheet.hairlineWidth,
        },
      ]}
    >
      <Body tone="muted">
        {sent ? t(m.botYou) : message.role === "assistant" ? botName : t(m.botSystem)}
      </Body>
      {message.kind === "external_question" && (
        <Body tone="muted">
          {t(message.role === "assistant" ? m.channelsExternalReply : m.channelsExternalQuestion)}
        </Body>
      )}
      {message.content || message.kind === "approval_card" ? (
        <Body>
          {message.failureCode
            ? botLimitMessage(message.failureCode, locale)
            : message.kind === "checkpoint_restore"
              ? describeCheckpointRestore(message.content, locale)
              : message.content || t(m.approvalUnavailable)}
        </Body>
      ) : null}
      {(message.executor || message.model) && (
        <Body tone="muted">{[message.executor, message.model].filter(Boolean).join(" · ")}</Body>
      )}
      <AttachmentList ids={message.fileIds} />
      {sent && (message.cloudTurnStatus === "queued" || message.cloudTurnStatus === "running") && (
        <StopTurn message={message} />
      )}
    </View>
  );
}

function StopTurn({ message }: { message: BotMessage }) {
  const { client, workspaceId } = useSession();
  const { locale, t } = useLocale();
  const cache = useQueryClient();
  const stop = useMutation({
    mutationFn: () => client.rpc.messages.stop({ botId: message.botId, messageId: message.id }),
    onSuccess: () => cache.invalidateQueries({ queryKey: keys.workspace(workspaceId) }),
  });
  return (
    <>
      <Action
        kind="secondary"
        label={t(m.botStopTurn)}
        disabled={stop.isPending}
        onPress={() => stop.mutate()}
      />
      {stop.error && <Body tone="danger">{actionErrorMessage(stop.error, locale)}</Body>}
    </>
  );
}

function SubagentResult({ message }: { message: BotMessage }) {
  const { t } = useLocale();
  const { workspaceId } = useSession();
  const router = useRouter();
  const result = readResult(message.content);
  if (!result) return null;
  const runId = message.runId;
  return (
    <Section title={t(m.botSubagentResult)}>
      <Body>{[result.label, result.title].filter(Boolean).join(" · ")}</Body>
      <Body tone="muted">{[result.executor, result.model].filter(Boolean).join(" · ")}</Body>
      <RunStatus status={result.status} />
      {result.summary && <AnswerMarkdown content={result.summary} />}
      {runId && (
        <Action
          kind="secondary"
          label={t(m.botRunDetails)}
          onPress={() => router.push({ pathname: "/runs/[runId]", params: { runId, workspaceId } })}
        />
      )}
    </Section>
  );
}

function readResult(content: string) {
  try {
    return subagentResult.safeParse(JSON.parse(content)).data;
  } catch {
    return undefined;
  }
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
  history: { padding: 16 },
  gap: { height: 12 },
  group: { gap: 8 },
  message: {
    alignSelf: "flex-start",
    maxWidth: "92%",
    borderRadius: 12,
    gap: 3,
    paddingHorizontal: 11,
    paddingVertical: 8,
  },
});
