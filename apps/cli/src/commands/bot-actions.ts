import { randomUUID } from "node:crypto";
import path from "node:path";
import type { CoreRpcClient } from "@kipivo/client";
import { BotAccessSchema, BotEnvironmentSchema } from "@kipivo/protocol/domain";
import type { BotCommand } from "./bot-command.js";
export function botSettings(flag: BotCommand["flag"]) {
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
}

export async function runBotAction(client: CoreRpcClient, ctx: BotCommand, remote: boolean) {
  const { args, scope, print, flag, required, target, projects } = ctx;
  const sub = args[0];
  switch (sub) {
    case "update":
      return print(
        await client.bots.update({ ...scope, name: flag("name"), ...botSettings(flag) }),
      );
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
      const autoRoute = args.includes("--auto-route");
      const modelProfile = flag("model");
      if ((autoRoute || modelProfile) && remote) throw new Error("Configure routing on the host");
      if (autoRoute && modelProfile) throw new Error("Choose --model or --auto-route");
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
          autoRoute,
          modelProfile,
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
          environment: botSettings(flag).environment,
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
