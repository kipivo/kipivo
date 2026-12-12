import type { Bot, BotJobStepInput } from "@kipivo/protocol/domain";

export function splitJobDraft(text: string, bot: Bot, serial: boolean): BotJobStepInput[] {
  const project =
    bot.environment !== "remote"
      ? bot.folders.find((f) => f.workspaceId === bot.workspaceId && f.access === "write")
      : undefined;
  return text
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^(?:[-*]|\d+[.)、])\s*/, ""))
    .filter(Boolean)
    .map((prompt, index) => ({
      id: "s" + (index + 1),
      kind: project ? "run" : "review",
      botId: bot.id,
      projectId: project?.id,
      prompt,
      dependsOn: serial && index ? ["s" + index] : [],
    }));
}
