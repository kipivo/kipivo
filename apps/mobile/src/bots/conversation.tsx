import * as m from "@kipivo/i18n/messages";
import MaterialIcons from "@expo/vector-icons/MaterialIcons";
import { FlashList, type FlashListRef, type ListRenderItem } from "@shopify/flash-list";
import { describeCheckpointRestore, useLocale } from "@kipivo/i18n";
import { actionErrorMessage, botLimitMessage } from "@kipivo/i18n/errors";
import {
  canTransition,
  isTerminal,
  subagentResult,
  type RpcInput,
  type RpcOutput,
} from "@kipivo/protocol";
import { keys } from "@kipivo/client/react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Stack, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import {
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useSession } from "../session";
import { useTheme } from "../theme";
import { Action, Body, GroupedCard, GroupedRow, LoadError, Pending, Screen } from "../ui";
import { BotApprovalCard } from "./approval-card";
import { AttachmentList } from "../attachments";
import { BotComposer, OutboxRow, type OutboxMessage } from "./composer";
import { cacheSentMessage, conversationOptions, newestMessages, type BotMessage } from "./messages";
import { RunStatus } from "../run-status";
import { AnswerMarkdown } from "../answer-markdown";
import { BotRunCard } from "./run-card";
import { BotWelcome } from "./welcome";

type Bot = RpcOutput["bots"]["get"];
type ConversationRow =
  | { kind: "focused"; approvalId: string }
  | { kind: "message"; message: BotMessage }
  | { kind: "outbox"; message: OutboxMessage };

export function BotConversation({ botId, approvalId }: { botId: string; approvalId?: string }) {
  const { client, workspaceId } = useSession();
  const router = useRouter();
  const { locale, t } = useLocale();
  const theme = useTheme();
  const cache = useQueryClient();
  const bot = useQuery(client.queries.bot(workspaceId, botId));
  const [now] = useState(Date.now);

  const organize = useMutation({
    mutationFn: (input: RpcInput["bots"]["organize"]) => client.rpc.bots.organize(input),
    onSuccess: (updated) => {
      cache.setQueryData(client.queries.bot(workspaceId, updated.id).queryKey, updated);
      void cache.invalidateQueries({ queryKey: client.queries.bots(workspaceId).queryKey });
    },
    onError: (error) => Alert.alert(t(m.botOrganizeFailed), actionErrorMessage(error, locale)),
  });

  const duplicate = useMutation({
    mutationFn: (source: Bot) => {
      const suffix = ` (${t(m.botCopySuffix)})`;
      const name = `${source.name
        .trim()
        .slice(0, Math.max(1, 200 - suffix.length))
        .trimEnd()}${suffix}`;
      return client.rpc.bots.create({
        workspaceId,
        name,
        rolePrompt: source.rolePrompt,
        defaultProjectId: source.defaultProjectId,
        defaultExecutor: source.defaultExecutor,
        defaultModel: source.defaultModel,
        approvalMode: source.approvalMode,
        runtimeMode: source.runtimeMode,
        preferredRunnerId: source.preferredRunnerId,
        ...(source.requiredLabels?.length ? { requiredLabels: source.requiredLabels } : {}),
      });
    },
    onSuccess: (created) => {
      void cache.invalidateQueries({ queryKey: keys.workspace(workspaceId) });
      router.replace({ pathname: "/bots/[botId]", params: { botId: created.id, workspaceId } });
    },
    onError: (error) => Alert.alert(t(m.botDuplicateFailed), actionErrorMessage(error, locale)),
  });

  const remove = useMutation({
    mutationFn: () => client.rpc.bots.delete({ botId }),
    onSuccess: () => {
      cache.removeQueries({ queryKey: client.queries.bot(workspaceId, botId).queryKey });
      void cache.invalidateQueries({ queryKey: keys.workspace(workspaceId) });
      router.back();
    },
    onError: (error) => Alert.alert(t(m.botDeleteFailed), actionErrorMessage(error, locale)),
  });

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

  const currentBot = bot.data;
  const snoozed = !!currentBot.snoozedUntil && Date.parse(currentBot.snoozedUntil) > now;

  function openSessionActions() {
    Alert.alert(currentBot.name, undefined, [
      {
        text: t(m.botEdit),
        onPress: () =>
          router.push({
            pathname: "/bots/[botId]/settings/[section]",
            params: { botId, workspaceId, section: "general" },
          }),
      },
      {
        text: t(currentBot.pinnedAt ? m.botUnpin : m.botPin),
        onPress: () => organize.mutate({ botId, pinned: !currentBot.pinnedAt }),
      },
      {
        text: t(snoozed ? m.botUnsnooze : m.botSnooze),
        onPress: () =>
          organize.mutate({
            botId,
            snoozedUntil: snoozed ? null : new Date(Date.now() + 3_600_000).toISOString(),
          }),
      },
      {
        text: t(m.botDuplicate),
        onPress: () => duplicate.mutate(currentBot),
      },
      {
        text: t(m.botDelete),
        style: "destructive",
        onPress: () =>
          Alert.alert(t(m.botDelete), t(m.botDeleteConfirm, { name: currentBot.name }), [
            { text: t(m.botSettingsCancel), style: "cancel" },
            {
              text: t(m.botDelete),
              style: "destructive",
              onPress: () => remove.mutate(),
            },
          ]),
      },
      { text: t(m.botSettingsCancel), style: "cancel" },
    ]);
  }

  return (
    <>
      <Stack.Screen
        options={{
          title: currentBot.name,
          headerRight: () => (
            <View style={styles.headerActions}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t(m.botThreadActions, { name: currentBot.name })}
                onPress={openSessionActions}
                style={({ pressed }) => [styles.headerButton, { opacity: pressed ? 0.6 : 1 }]}
              >
                <MaterialIcons name="more-horiz" size={22} color={theme.ink} accessible={false} />
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t(m.botSettingsTitle)}
                onPress={() =>
                  router.push({
                    pathname: "/bots/[botId]/settings",
                    params: { botId, workspaceId },
                  })
                }
                style={({ pressed }) => [styles.headerButton, { opacity: pressed ? 0.6 : 1 }]}
              >
                <MaterialIcons name="settings" size={21} color={theme.ink} accessible={false} />
              </Pressable>
            </View>
          ),
        }}
      />
      <Conversation bot={currentBot} approvalId={approvalId} />
    </>
  );
}

function Conversation({ bot, approvalId }: { bot: Bot; approvalId?: string }) {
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
            <View style={[styles.contextStrip, { borderBottomColor: theme.line }]}>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.contextStripContent}
              >
                {projectName && (
                  <View
                    style={[
                      styles.contextPill,
                      { backgroundColor: theme.panel, borderColor: theme.line },
                    ]}
                  >
                    <MaterialIcons
                      name="folder-open"
                      size={14}
                      color={theme.muted}
                      accessible={false}
                    />
                    <Text numberOfLines={1} style={[styles.contextText, { color: theme.ink }]}>
                      {projectName}
                    </Text>
                  </View>
                )}
                {runtimeLabel ? (
                  <View
                    style={[
                      styles.contextPill,
                      { backgroundColor: theme.panel, borderColor: theme.line },
                    ]}
                  >
                    <MaterialIcons
                      name="terminal"
                      size={14}
                      color={theme.muted}
                      accessible={false}
                    />
                    <Text numberOfLines={1} style={[styles.contextText, { color: theme.muted }]}>
                      {runtimeLabel}
                    </Text>
                  </View>
                ) : null}
                {activeRun && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={activeRun.title}
                    onPress={() =>
                      router.push({
                        pathname: "/runs/[runId]",
                        params: { runId: activeRun.id, workspaceId },
                      })
                    }
                    style={({ pressed }) => [
                      styles.contextPill,
                      {
                        backgroundColor: theme.panel,
                        borderColor: theme.line,
                        opacity: pressed ? 0.7 : 1,
                      },
                    ]}
                  >
                    <RunStatus status={activeRun.status} />
                    <MaterialIcons
                      name="chevron-right"
                      size={15}
                      color={theme.muted}
                      accessible={false}
                    />
                  </Pressable>
                )}
              </ScrollView>
            </View>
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
            <View
              style={[
                styles.liveBar,
                { borderTopColor: theme.line, backgroundColor: theme.canvas },
              ]}
            >
              <View style={styles.liveLabel}>
                <View style={[styles.liveDot, { backgroundColor: theme.info }]} />
                <Text style={[styles.liveText, { color: theme.muted }]}>
                  {t(m.botLiveWork, { count: liveCount })}
                </Text>
              </View>
              {stopTarget && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t(m.botStop)}
                  disabled={stopWork.isPending}
                  onPress={() => stopWork.mutate(stopTarget)}
                  style={({ pressed }) => [
                    styles.stopButton,
                    { borderColor: theme.line, opacity: pressed || stopWork.isPending ? 0.6 : 1 },
                  ]}
                >
                  <MaterialIcons name="stop" size={14} color={theme.ink} accessible={false} />
                  <Text style={[styles.stopText, { color: theme.ink }]}>{t(m.botStop)}</Text>
                </Pressable>
              )}
            </View>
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

function MessageRow({ message }: { message: BotMessage }) {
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
          icon="smart-toy"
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
  headerActions: { flexDirection: "row", alignItems: "center", gap: 2 },
  headerButton: {
    minWidth: 44,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 22,
  },
  contextStrip: { borderBottomWidth: StyleSheet.hairlineWidth },
  contextStripContent: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  contextPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    maxWidth: 200,
    minHeight: 32,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  contextText: { fontSize: 12, fontWeight: "500", flexShrink: 1 },
  list: { flex: 1, width: "100%", maxWidth: 720, alignSelf: "center" },
  history: { paddingHorizontal: 14, paddingVertical: 14 },
  gap: { height: 14 },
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
  liveBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 16,
    paddingVertical: 6,
    maxWidth: 744,
    width: "100%",
    alignSelf: "center",
  },
  liveLabel: { flexDirection: "row", alignItems: "center", gap: 8, flex: 1 },
  liveDot: { width: 8, height: 8, borderRadius: 4 },
  liveText: { fontSize: 13, fontWeight: "500" },
  stopButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    minHeight: 36,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
  },
  stopText: { fontSize: 13, fontWeight: "600" },
});
