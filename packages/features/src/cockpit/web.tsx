import type { Approval } from "@kipivo/protocol/domain";
import {
  ApprovalCard,
  Badge,
  Button,
  EmptyState,
  Panel,
  TerminalLog,
  type TerminalLogLine,
} from "@kipivo/ui/web";
import type { ReactNode } from "react";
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
  onSendCommand,
}: {
  ptyId: string;
  screenText: string;
  onSendCommand?: (text: string) => void;
}) {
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

  return (
    <div className="flex h-full flex-col gap-2">
      <div className="flex items-center justify-between">
        <Badge tone="info" dot live>
          PTY · {ptyId}
        </Badge>
        {onSendCommand && (
          <Button size="sm" variant="secondary" onClick={() => onSendCommand("pnpm test\n")}>
            Run Test in PTY
          </Button>
        )}
      </div>
      <TerminalLog title={`kipivod (${ptyId})`} status="running" lines={lines} showTimestamps />
    </div>
  );
}

export function DiffReviewPane({
  files,
  onAddComment,
}: {
  files: readonly ParsedDiffFile[];
  onAddComment?: (file: string, lineNumber: number) => void;
}) {
  if (files.length === 0) {
    return (
      <EmptyState
        title="No worktree diff changes yet"
        text="Changes produced inside the isolated Git worktree will appear here for inline review."
      />
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {files.map((file) => (
        <div
          key={file.newPath || file.oldPath}
          className="overflow-hidden rounded-md border border-border bg-card"
        >
          <div className="flex items-center justify-between border-b border-border bg-muted/40 px-3 py-1.5 font-mono text-xs text-foreground">
            <span>{file.newPath || file.oldPath}</span>
            <span className="flex gap-2">
              <span className="text-emerald-500">+{file.additions}</span>
              <span className="text-rose-500">-{file.deletions}</span>
            </span>
          </div>
          {file.hunks.map((hunk) => (
            <div key={hunk.header} className="font-mono text-xs">
              <div className="bg-muted/20 px-3 py-1 text-muted-foreground">{hunk.header}</div>
              {hunk.lines.map((line, idx) => (
                <div
                  key={`${hunk.header}-${idx}`}
                  onClick={() =>
                    onAddComment?.(file.newPath || file.oldPath, line.newLine ?? line.oldLine ?? 1)
                  }
                  className={`whitespace-pre-wrap px-3 py-0.5 ${onAddComment ? "cursor-pointer" : ""} ${
                    line.kind === "add"
                      ? "bg-emerald-500/15 text-foreground"
                      : line.kind === "del"
                        ? "bg-rose-500/15 text-foreground"
                        : "text-muted-foreground"
                  }`}
                >
                  {line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "} {line.text}
                </div>
              ))}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
