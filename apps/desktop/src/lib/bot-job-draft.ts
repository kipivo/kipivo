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

// Balance tasks only across explicitly selected, writable destinations.
export function assignWorkers(
  lines: string,
  workers: { botId: string; projectId: string }[],
  reviewer: string,
  prompt: string,
): BotJobStepInput[] {
  if (!workers.length) return [];
  const steps = lines
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((prompt, index) => ({
      ...workers[index % workers.length]!,
      id: "s" + (index + 1),
      kind: "run" as const,
      prompt,
      dependsOn: [] as string[],
    }));
  if (!steps.length || steps.length > 23) return [];
  return [
    ...steps,
    { id: "review", kind: "review", botId: reviewer, prompt, dependsOn: steps.map((s) => s.id) },
  ];
}
