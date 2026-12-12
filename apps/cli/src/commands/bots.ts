import { randomUUID } from "node:crypto";
import path from "node:path";
import type { CoreRpcClient } from "@kipivo/client";
import { BotAccessSchema, BotEnvironmentSchema } from "@kipivo/protocol/domain";

export async function runBots(
  client: CoreRpcClient,
  args: readonly string[],
  remote: boolean,
  print: (value: unknown) => void,
) {
  const sub = args[0];
  const flag = (name: string) => {
    const index = args.indexOf("--" + name);
    if (index < 0) return undefined;
    const value = args[index + 1];
    if (value === undefined || value.startsWith("--"))
      throw new Error("Missing value for --" + name);
    return value;
  };
  const required = (name: string) => {
    const value = flag(name);
    if (!value) throw new Error("Missing --" + name);
    return value;
  };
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
  const settings = () => {
    const env = flag("environment");
    return {
      avatar: flag("avatar"),
      instructions: flag("instructions"),
      modelProfile: flag("model"),
      skills: flag("skills")
        ?.split(",")
        .map((name) => name.trim())
        .filter(Boolean),
      environment: env === undefined ? undefined : BotEnvironmentSchema.parse(env),
    };
  };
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
    const custom = settings();
    return print(
      await client.bots.create({
        ...custom,
        name: flag("name") ?? template?.name ?? required("name"),
        avatar: custom.avatar ?? template?.avatar,
        instructions: custom.instructions ?? template?.instructions,
      }),
    );
  }
  const botId = required("bot");
  const ws =
    workspaceId ?? (await client.bots.list({})).find((bot) => bot.id === botId)?.workspaceId;
  if (!ws) throw new Error("Unknown Bot");
  const scope = { workspaceId: ws, botId };
  const projects = args.flatMap((arg, i) => {
    if (arg !== "--project") return [];
    const value = args[i + 1];
    if (!value || value.startsWith("--")) throw new Error("Missing --project value");
    return [value];
  });
  const target = () => {
    if (projects.length !== 1) throw new Error("Select exactly one --project");
    return projects[0]!;
  };
  if (sub === "knowledge" || sub === "automations") {
    if (remote) throw new Error("Manage Bot tools on the host");
    const { runBotTools } = await import("./bot-tools.js");
    return runBotTools(client, scope, args, projects, target, flag, required, print);
  }
  if (
    ["thread", "copy", "disable", "enable", "delete", "memory"].includes(sub) ||
    (sub === "threads" && (flag("search") || args.includes("--archived")))
  ) {
    if (remote) throw new Error("Manage Bot data on the host");
    const { runBotLibrary } = await import("./bot-library.js");
    return runBotLibrary(client, scope, args, flag, required, print);
  }
  switch (sub) {
    case "update":
      return print(await client.bots.update({ ...scope, name: flag("name"), ...settings() }));
    case "bind":
      return print(
        await client.bots.bindFolder({
          ...scope,
          rootPath: path.resolve(required("root")),
          name: flag("name"),
          access: BotAccessSchema.parse(flag("access") ?? "read"),
        }),
      );
    case "access":
      return print(
        await client.bots.access({
          ...scope,
          projectId: target(),
          access: BotAccessSchema.parse(required("access")),
        }),
      );
    case "unbind":
      return print(await client.bots.unbind({ ...scope, projectId: target() }));
    case "threads":
      return print(await client.bots.threads(scope));
    case "history":
      return print(
        await client.bots.history({
          ...scope,
          threadId: required("thread"),
          before: flag("before"),
        }),
      );
    case "remember": {
      const memory = flag("memory");
      if (memory === undefined) throw new Error("Missing --memory");
      return print(await client.bots.remember({ ...scope, memory }));
    }
    case "ask": {
      const none = args.includes("--no-projects");
      const smartSearch = args.includes("--smart-search");
      if (smartSearch && (args.includes("--no-smart-search") || none || flag("search")))
        throw new Error("Choose one search mode");
      if (none && projects.length) throw new Error("Choose --project or --no-projects");
      return print(
        await client.bots.ask({
          ...scope,
          threadId: flag("thread"),
          question: required("message"),
          search: flag("search"),
          smartSearch,
          projectIds: none || projects.length ? projects : undefined,
          requestId: flag("request-id") ?? randomUUID(),
        }),
      );
    }
    case "run": {
      if (!args.includes("--confirm"))
        throw new Error("Review the task and pass --confirm to execute");
      return print(
        await client.bots.execute({
          ...scope,
          projectId: target(),
          turnId: required("turn"),
          environment: settings().environment,
          modelProfile: flag("model"),
          prompt: required("prompt"),
          confirm: true,
        }),
      );
    }
    default:
      throw new Error("Unknown bot command");
  }
}
