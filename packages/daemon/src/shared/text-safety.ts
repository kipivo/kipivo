import { createHash } from "node:crypto";
import { ORPCError } from "@orpc/server";
import { redactSecrets } from "@kipivo/core";
import type { Bot } from "@kipivo/protocol/domain";

export const sensitiveNote =
  /password|secret|token|api[-_ ]?key|密码|密钥|令牌|\[redacted\]|:\/\/|(?:^|\s)(?:\/|~\/|[a-z]:\\)|-----BEGIN/iu;

export function digest(...values: unknown[]) {
  return createHash("sha256").update(JSON.stringify(values)).digest("hex");
}

export function ensure(value: unknown): asserts value {
  if (!value) throw new ORPCError("PRECONDITION_FAILED", { message: "BOT_REQUEST_CONFLICT" });
}

export function owner(bot: Bot) {
  return { workspaceId: bot.workspaceId, botId: bot.id };
}

// Only infer preferences from the user's own explicit statements. Never mine model answers or files.
export function memoryCandidate(question: string, projectScoped = false) {
  const text = question.trim();
  if (
    text.length > 512 ||
    /[\r\n?？]|(?:password|token|secret|api[-_ ]?key|密码|密钥|令牌|\[redacted\])/iu.test(text)
  )
    return;
  // Explicit project decisions require exactly one folder. Keep the subject
  // (e.g. "Testing") available as the conflict key instead of "Decision".
  const decision = text.match(
    /^(?:项目决策|项目约定|项目决定|project (?:decision|convention))\s*[:：]\s*(.+)$/iu,
  );
  if (decision && !projectScoped) return;
  const habit = text.match(/^(?:工作习惯|工作流程|my workflow|my working style)\s*[:：]\s*(.+)$/iu);
  const match = text.match(
    /^(?:(?:请)?(?:记住|记下)(?:这点|以下偏好)?[，,：:\s]*|(?:please\s+)?remember(?:\s+that)?[,: ]+)(.+)$/iu,
  );
  const candidate =
    decision?.[1] ??
    habit?.[1] ??
    match?.[1] ??
    (/^(?:我(?:更)?(?:偏好|习惯|喜欢)|(?:以后|今后)(?:都|请)|I (?:prefer|always use) |always (?:use|reply|respond) )/iu.test(
      text,
    )
      ? text
      : undefined);
  if (!candidate?.trim() || redactSecrets(candidate) !== candidate) return;
  return candidate.trim();
}

// Extract short prose locally. Never read task prompts, tool output, patches or files.
export function lessonText(summary: string) {
  const lines = summary
    .slice(0, 16000)
    .replace(/(```|~~~)[\s\S]*?(?:\1|$)/gu, "")
    .split(/\r?\n|(?<=[。！？])|(?<=[.!?])\s+/u)
    .map((line) => line.trim().replace(/^(?:[-*#]+|\d+\.)\s+/u, ""))
    .filter(
      (line) =>
        line &&
        line.length <= 512 &&
        !sensitiveNote.test(line) &&
        redactSecrets(line) === line &&
        !/^(?:diff |@@|[+$>]|import |export |const |function |class )/u.test(line),
    );
  const useful = lines.filter((line) =>
    /建议|注意|避免|需要|应当|优先|原因|解决|下次|务必|必须|先.+再|验证|\b(?:use|avoid|should|must|ensure|before|because|instead|verify|fix|require|prefer|always|never)\b/iu.test(
      line,
    ),
  );
  let text = "";
  for (const part of new Set(useful.length ? useful : lines)) {
    const next = text ? text + " " + part : part;
    if (next.length <= 512) text = next;
  }
  return text;
}
