import type { CoreRpcClient } from "@kipivo/client";
import type { BotCommand } from "./bot-command.js";
export async function runSkills(
  client: CoreRpcClient,
  { args, scope, required, print }: BotCommand,
) {
  const { workspaceId, botId } = scope;
  const bot = (await client.bots.list({ workspaceId })).find((item) => item.id === botId);
  if (!bot) throw new Error("Unknown Bot");
  if (!args[1] || args[1] === "list" || args[1].startsWith("--")) {
    const skills = await client.skills.list();
    return print({
      selected: bot.skills,
      available: skills.map(({ name, description, scope }) => ({ name, description, scope })),
    });
  }
  if (args[1] !== "enable" && args[1] !== "disable")
    throw new Error("Choose list, enable or disable");
  const name = required("name");
  const skills = new Set(bot.skills);
  if (args[1] === "enable") skills.add(name);
  else skills.delete(name);
  const updated = await client.bots.update({
    ...scope,
    skills: [...skills],
    expectedSkills: bot.skills,
  });
  return print({ selected: updated.skills });
}

export async function runLessons(
  client: CoreRpcClient,
  { scope, args, projects, target, required, print, flag }: BotCommand,
) {
  switch (args[1]) {
    case "list":
      return print(
        await client.botLibrary.lessonRuns({
          ...scope,
          projectId: projects.length ? target() : undefined,
        }),
      );
    case "preview":
      return print(await client.botLibrary.lessonDraft({ ...scope, runId: required("run") }));
    case "save": {
      if (!args.includes("--confirm")) throw new Error("Review the draft and pass --confirm");
      return print(
        await client.botLibrary.saveLesson({
          ...scope,
          runId: required("run"),
          digest: required("digest"),
          confirm: true,
          text: required("text"),
          key: flag("key"),
        }),
      );
    }
    default:
      throw new Error("Choose list, preview or save");
  }
}
