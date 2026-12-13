import { redactSecrets, type SkillSummary } from "@kipivo/core";
import type { Bot, BotReview, BotReviewReason, BotRepeatDraft } from "@kipivo/protocol/domain";
import type { SqliteStorage } from "@kipivo/storage";

type Row = ReturnType<SqliteStorage["botLibrary"]["reviewRuns"]>[number];
type Skill = Pick<SkillSummary, "name" | "description">;
export const sensitiveNote =
  /password|secret|token|api[-_ ]?key|密码|密钥|令牌|\[redacted\]|:\/\/|(?:^|\s)(?:\/|~\/|[a-z]:\\)|-----BEGIN/iu;

// Only report observed outcomes. A denied tool can coexist with a successful model reply.
function reason(row: Row): BotReviewReason | undefined {
  if (row.approval === "pending" || row.approval === "denied" || row.approval === "expired")
    return row.approval;
  if (row.checkStatus === "failed") return "check_failed";
  if (row.status === "interrupted" || row.status === "cancelled") return row.status;
  if (row.status === "failed") {
    if (row.failure === "Missing API key. Save it in Settings → Provider Keys.")
      return "missing_key";
    if (row.failure === "Bot target no longer authorized") return "unauthorized";
    return "failed";
  }
}

const ignored = new Set([
  "for",
  "the",
  "and",
  "use",
  "your",
  "this",
  "with",
  "from",
  "please",
  "task",
  "project",
  "项目",
  "任务",
  "请帮",
  "帮我",
  "使用",
  "文件",
  "进行",
  "一下",
  "一个",
  "当前",
]);
function keywords(value: string) {
  const values = new Set<string>();
  for (const word of value
    .normalize("NFKC")
    .toLowerCase()
    .match(/\p{Script=Han}+|[a-z][a-z0-9]{2,}/gu) ?? []) {
    if (/^\p{Script=Han}/u.test(word)) {
      for (let i = 1; i < word.length; i++) values.add(word.slice(i - 1, i + 1));
    } else values.add(word);
  }
  for (const skip of ignored) values.delete(skip);
  return values;
}
function matches(words: Set<string>, target: Set<string>) {
  let count = 0;
  for (const key of words) if (target.has(key)) count++;
  return count;
}
function source(row: Row) {
  return { runId: row.runId, updatedAt: row.updatedAt };
}
const key = (projectId: string, value: string) => JSON.stringify([projectId, value]);

// The report contains only identifiers and counts. Keep prompts inside the daemon
// until the user explicitly opens a single eligible draft.
export function reviewBot(
  storage: SqliteStorage,
  bot: Bot,
  skills: readonly Skill[],
  projectId?: string,
) {
  const rows = storage.botLibrary.reviewRuns(bot, projectId);
  const report: BotReview = { total: rows.length, successful: 0, issues: [], repeats: [] };
  const drafts = new Map<string, BotRepeatDraft>();
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const outcome = reason(row);
    if (outcome) {
      let issue = report.issues.find(
        (item) => item.projectId === row.projectId && item.reason === outcome,
      );
      if (!issue) {
        issue = { projectId: row.projectId, reason: outcome, runs: [] };
        report.issues.push(issue);
      }
      issue.runs.push(source(row));
    } else report.successful++;
    if (row.initiatedBy) continue;
    // Preserve case, punctuation, paths and inner whitespace. Similar commands can have different effects.
    const id = key(row.projectId, row.prompt.trim());
    const group = groups.get(id) ?? [];
    group.push(row);
    groups.set(id, group);
  }
  const candidates = skills
    .filter(
      (s) =>
        !bot.skills.includes(s.name) && s.name.length <= 128 && redactSecrets(s.name) === s.name,
    )
    .map((skill) => ({
      name: skill.name,
      title: keywords(skill.name),
      description: keywords(skill.description.slice(0, 300)),
    }));
  const existing = new Set(
    storage.botAutomations
      .list(bot.workspaceId, bot.id)
      .filter((item) => item.status !== "exhausted")
      .map((item) => key(item.projectId, item.prompt.trim())),
  );
  for (const [id, group] of groups) {
    if (new Set(group.map((row) => row.taskId)).size < 2) continue;
    const latest = group[0]!;
    const prompt = latest.prompt.trim();
    const folder = bot.folders.find((f) => f.id === latest.projectId);
    const successful = group.filter((row) => !reason(row)).length;
    const restricted =
      !prompt ||
      prompt.length > 7000 ||
      sensitiveNote.test(prompt) ||
      redactSecrets(prompt) !== prompt;
    const terms = restricted ? new Set<string>() : keywords(prompt);
    const suggestions = candidates
      .map((s) => ({
        name: s.name,
        score: matches(s.title, terms) * 3 + matches(s.description, terms),
      }))
      .filter((s) => s.score >= 2)
      .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
      .slice(0, 3)
      .map((s) => s.name);
    const automation =
      successful !== group.length
        ? "attention"
        : restricted
          ? "restricted"
          : existing.has(id)
            ? "existing"
            : folder?.access !== "write" || bot.environment === "remote"
              ? "unavailable"
              : "ready";
    report.repeats.push({
      projectId: latest.projectId,
      runs: group.map(source),
      successful,
      checksPassed: group.filter((row) => row.checkStatus === "passed").length,
      checksFailed: group.filter((row) => row.checkStatus === "failed").length,
      skills: suggestions,
      automation,
    });
    if (automation === "ready")
      drafts.set(latest.runId, { projectId: latest.projectId, threadId: latest.threadId, prompt });
  }
  report.issues.sort((a, b) => b.runs.length - a.runs.length);
  report.repeats.sort((a, b) => b.runs.length - a.runs.length);
  return { report, drafts };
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
