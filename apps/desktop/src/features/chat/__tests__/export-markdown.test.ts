import { describe, expect, test } from "vitest";
import { formatConversationMarkdown, sanitizeExportFilename } from "../export-markdown";
import type { ToolTimelineItem } from "../tool-timeline";
import type { ConversationSnapshot } from "../types";

function makeSnapshot(overrides?: Partial<ConversationSnapshot>): ConversationSnapshot {
  return {
    id: "conv-1",
    botId: "bot-1",
    title: "架构讨论",
    selectionRevision: 1,
    selectedPath: [
      {
        id: "m1",
        conversationId: "conv-1",
        role: "user",
        position: 1,
        completionState: "complete",
        parts: [{ messageId: "m1", ordinal: 0, kind: "text", content: "如何设计本地存储？" }],
        createdAt: "2026-01-01T00:00:00Z",
      },
      {
        id: "m2",
        conversationId: "conv-1",
        parentMessageId: "m1",
        role: "assistant",
        position: 2,
        producingRunId: "run-1",
        completionState: "complete",
        parts: [{ messageId: "m2", ordinal: 0, kind: "text", content: "原始回复" }],
        localEdit: "使用 SQLite + FTS5。",
        createdAt: "2026-01-01T00:00:05Z",
      },
    ],
    siblings: [],
    cursorSeq: 0,
    ...overrides,
  };
}

describe("sanitizeExportFilename", () => {
  test("sanitizes unsafe characters and appends .md", () => {
    expect(sanitizeExportFilename('  Q1 / Report: "SQLite"?  ')).toBe("Q1-Report-SQLite.md");
  });

  test("falls back when title is empty or punctuation only", () => {
    expect(sanitizeExportFilename("   ")).toBe("kipivo-conversation.md");
    expect(sanitizeExportFilename("...///")).toBe("kipivo-conversation.md");
  });
});

describe("formatConversationMarkdown", () => {
  test("renders title, metadata, localEdit precedence, and deduplicated sources", () => {
    const timeline: ToolTimelineItem[] = [
      {
        runId: "run-1",
        callId: "c1",
        toolName: "web_search",
        status: "completed",
        sources: [
          { id: "s1", title: "SQLite [FTS5]", url: "https://sqlite.org/fts5.html" },
          { id: "s2", title: "Duplicate", url: "https://sqlite.org/fts5.html" },
        ],
      },
      {
        runId: "run-other",
        callId: "c2",
        toolName: "web_search",
        status: "completed",
        sources: [{ id: "s3", title: "Other", url: "https://example.com" }],
      },
    ];

    const md = formatConversationMarkdown(makeSnapshot(), {
      botName: "研究助手",
      toolTimeline: timeline,
      exportedAt: new Date("2026-06-01T12:00:00.000Z"),
    });

    expect(md).toContain("# 架构讨论");
    expect(md).toContain("- Bot: 研究助手");
    expect(md).toContain("- 导出时间: 2026-06-01T12:00:00.000Z");
    expect(md).toContain("## 用户\n\n如何设计本地存储？");
    expect(md).toContain("## 助手\n\n使用 SQLite + FTS5。");
    expect(md).not.toContain("原始回复");
    expect(md).toContain("### 参考来源\n\n- [SQLite \\[FTS5\\]](https://sqlite.org/fts5.html)");
    expect(md).not.toContain("https://example.com");
  });

  test("handles untitled empty conversations cleanly", () => {
    const md = formatConversationMarkdown(makeSnapshot({ title: "  ", selectedPath: [] }), {
      exportedAt: new Date("2026-06-01T12:00:00.000Z"),
    });
    expect(md).toContain("# 未命名对话");
    expect(md).toContain("_暂无消息。_");
  });
});
