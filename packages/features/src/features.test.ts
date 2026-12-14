import assert from "node:assert/strict";
import test from "node:test";
import { applyApprovalEvent, createApprovalInbox } from "./approvals/index.js";
import {
  closePane,
  createCockpitState,
  openOrFocusPane,
  selectTab,
  splitPane,
} from "./cockpit/index.js";
import { formatReviewCommentsForSteer, parseUnifiedDiff } from "./diff/index.js";

test("parseUnifiedDiff parses files, line numbers, additions, deletions, and formats inline review steer", () => {
  const sample = [
    "diff --git a/src/app.ts b/src/app.ts",
    "--- a/src/app.ts",
    "+++ b/src/app.ts",
    "@@ -1,3 +1,4 @@",
    " const a = 1;",
    "-const b = 2;",
    "+const b = 3;",
    "+const c = 4;",
  ].join("\n");

  const parsed = parseUnifiedDiff(sample);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0]?.newPath, "src/app.ts");
  assert.equal(parsed[0]?.additions, 2);
  assert.equal(parsed[0]?.deletions, 1);

  const steer = formatReviewCommentsForSteer([
    { id: "c1", file: "src/app.ts", lineRange: [2, 3], body: "Use named constant instead of 3" },
  ]);
  assert.match(steer, /src\/app\.ts \(L2-L3\)/);
});

test("Cockpit layout splits, focuses, and prunes panes while preserving existing leaf pane identities", () => {
  const s0 = createCockpitState([
    { id: "t_chat", kind: "chat", title: "Chat", resourceId: "run_1" },
    { id: "t_pty", kind: "pty", title: "Terminal", resourceId: "pty_1" },
  ]);
  const s1 = splitPane(s0, "pane_root", "horizontal", "pane_diff", {
    id: "t_diff",
    kind: "diff",
    title: "Diff",
    resourceId: "run_1",
  });
  assert.equal(s1.root.type, "split");
  assert.equal(s1.focusedPaneId, "pane_diff");
  assert.equal(s1.root.first.type, "leaf");
  assert.equal(s1.root.first.id, "pane_root");

  const s2 = selectTab(s1, "pane_root", "t_pty");
  assert.equal(s2.focusedPaneId, "pane_root");

  const s3 = closePane(s2, "pane_diff");
  assert.equal(s3.root.type, "leaf");
  assert.equal(s3.root.id, "pane_root");

  const s4 = openOrFocusPane(s3, { id: "t_diff_2", kind: "diff", resourceId: "run_1" });
  assert.equal(s4.root.type, "split");
  assert.equal(s4.focusedPaneId, "pane_diff_t_diff_2");

  const s5 = openOrFocusPane(s4, { id: "t_chat_2", kind: "chat", resourceId: "run_1" });
  assert.equal(s5.focusedPaneId, "pane_root");
});

test("ApprovalInbox tracks pending approvals and removes resolved decisions", () => {
  const inbox0 = createApprovalInbox();
  const inbox1 = applyApprovalEvent(inbox0, {
    eventId: "ev_1",
    workspaceId: "ws_1",
    workspaceSeq: 1,
    at: "2026-12-11T08:00:00.000Z",
    entityType: "approval",
    entityId: "apr_1",
    kind: "approval.requested",
    version: 1,
    payload: {
      approval: {
        id: "apr_1",
        workspaceId: "ws_1",
        runId: "run_1",
        executionId: "exec_1",
        actionKind: "bash",
        summary: "Run tests",
        digest: "a".repeat(64),
        status: "pending",
        expiresAt: "2026-12-11T08:15:00.000Z",
        createdAt: "2026-12-11T08:00:00.000Z",
        version: 1,
      },
    },
  });
  assert.equal(inbox1.pending.length, 1);

  const inbox2 = applyApprovalEvent(inbox1, {
    eventId: "ev_2",
    workspaceId: "ws_1",
    workspaceSeq: 2,
    at: "2026-12-11T08:00:05.000Z",
    entityType: "approval",
    entityId: "apr_1",
    kind: "approval.allowed",
    version: 2,
    payload: {},
  });
  assert.equal(inbox2.pending.length, 0);
});
