import { useTranslations } from "@kipivo/i18n/desktop";
import type {
  Approval,
  Checkpoint,
  MergeStrategy,
  PtyOwner,
  PtySignal,
  ReviewComment,
} from "@kipivo/protocol/domain";
import {
  ApprovalCard,
  Badge,
  Button,
  Checkbox,
  EmptyState,
  Input,
  Panel,
  TerminalLog,
  type TerminalLogLine,
} from "@kipivo/ui/web";
import { useState, type ReactNode } from "react";
import type { ParsedDiffFile } from "../diff/index.js";
import type { CockpitLayoutNode, CockpitTab } from "./index.js";

export interface CockpitLayoutViewProps {
  node: CockpitLayoutNode;
  focusedPaneId: string;
  onSelectTab: (paneId: string, tabId: string) => void;
  onSplitPane: (paneId: string, direction: "horizontal" | "vertical") => void;
  onClosePane: (paneId: string) => void;
  renderTabContent: (tab: CockpitTab) => ReactNode;
  canClose?: boolean;
}

export function CockpitLayoutView({
  node,
  focusedPaneId,
  onSelectTab,
  onSplitPane,
  onClosePane,
  renderTabContent,
  canClose,
}: CockpitLayoutViewProps) {
  const t = useTranslations();
  if (node.type === "split") {
    return (
      <div
        className={`flex min-h-0 min-w-0 flex-1 gap-2 ${node.direction === "horizontal" ? "flex-row" : "flex-col"}`}
      >
        <div className="flex min-h-0 min-w-0" style={{ flex: node.ratio }}>
          <CockpitLayoutView
            node={node.first}
            focusedPaneId={focusedPaneId}
            onSelectTab={onSelectTab}
            onSplitPane={onSplitPane}
            onClosePane={onClosePane}
            renderTabContent={renderTabContent}
            canClose
          />
        </div>
        <div className="flex min-h-0 min-w-0" style={{ flex: 1 - node.ratio }}>
          <CockpitLayoutView
            node={node.second}
            focusedPaneId={focusedPaneId}
            onSelectTab={onSelectTab}
            onSplitPane={onSplitPane}
            onClosePane={onClosePane}
            renderTabContent={renderTabContent}
            canClose
          />
        </div>
      </div>
    );
  }

  const title = (tab: CockpitTab) =>
    tab.title ?? t(tab.kind === "goals" ? "panes.goalTab" : `panes.${tab.kind}`);
  const activeTab = node.tabs.find((t) => t.id === node.activeTabId) ?? node.tabs[0] ?? null;
  const isFocused = node.id === focusedPaneId;
  const closable = canClose ?? false;

  return (
    <Panel
      className={`min-h-0 min-w-0 flex-1 transition-colors ${isFocused ? "border-ring/45 shadow-xs" : ""}`}
      title={activeTab ? title(activeTab) : t("panes.empty")}
      actions={
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="flex items-center gap-0.5 rounded-lg bg-muted/70 p-0.5">
            {node.tabs.map((tab) => {
              const active = tab.id === activeTab?.id;
              return (
                <Button
                  key={tab.id}
                  size="sm"
                  variant={active ? "secondary" : "ghost"}
                  aria-pressed={active}
                  className={
                    active
                      ? "h-7 bg-card text-foreground shadow-xs"
                      : "h-7 text-muted-foreground hover:text-foreground"
                  }
                  onClick={() => onSelectTab(node.id, tab.id)}
                >
                  {title(tab)}
                </Button>
              );
            })}
          </div>
          <Button size="sm" variant="ghost" onClick={() => onSplitPane(node.id, "horizontal")}>
            {t("panes.split")}
          </Button>
          {closable && (
            <Button
              size="sm"
              variant="ghost"
              className="size-7 p-0 text-muted-foreground hover:text-foreground"
              aria-label={t("panes.closePane")}
              onClick={() => onClosePane(node.id)}
            >
              ×
            </Button>
          )}
        </div>
      }
    >
      {activeTab ? renderTabContent(activeTab) : null}
    </Panel>
  );
}

export function ApprovalBanner({
  approval,
  onRespond,
  onRefresh,
  allowAlways = true,
  preview,
}: {
  approval: Approval;
  allowAlways?: boolean;
  onRefresh?: () => Promise<unknown> | void;
  preview?: ReactNode;
  onRespond: (approval: Approval, decision: "allow" | "deny", always?: boolean) => Promise<void>;
}) {
  const t = useTranslations();
  return (
    <ApprovalCard
      key={approval.id + ":" + approval.digest}
      expiresAt={Date.parse(approval.expiresAt)}
      onRefresh={onRefresh}
      title={t("panes.approval", { action: approval.actionKind })}
      description={
        allowAlways ? (
          approval.summary
        ) : (
          <span className="inline-flex flex-wrap items-center gap-2">
            <Badge tone="danger">{t("bot.highRisk")}</Badge>
            {approval.summary}
          </span>
        )
      }
      risk={allowAlways ? "high" : undefined}
      shortcuts={allowAlways}
      preview={preview}
      approveLabel={t("common.approve")}
      denyLabel={t("common.deny")}
      allowAlways={allowAlways}
      alwaysLabel={t("panes.allow")}
      details={[
        { label: t("panes.approvalId"), value: approval.id },
        { label: t("panes.digest"), value: `${approval.digest.slice(0, 16)}...` },
        { label: t("panes.run"), value: approval.runId },
      ]}
      onApprove={({ always }) => onRespond(approval, "allow", always)}
      onDeny={() => onRespond(approval, "deny", false)}
    />
  );
}

export function PtyTerminalPane({
  ptyId,
  screenText,
  owner = "human",
  onToggleOwner,
  onSendCommand,
  onSendSignal,
  onRefreshSnapshot,
}: {
  ptyId: string;
  screenText: string;
  owner?: PtyOwner;
  onToggleOwner?: (nextOwner: PtyOwner) => void;
  onSendCommand?: (text: string) => void;
  onSendSignal?: (signal: PtySignal) => void;
  onRefreshSnapshot?: () => void;
}) {
  const t = useTranslations();
  const [inputCmd, setInputCmd] = useState("");
  const lines: TerminalLogLine[] = (screenText || t("panes.waiting"))
    .split(/\r?\n/)
    .filter((line) => line.length > 0)
    .map((message, index) => ({
      id: `${ptyId}-${index}`,
      time: `seq:${index + 1}`,
      level: message.startsWith("$ ") ? "cmd" : "info",
      source: ptyId,
      message,
    }));

  function submitCommand() {
    const trimmed = inputCmd.trim();
    if (!trimmed || !onSendCommand) return;
    onSendCommand(`${trimmed}\n`);
    setInputCmd("");
  }

  return (
    <div className="flex h-full flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Badge tone="info" dot live>
            PTY · {ptyId}
          </Badge>
          <Badge tone={owner === "human" ? "success" : "warning"}>
            {owner === "human" ? t("panes.human") : t("panes.agent")}
          </Badge>
        </div>
        <div className="flex items-center gap-1.5">
          {onToggleOwner && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => onToggleOwner(owner === "human" ? "agent" : "human")}
            >
              {owner === "human" ? t("panes.return") : t("panes.takeOver")}
            </Button>
          )}
          {onRefreshSnapshot && (
            <Button size="sm" variant="ghost" onClick={onRefreshSnapshot}>
              {t("panes.snapshot")}
            </Button>
          )}
          {onSendSignal && (
            <Button size="sm" variant="secondary" onClick={() => onSendSignal("SIGINT")}>
              Ctrl-C
            </Button>
          )}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        <TerminalLog title={`kipivod (${ptyId})`} status="running" lines={lines} showTimestamps />
      </div>

      {onSendCommand && (
        <div className="flex items-center gap-2">
          <Input
            type="text"
            value={inputCmd}
            onChange={(e) => setInputCmd(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submitCommand();
              }
            }}
            placeholder={owner === "human" ? t("panes.command") : t("panes.switch")}
            disabled={owner !== "human"}
            className="flex-1 py-1.5 font-mono text-xs disabled:opacity-50"
          />
          <Button
            size="sm"
            variant="primary"
            disabled={owner !== "human" || !inputCmd.trim()}
            onClick={submitCommand}
          >
            {t("panes.send")}
          </Button>
        </div>
      )}
    </div>
  );
}

export interface DiffReviewCommentSubmission {
  file: string;
  lineStart: number;
  lineEnd: number;
  hunkHash: string;
  body: string;
  steerRun: boolean;
}

export function DiffReviewPane({
  files,
  comments = [],
  canSteer = true,
  onAddComment,
  onSubmitComment,
  onResolveComment,
}: {
  files: readonly ParsedDiffFile[];
  comments?: readonly ReviewComment[];
  canSteer?: boolean;
  onAddComment?: (file: string, lineNumber: number) => void;
  onSubmitComment?: (submission: DiffReviewCommentSubmission) => void;
  onResolveComment?: (comment: ReviewComment) => void;
}) {
  const t = useTranslations();
  const [draftTarget, setDraftTarget] = useState<{
    file: string;
    line: number;
    hunkHash: string;
  } | null>(null);
  const [draftBody, setDraftBody] = useState("");
  const [steerRun, setSteerRun] = useState(true);

  if (files.length === 0) {
    return <EmptyState title={t("panes.noDiff")} text={t("panes.diffText")} />;
  }

  function handleLineClick(file: string, lineNumber: number, hunkHeader: string) {
    onAddComment?.(file, lineNumber);
    if (onSubmitComment) {
      setDraftTarget({
        file,
        line: lineNumber,
        hunkHash: hunkHeader.replace(/\s+/g, "_").slice(0, 24),
      });
      setDraftBody("");
    }
  }

  function submitDraft() {
    if (!draftTarget || !draftBody.trim() || !onSubmitComment) return;
    onSubmitComment({
      file: draftTarget.file,
      lineStart: draftTarget.line,
      lineEnd: draftTarget.line,
      hunkHash: draftTarget.hunkHash,
      body: draftBody.trim(),
      steerRun: canSteer && steerRun,
    });
    setDraftTarget(null);
    setDraftBody("");
  }

  return (
    <div className="flex flex-col gap-3">
      {draftTarget && onSubmitComment && (
        <div className="flex flex-col gap-2.5 rounded-panel border border-ring/45 bg-card p-3 shadow-xs">
          <div className="flex items-center justify-between text-xs">
            <span className="font-mono font-medium text-foreground">
              {t("panes.inline")} {draftTarget.file}:L{draftTarget.line}
            </span>
            {canSteer && (
              <Checkbox
                checked={steerRun}
                onChange={(e) => setSteerRun(e.target.checked)}
                label={t("panes.steer")}
              />
            )}
          </div>
          <div className="flex gap-2">
            <Input
              type="text"
              value={draftBody}
              onChange={(e) => setDraftBody(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  submitDraft();
                }
              }}
              placeholder={t("panes.commentPrompt")}
              className="flex-1 py-1.5 text-xs"
            />
            <Button size="sm" variant="primary" onClick={submitDraft}>
              {t("panes.comment")}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setDraftTarget(null)}>
              {t("common.cancel")}
            </Button>
          </div>
        </div>
      )}

      {files.map((file) => {
        const filePath = file.newPath || file.oldPath;
        const fileComments = comments.filter((c) => c.file === filePath);
        return (
          <div
            key={filePath}
            className="overflow-hidden rounded-panel border border-border bg-card shadow-xs"
          >
            <div className="flex items-center justify-between border-b border-border bg-muted/45 px-3 py-2 font-mono text-xs text-foreground">
              <span className="truncate font-medium">{filePath}</span>
              <span className="flex shrink-0 gap-2 tabular-nums">
                <span className="text-success">+{file.additions}</span>
                <span className="text-destructive">-{file.deletions}</span>
              </span>
            </div>
            {file.hunks.map((hunk) => (
              <div key={hunk.header} className="font-mono text-xs">
                <div className="bg-muted/25 px-3 py-1 text-muted-foreground">{hunk.header}</div>
                {hunk.lines.map((line, idx) => {
                  const lineNo = line.newLine ?? line.oldLine ?? 1;
                  const interactive = Boolean(onAddComment || onSubmitComment);
                  const toneClass =
                    line.kind === "add"
                      ? "bg-success-soft/75 text-foreground"
                      : line.kind === "del"
                        ? "bg-destructive-soft/75 text-foreground"
                        : "text-muted-foreground";
                  const content = (
                    <>
                      <span className="mr-2 inline-block w-7 select-none text-right tabular-nums opacity-60">
                        {lineNo}
                      </span>
                      {line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "} {line.text}
                    </>
                  );
                  if (interactive) {
                    return (
                      <button
                        key={`${hunk.header}-${idx}`}
                        type="button"
                        aria-label={t("panes.commentLine", { file: filePath, line: lineNo })}
                        onClick={() => handleLineClick(filePath, lineNo, hunk.header)}
                        className={`block w-full cursor-pointer whitespace-pre-wrap px-3 py-0.5 text-left hover:bg-accent/55 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring ${toneClass}`}
                      >
                        {content}
                      </button>
                    );
                  }
                  return (
                    <div
                      key={`${hunk.header}-${idx}`}
                      className={`whitespace-pre-wrap px-3 py-0.5 ${toneClass}`}
                    >
                      {content}
                    </div>
                  );
                })}
              </div>
            ))}
            {fileComments.length > 0 && (
              <div className="flex flex-col gap-1.5 border-t border-border bg-muted/20 p-2.5">
                {fileComments.map((c) => (
                  <div
                    key={c.id}
                    className="flex items-center justify-between gap-2 rounded-control border border-border bg-background px-2.5 py-1.5 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <span className="font-mono text-muted-foreground">
                        L{c.lineStart}
                        {c.lineEnd !== c.lineStart ? `-L${c.lineEnd}` : ""}:{" "}
                      </span>
                      <span className="text-foreground">{c.body}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Badge tone={c.status === "resolved" ? "success" : "warning"}>
                        {t(`status.${c.status}`)}
                      </Badge>
                      {c.status === "open" && onResolveComment && (
                        <Button size="sm" variant="ghost" onClick={() => onResolveComment(c)}>
                          {t("panes.resolve")}
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function CheckpointTimelinePane({
  checkpoints,
  onRestore,
  onFork,
  onMerge,
}: {
  checkpoints: readonly Checkpoint[];
  onRestore?: (cp: Checkpoint) => void;
  onFork?: (cp: Checkpoint) => void;
  onMerge?: (strategy: MergeStrategy) => void;
}) {
  const t = useTranslations();
  return (
    <div className="flex flex-col gap-3">
      {onMerge && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-panel border border-border bg-muted/35 p-3">
          <span className="text-xs font-medium text-foreground">{t("panes.strategy")}</span>
          <div className="flex items-center gap-1.5">
            {(["squash", "ff", "rebase", "keep_branch"] as const).map((strategy) => (
              <Button
                key={strategy}
                size="sm"
                variant={strategy === "squash" ? "primary" : "secondary"}
                onClick={() => onMerge(strategy)}
              >
                {t(`panes.${strategy}`)}
              </Button>
            ))}
          </div>
        </div>
      )}

      {checkpoints.length === 0 ? (
        <EmptyState title={t("panes.noCheckpoint")} text={t("panes.checkpointText")} />
      ) : (
        <div className="flex flex-col gap-2">
          {checkpoints.map((cp) => (
            <div
              key={cp.id}
              className="flex items-center justify-between gap-2 rounded-panel border border-border bg-card px-3.5 py-2.5 text-xs shadow-xs"
            >
              <div>
                <div className="font-semibold text-foreground">{cp.label}</div>
                <div className="font-mono text-muted-foreground tabular-nums">
                  {cp.commitSha.slice(0, 12)} · {cp.createdAt}
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                {onFork && (
                  <Button size="sm" variant="secondary" onClick={() => onFork(cp)}>
                    {t("panes.fork")}
                  </Button>
                )}
                {onRestore && (
                  <Button size="sm" variant="ghost" onClick={() => onRestore(cp)}>
                    {t("panes.restore")}
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export interface GoalSummaryItem {
  goalId: string;
  title: string;
  kind: "outcome" | "ongoing";
  state: string;
}

export interface MemorySummaryItem {
  id: string;
  key: string;
  value: string;
  conflict: boolean;
  conflictingValues: string[];
}

export function GoalsMemoryPane({
  goals,
  memory,
  onCreateGoal,
  onResolveMemoryConflict,
}: {
  goals: readonly GoalSummaryItem[];
  memory: readonly MemorySummaryItem[];
  onCreateGoal?: (title: string) => void;
  onResolveMemoryConflict?: (key: string, chosenValue: string) => void;
}) {
  const t = useTranslations();
  const [newGoalTitle, setNewGoalTitle] = useState("");

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
            {t("panes.goals")}
          </span>
          <Badge tone="info">{goals.length}</Badge>
        </div>
        {onCreateGoal && (
          <div className="flex gap-2">
            <Input
              type="text"
              value={newGoalTitle}
              onChange={(e) => setNewGoalTitle(e.target.value)}
              placeholder={t("panes.goalPrompt")}
              className="flex-1 py-1.5 text-xs"
            />
            <Button
              size="sm"
              variant="primary"
              disabled={!newGoalTitle.trim()}
              onClick={() => {
                if (!newGoalTitle.trim()) return;
                onCreateGoal(newGoalTitle.trim());
                setNewGoalTitle("");
              }}
            >
              {t("panes.add")}
            </Button>
          </div>
        )}
        {goals.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t("panes.noGoals")}</p>
        ) : (
          goals.map((g) => (
            <div
              key={g.goalId}
              className="flex items-center justify-between rounded-md border border-border bg-card px-3 py-2 text-xs"
            >
              <span className="font-medium text-foreground">{g.title}</span>
              <Badge tone="neutral">
                {g.kind} · {g.state}
              </Badge>
            </div>
          ))
        )}
      </div>

      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
            {t("panes.memory")}
          </span>
          <Badge tone={memory.some((m) => m.conflict) ? "warning" : "success"}>
            {t("panes.conflicts", { count: memory.filter((m) => m.conflict).length })}
          </Badge>
        </div>
        {memory.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t("panes.facts")}</p>
        ) : (
          memory.map((entry) => (
            <div
              key={entry.id}
              className="flex flex-col gap-1.5 rounded-md border border-border bg-card px-3 py-2 text-xs"
            >
              <div className="flex items-center justify-between">
                <span className="font-mono font-semibold text-foreground">{entry.key}</span>
                {entry.conflict && <Badge tone="warning">{t("panes.conflict")}</Badge>}
              </div>
              <div className="text-muted-foreground">{entry.value}</div>
              {entry.conflict && onResolveMemoryConflict && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {[entry.value, ...entry.conflictingValues].map((candidate) => (
                    <Button
                      key={candidate}
                      size="sm"
                      variant="secondary"
                      onClick={() => onResolveMemoryConflict(entry.key, candidate)}
                    >
                      {t("panes.keep")} {candidate}
                    </Button>
                  ))}
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
