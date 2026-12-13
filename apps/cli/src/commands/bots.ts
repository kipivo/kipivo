import type { CoreRpcClient } from "@kipivo/client";
import { type BotCommand, botFlags, resolveBotScope, projectSelection } from "./bot-command.js";
import { runBotAction, botSettings } from "./bot-actions.js";
import { runStudio } from "./bot-studio.js";
import { runSkills, runLessons } from "./bot-learning.js";
export async function runBots(
  client: CoreRpcClient,
  args: readonly string[],
  { remote, print }: { remote: boolean; print: (value: unknown) => void },
) {
  const sub = args[0];
  // An explicit empty --memory clears the current value.
  const flags = botFlags(args, { allowEmpty: true });
  const { flag, required } = flags;
  const workspaceId = remote ? required("workspace") : flag("workspace");
  if (!sub || sub === "list") return print(await client.bots.list({ workspaceId }));
  if (sub === "jobs") {
    if (remote) throw new Error("Manage jobs on the host");
    const { runBotJobs } = await import("./bot-jobs.js");
    return runBotJobs(client, args.slice(1), print);
  }
  if (sub === "plans") {
    if (remote) throw new Error("Manage plans on the host");
    const { runBotPlans } = await import("./bot-plans.js");
    return runBotPlans(client, args.slice(1), print);
  }
  const templates = async () => {
    if (remote) throw new Error("Manage templates on the host");
    return client.botLibrary.templates({ language: flag("language") === "zh" ? "zh" : "en" });
  };
  if (sub === "templates") return print(await templates());
  if (sub === "create") {
    if (workspaceId || flag("project"))
      throw new Error("A Bot owns its workspace. Use bot bind after creation.");
    const id = flag("template");
    const template = id ? (await templates()).find((t) => t.id === id) : undefined;
    if (id && !template) throw new Error("Unknown Bot template");
    const custom = botSettings(flag);
    return print(
      await client.bots.create({
        ...custom,
        name: flag("name") ?? template?.name ?? required("name"),
        avatar: custom.avatar ?? template?.avatar,
        instructions: custom.instructions ?? template?.instructions,
      }),
    );
  }
  if (sub === "sandbox") {
    if (remote) throw new Error("Check Bot sandboxes on the host");
    const { runBotSandbox } = await import("./bot-sandbox.js");
    return runBotSandbox(args.slice(1), print);
  }

  const scope = await resolveBotScope(client, required("bot"), workspaceId);
  if (sub === "assistant" || sub === "signal") {
    if (remote) throw new Error("Manage assistant on the host");
    if (sub === "signal")
      return print(
        await client.assistant.post({
          ...scope,
          source: required("source"),
          nonce: required("nonce"),
          summary: required("summary"),
          goalId: flag("goal"),
        }),
      );
    return print(
      await (args.includes("--scan")
        ? client.assistant.scan(scope)
        : client.assistant.report(scope)),
    );
  }
  if (sub === "brief") {
    const since = flag("since");
    if (since && !Number.isFinite(Date.parse(since))) throw Error("Invalid --since timestamp");
    const from = since ? Date.parse(since) : Date.now() - 86400000;
    const before = flag("before");
    return print(
      await client.bots.brief({ ...scope, since: new Date(from).toISOString(), before }),
    );
  }

  return handleScopedBot(
    client,
    { args, scope, print, ...flags, ...projectSelection(args) },
    remote,
  );
}

async function handleScopedBot(client: CoreRpcClient, ctx: BotCommand, remote: boolean) {
  const { args, scope, print, projects, target, flag } = ctx;
  const sub = args[0]!;
  if (["usage", "summary", "follow-ups", "guides"].includes(sub)) {
    if (remote) throw new Error("Manage this Bot on the host");
    return runStudio(client.botStudio, ctx);
  }
  if (sub === "review") {
    if (remote) throw new Error("Review Bot activity on the host");
    return print(
      await client.botLibrary.review({
        ...scope,
        projectId: projects.length ? target() : undefined,
      }),
    );
  }
  if (sub === "skills") {
    if (remote) throw new Error("Manage Bot skills on the host");
    return runSkills(client, ctx);
  }
  if (sub === "lessons") {
    if (remote) throw new Error("Manage Bot lessons on the host");
    if (args.includes("--global") || (projects.length && args[1] !== "list"))
      throw new Error("Lessons are scoped to their run's folder");
    return runLessons(client, ctx);
  }
  if (sub === "knowledge" || sub === "automations" || sub === "mcp") {
    if (remote) throw new Error("Manage Bot tools on the host");
    const { runBotTools } = await import("./bot-tools.js");
    return runBotTools(client, ctx);
  }
  if (
    ["thread", "copy", "disable", "enable", "delete", "memory"].includes(sub) ||
    (sub === "threads" && (flag("search") || args.includes("--archived")))
  ) {
    if (remote) throw new Error("Manage Bot data on the host");
    const { runBotLibrary } = await import("./bot-library.js");
    return runBotLibrary(client, ctx);
  }

  return runBotAction(client, ctx, remote);
}
