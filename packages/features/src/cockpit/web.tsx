import type { Approval } from "@kipivo/protocol/domain";
import { Badge, Button, Panel } from "@kipivo/ui/web";
import { tokens } from "@kipivo/ui/tokens";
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
        style={{
          display: "flex",
          flexDirection: node.direction === "horizontal" ? "row" : "column",
          gap: "8px",
          flex: 1,
          minWidth: 0,
          minHeight: 0,
        }}
      >
        <div style={{ flex: node.ratio, display: "flex", minWidth: 0, minHeight: 0 }}>
          <CockpitLayoutView
            node={node.first}
            focusedPaneId={focusedPaneId}
            onSelectTab={onSelectTab}
            onSplitPane={onSplitPane}
            onClosePane={onClosePane}
            renderTabContent={renderTabContent}
          />
        </div>
        <div style={{ flex: 1 - node.ratio, display: "flex", minWidth: 0, minHeight: 0 }}>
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
      style={{
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        borderColor: isFocused ? tokens.color.accent : tokens.color.borderSubtle,
      }}
      title={activeTab?.title ?? "Empty Pane"}
      actions={
        <div style={{ display: "flex", gap: "4px", alignItems: "center" }}>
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
  onRespond: (approval: Approval, decision: "allow" | "deny") => void;
}) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: "12px",
        padding: "10px 14px",
        borderRadius: tokens.radius.md,
        border: `1px solid ${tokens.color.warning}`,
        background: tokens.color.bgElevated,
      }}
    >
      <div style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          <Badge tone="warning">APPROVAL REQUIRED</Badge>
          <strong style={{ color: tokens.color.textPrimary, fontSize: "13px" }}>
            {approval.actionKind}
          </strong>
        </div>
        <span style={{ color: tokens.color.textSecondary, fontSize: "12px" }}>
          {approval.summary} · digest:{approval.digest.slice(0, 12)}
        </span>
      </div>
      <div style={{ display: "flex", gap: "8px" }}>
        <Button size="sm" variant="danger" onClick={() => onRespond(approval, "deny")}>
          Deny
        </Button>
        <Button size="sm" variant="primary" onClick={() => onRespond(approval, "allow")}>
          Approve
        </Button>
      </div>
    </div>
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
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "8px", height: "100%" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <Badge tone="accent">PTY · {ptyId}</Badge>
        {onSendCommand && (
          <Button size="sm" variant="secondary" onClick={() => onSendCommand("pnpm test\n")}>
            Run Test in PTY
          </Button>
        )}
      </div>
      <pre
        style={{
          margin: 0,
          flex: 1,
          padding: "10px",
          background: "#06080b",
          color: "#d4f5e9",
          fontFamily: tokens.font.mono,
          fontSize: "12px",
          lineHeight: 1.5,
          borderRadius: tokens.radius.sm,
          overflow: "auto",
        }}
      >
        {screenText || "(Waiting for headless VT snapshot from kipivod...)"}
      </pre>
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
      <div style={{ color: tokens.color.textMuted, fontSize: "13px" }}>
        No worktree diff changes yet.
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
      {files.map((file) => (
        <div
          key={file.newPath || file.oldPath}
          style={{
            border: `1px solid ${tokens.color.borderSubtle}`,
            borderRadius: tokens.radius.sm,
            overflow: "hidden",
          }}
        >
          <div
            style={{
              padding: "6px 10px",
              background: tokens.color.bgElevated,
              display: "flex",
              justifyContent: "space-between",
              fontFamily: tokens.font.mono,
              fontSize: "12px",
              color: tokens.color.textPrimary,
            }}
          >
            <span>{file.newPath || file.oldPath}</span>
            <span>
              <span style={{ color: tokens.color.success }}>+{file.additions}</span>{" "}
              <span style={{ color: tokens.color.danger }}>-{file.deletions}</span>
            </span>
          </div>
          {file.hunks.map((hunk) => (
            <div key={hunk.header} style={{ fontFamily: tokens.font.mono, fontSize: "12px" }}>
              <div
                style={{
                  padding: "3px 10px",
                  color: tokens.color.textMuted,
                  background: tokens.color.bgCanvas,
                }}
              >
                {hunk.header}
              </div>
              {hunk.lines.map((line, idx) => (
                <div
                  key={`${hunk.header}-${idx}`}
                  onClick={() =>
                    onAddComment?.(file.newPath || file.oldPath, line.newLine ?? line.oldLine ?? 1)
                  }
                  style={{
                    padding: "1px 10px",
                    cursor: onAddComment ? "pointer" : "default",
                    background:
                      line.kind === "add"
                        ? "rgba(46, 196, 134, 0.14)"
                        : line.kind === "del"
                          ? "rgba(240, 93, 108, 0.14)"
                          : "transparent",
                    color: tokens.color.textPrimary,
                    whiteSpace: "pre-wrap",
                  }}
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
