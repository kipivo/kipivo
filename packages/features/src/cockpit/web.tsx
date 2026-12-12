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
  EmptyState,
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
}

export function CockpitLayoutView({
  node,
  focusedPaneId,
  onSelectTab,
  onSplitPane,
  onClosePane,
  renderTabContent,
}: CockpitLayoutViewProps) {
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
          />
        </div>
      </div>
    );
  }

  const activeTab = node.tabs.find((t) => t.id === node.activeTabId) ?? node.tabs[0] ?? null;
  const isFocused = node.id === focusedPaneId;

  return (
    <Panel
      className={`min-h-0 min-w-0 flex-1 ${isFocused ? "ring-1 ring-primary" : ""}`}
      title={activeTab?.title ?? "Empty Pane"}
      actions={
        <div className="flex items-center gap-1">
          {node.tabs.map((tab) => (
            <Button
              key={tab.id}
              size="sm"
              variant={tab.id === activeTab?.id ? "primary" : "ghost"}
              onClick={() => onSelectTab(node.id, tab.id)}
            >
              {tab.title}
            </Button>
          ))}
          <Button size="sm" variant="ghost" onClick={() => onSplitPane(node.id, "horizontal")}>
            Split
          </Button>
          <Button size="sm" variant="ghost" onClick={() => onClosePane(node.id)}>
            ×
          </Button>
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
}: {
  approval: Approval;
  onRespond: (approval: Approval, decision: "allow" | "deny", always?: boolean) => void;
}) {
  return (
    <ApprovalCard
      title={`${approval.actionKind} requires approval`}
      description={approval.summary}
      risk="high"
      allowAlways
      alwaysLabel="Allow for this Run"
      details={[
        { label: "Approval ID", value: approval.id },
        { label: "SHA-256 Digest", value: `${approval.digest.slice(0, 16)}...` },
        { label: "Run", value: approval.runId },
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
  const [inputCmd, setInputCmd] = useState("");
  const lines: TerminalLogLine[] = (
    screenText || "Waiting for headless VT snapshot from kipivod..."
  )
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
            {owner === "human" ? "Human Takeover" : "Agent Managed"}
          </Badge>
        </div>
        <div className="flex items-center gap-1.5">
          {onToggleOwner && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => onToggleOwner(owner === "human" ? "agent" : "human")}
            >
              {owner === "human" ? "Return to Agent" : "Take Over"}
            </Button>
          )}
          {onRefreshSnapshot && (
            <Button size="sm" variant="ghost" onClick={onRefreshSnapshot}>
              Snapshot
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
          <input
            type="text"
            value={inputCmd}
            onChange={(e) => setInputCmd(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                submitCommand();
              }
            }}
            placeholder={
              owner === "human"
                ? "Send command to persistent PTY..."
                : "Switch to Human Takeover to type interactively"
            }
            disabled={owner !== "human"}
            className="flex-1 rounded-md border border-border bg-background px-2.5 py-1.5 font-mono text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary disabled:opacity-50"
          />
          <Button
            size="sm"
            variant="primary"
            disabled={owner !== "human" || !inputCmd.trim()}
            onClick={submitCommand}
          >
            Send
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
  onAddComment,
  onSubmitComment,
  onResolveComment,
}: {
  files: readonly ParsedDiffFile[];
  comments?: readonly ReviewComment[];
  onAddComment?: (file: string, lineNumber: number) => void;
  onSubmitComment?: (submission: DiffReviewCommentSubmission) => void;
  onResolveComment?: (comment: ReviewComment) => void;
}) {
  const [draftTarget, setDraftTarget] = useState<{
    file: string;
    line: number;
    hunkHash: string;
  } | null>(null);
  const [draftBody, setDraftBody] = useState("");
  const [steerRun, setSteerRun] = useState(true);

  if (files.length === 0) {
    return (
      <EmptyState
        title="No worktree diff changes yet"
        text="Changes produced inside the isolated Git worktree will appear here for inline review."
      />
    );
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
      steerRun,
    });
    setDraftTarget(null);
    setDraftBody("");
  }

  return (
    <div className="flex flex-col gap-3">
      {draftTarget && onSubmitComment && (
        <div className="flex flex-col gap-2 rounded-md border border-primary/50 bg-card p-3">
          <div className="flex items-center justify-between text-xs">
            <span className="font-mono text-foreground">
              Inline Review · {draftTarget.file}:L{draftTarget.line}
            </span>
            <label className="flex items-center gap-1.5 text-muted-foreground">
              <input
                type="checkbox"
                checked={steerRun}
                onChange={(e) => setSteerRun(e.target.checked)}
              />
              Steer Agent Immediately
            </label>
          </div>
          <div className="flex gap-2">
            <input
              type="text"
              value={draftBody}
              onChange={(e) => setDraftBody(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  submitDraft();
                }
              }}
              placeholder="Leave a line-level review note..."
              className="flex-1 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
            />
            <Button size="sm" variant="primary" onClick={submitDraft}>
              Comment
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setDraftTarget(null)}>
              Cancel
            </Button>
          </div>
        </div>
      )}

      {files.map((file) => {
        const filePath = file.newPath || file.oldPath;
        const fileComments = comments.filter((c) => c.file === filePath);
        return (
          <div key={filePath} className="overflow-hidden rounded-md border border-border bg-card">
            <div className="flex items-center justify-between border-b border-border bg-muted/40 px-3 py-1.5 font-mono text-xs text-foreground">
              <span>{filePath}</span>
              <span className="flex gap-2">
                <span className="text-emerald-500">+{file.additions}</span>
                <span className="text-rose-500">-{file.deletions}</span>
              </span>
            </div>
            {file.hunks.map((hunk) => (
              <div key={hunk.header} className="font-mono text-xs">
                <div className="bg-muted/20 px-3 py-1 text-muted-foreground">{hunk.header}</div>
                {hunk.lines.map((line, idx) => {
                  const lineNo = line.newLine ?? line.oldLine ?? 1;
                  return (
                    <div
                      key={`${hunk.header}-${idx}`}
                      onClick={() => handleLineClick(filePath, lineNo, hunk.header)}
                      className={`whitespace-pre-wrap px-3 py-0.5 ${onAddComment || onSubmitComment ? "cursor-pointer hover:bg-primary/10" : ""} ${
                        line.kind === "add"
                          ? "bg-emerald-500/15 text-foreground"
                          : line.kind === "del"
                            ? "bg-rose-500/15 text-foreground"
                            : "text-muted-foreground"
                      }`}
                    >
                      <span className="mr-2 inline-block w-7 select-none text-right opacity-50">
                        {lineNo}
                      </span>
                      {line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "} {line.text}
                    </div>
                  );
                })}
              </div>
            ))}
            {fileComments.length > 0 && (
              <div className="flex flex-col gap-1.5 border-t border-border bg-muted/15 p-2.5">
                {fileComments.map((c) => (
                  <div
                    key={c.id}
                    className="flex items-center justify-between gap-2 rounded border border-border bg-background px-2.5 py-1.5 text-xs"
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
                        {c.status}
                      </Badge>
                      {c.status === "open" && onResolveComment && (
                        <Button size="sm" variant="ghost" onClick={() => onResolveComment(c)}>
                          Resolve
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
  return (
    <div className="flex flex-col gap-3">
      {onMerge && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/20 p-2.5">
          <span className="text-xs font-medium text-foreground">Worktree Merge Strategy</span>
          <div className="flex items-center gap-1.5">
            {(["squash", "ff", "rebase", "keep_branch"] as const).map((strategy) => (
              <Button
                key={strategy}
                size="sm"
                variant={strategy === "squash" ? "primary" : "secondary"}
                onClick={() => onMerge(strategy)}
              >
                {strategy}
              </Button>
            ))}
          </div>
        </div>
      )}

      {checkpoints.length === 0 ? (
        <EmptyState
          title="No Git checkpoints yet"
          text="Kipivo records immutable Git checkpoints before risky tool calls so you can restore or fork a new Run DAG branch at any time."
        />
      ) : (
        <div className="flex flex-col gap-2">
          {checkpoints.map((cp) => (
            <div
              key={cp.id}
              className="flex items-center justify-between gap-2 rounded-md border border-border bg-card px-3 py-2 text-xs"
            >
              <div>
                <div className="font-semibold text-foreground">{cp.label}</div>
                <div className="font-mono text-muted-foreground">
                  {cp.commitSha.slice(0, 12)} · {cp.createdAt}
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                {onFork && (
                  <Button size="sm" variant="secondary" onClick={() => onFork(cp)}>
                    Fork Run
                  </Button>
                )}
                {onRestore && (
                  <Button size="sm" variant="ghost" onClick={() => onRestore(cp)}>
                    Restore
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
  const [newGoalTitle, setNewGoalTitle] = useState("");

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
            Persistent Goals
          </span>
          <Badge tone="info">{goals.length}</Badge>
        </div>
        {onCreateGoal && (
          <div className="flex gap-2">
            <input
              type="text"
              value={newGoalTitle}
              onChange={(e) => setNewGoalTitle(e.target.value)}
              placeholder="Add a multi-day milestone or ongoing invariant..."
              className="flex-1 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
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
              Add Goal
            </Button>
          </div>
        )}
        {goals.length === 0 ? (
          <p className="text-xs text-muted-foreground">No persistent goals configured yet.</p>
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
            3-Layer Conflict-Aware Memory
          </span>
          <Badge tone={memory.some((m) => m.conflict) ? "warning" : "success"}>
            {memory.filter((m) => m.conflict).length} conflicts
          </Badge>
        </div>
        {memory.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            Recorded facts and [CONFLICT] flags appear here.
          </p>
        ) : (
          memory.map((entry) => (
            <div
              key={entry.id}
              className="flex flex-col gap-1.5 rounded-md border border-border bg-card px-3 py-2 text-xs"
            >
              <div className="flex items-center justify-between">
                <span className="font-mono font-semibold text-foreground">{entry.key}</span>
                {entry.conflict && <Badge tone="warning">[CONFLICT]</Badge>}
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
                      Keep: {candidate}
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
