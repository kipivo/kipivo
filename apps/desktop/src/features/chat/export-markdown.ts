import type { ToolTimelineItem } from "./tool-timeline";
import type { ConversationSnapshot, Message } from "./types";

const ROLE_LABELS: Record<Message["role"], string> = {
  user: "用户",
  assistant: "助手",
  system: "系统",
};

const INVALID_FILENAME_CHARS = /[<>:"/\\|?*]+/g;

function stripControlChars(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    out += code < 32 ? "-" : value[i];
  }
  return out;
}

export function sanitizeExportFilename(title: string): string {
  const cleaned = stripControlChars(title)
    .trim()
    .replace(INVALID_FILENAME_CHARS, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "")
    .slice(0, 64)
    .replace(/-+$/g, "");
  return `${cleaned || "kipivo-conversation"}.md`;
}

function messageBody(message: Message): string {
  if (message.localEdit != null && message.localEdit.length > 0) {
    return message.localEdit;
  }
  return message.parts.map((part) => part.content).join("");
}

function escapeMarkdownLinkText(text: string): string {
  return text.replace(/[[\]]/g, "\\$&").replace(/\r?\n/g, " ");
}

function collectRunSources(
  runId: string | null | undefined,
  toolTimeline: ToolTimelineItem[] | undefined,
): Array<{ title: string; url: string }> {
  if (!runId || !toolTimeline?.length) return [];
  const seen = new Set<string>();
  const out: Array<{ title: string; url: string }> = [];
  for (const item of toolTimeline) {
    if (item.runId !== runId || !item.sources?.length) continue;
    for (const source of item.sources) {
      if (seen.has(source.url)) continue;
      seen.add(source.url);
      out.push({ title: source.title || source.url, url: source.url });
    }
  }
  return out;
}

export function formatConversationMarkdown(
  snapshot: ConversationSnapshot,
  options?: {
    botName?: string;
    toolTimeline?: ToolTimelineItem[];
    exportedAt?: Date;
  },
): string {
  const title = snapshot.title.trim() || "未命名对话";
  const exportedAt = (options?.exportedAt ?? new Date()).toISOString();
  const lines: string[] = [`# ${title}`, ""];

  if (options?.botName?.trim()) {
    lines.push(`- Bot: ${options.botName.trim()}`);
  }
  lines.push(`- 导出时间: ${exportedAt}`, "");

  if (snapshot.selectedPath.length === 0) {
    lines.push("_暂无消息。_", "");
    return lines.join("\n");
  }

  for (const message of snapshot.selectedPath) {
    const label = ROLE_LABELS[message.role] ?? message.role;
    const body = messageBody(message).trim();
    lines.push(`## ${label}`, "");
    lines.push(body || "_（空内容）_", "");

    if (message.role === "assistant") {
      const sources = collectRunSources(message.producingRunId, options?.toolTimeline);
      if (sources.length > 0) {
        lines.push("### 参考来源", "");
        for (const source of sources) {
          lines.push(`- [${escapeMarkdownLinkText(source.title)}](${source.url})`);
        }
        lines.push("");
      }
    }
  }

  return lines.join("\n");
}

export function downloadMarkdownFile(filename: string, content: string): void {
  const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.style.display = "none";
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
